//! Undo and redo rules (`docs/SYNC.md` section 5).

use crdt_custom::{CustomStore, Entry};
use proptest::prelude::*;
use std::collections::BTreeMap;
use street_core::testkit::{self, Op, ROOM};
use street_core::{Reverted, Store, Street, Val};

type S = Street<CustomStore>;

const A: u64 = 0xa;
const B: u64 = 0xb;

#[derive(Clone, Debug)]
enum Act {
    Edit(Op),
    Undo,
    Redo,
}

fn act() -> impl Strategy<Value = Act> {
    prop_oneof![6 => testkit::op().prop_map(Act::Edit), 2 => Just(Act::Undo), 1 => Just(Act::Redo)]
}

fn run(s: &mut S, acts: &[Act]) {
    for a in acts {
        match a {
            Act::Edit(op) => testkit::apply(s, op),
            Act::Undo => drop(s.undo().unwrap()),
            Act::Redo => drop(s.redo().unwrap()),
        }
    }
}

fn pair(a_peer: u64, b_peer: u64) -> (S, S) {
    let mut base = S::create(ROOM, 5_000, 1);
    for i in 0..4 {
        base.add_segment(i, 1, 400).unwrap();
    }
    base.add_note("base").unwrap();
    let bytes = base.store.snapshot();
    (
        S::join(&bytes, a_peer).unwrap(),
        S::join(&bytes, b_peer).unwrap(),
    )
}

fn pull(into: &mut S, from: &mut S) {
    into.store.import(&from.store.snapshot()).unwrap();
}

fn merged(a: &mut S, b: &mut S) -> BTreeMap<String, Entry> {
    let mut m = CustomStore::new(3);
    m.import(&a.store.snapshot()).unwrap();
    m.import(&b.store.snapshot()).unwrap();
    m.raw().clone()
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 2_000, failure_persistence: None, ..ProptestConfig::default() })]

    /// Whatever A undoes or redoes, every write of B that had won against A still wins,
    /// whether or not A has seen it. Holds for either order of the two peer ids.
    #[test]
    fn undo_never_overrides_a_write_that_had_won(
        swap in any::<bool>(),
        first in prop::collection::vec(act(), 0..12),
        theirs in prop::collection::vec(testkit::op(), 0..12),
        second in prop::collection::vec(testkit::op(), 0..6),
        steps in prop::collection::vec(any::<bool>(), 1..12),
        seen in any::<bool>(),
    ) {
        let (mut a, mut b) = if swap { pair(B, A) } else { pair(A, B) };
        let (pa, pb) = if swap { (B, A) } else { (A, B) };
        run(&mut a, &first);
        pull(&mut b, &mut a);
        theirs.iter().for_each(|o| testkit::apply(&mut b, o));
        second.iter().for_each(|o| testkit::apply(&mut a, o));
        if seen {
            pull(&mut a, &mut b);
        }
        let winners: BTreeMap<_, _> = merged(&mut a, &mut b)
            .into_iter()
            .filter(|(_, e)| e.peer == pb)
            .collect();
        for redo in steps {
            if redo { a.redo().unwrap(); } else { a.undo().unwrap(); }
        }
        let after = merged(&mut a, &mut b);
        for (key, entry) in &winners {
            prop_assert_eq!(&after[key], entry, "{} lost a write of {:x} to {:x}", key, pb, pa);
        }
        // Both replicas still converge.
        let (sa, sb) = (a.store.snapshot(), b.store.snapshot());
        a.store.import(&sb).unwrap();
        b.store.import(&sa).unwrap();
        prop_assert_eq!(a.store.raw(), b.store.raw());
        prop_assert!(a.view().is_legal());
    }

    /// A segment B has edited stays on screen when A takes back everything it did,
    /// unless somebody deleted it.
    #[test]
    fn undoing_a_creation_keeps_what_others_edited(
        width in 300u32..900,
        seen in any::<bool>(),
    ) {
        let (mut a, mut b) = pair(A, B);
        let id = a.add_segment(0, 1, 300).unwrap();
        pull(&mut b, &mut a);
        b.set_width(&id, width).unwrap();
        if seen {
            pull(&mut a, &mut b);
        }
        while a.undo().unwrap().is_some() {}
        pull(&mut a, &mut b);
        let shown = a.view().segments.into_iter().find(|s| s.id == id);
        prop_assert_eq!(shown.map(|s| s.width), Some(width));
    }

    #[test]
    fn undo_all_then_redo_all_round_trips(ops in prop::collection::vec(testkit::op(), 0..30)) {
        let (mut a, _) = pair(A, B);
        let start = a.view();
        ops.iter().for_each(|o| testkit::apply(&mut a, o));
        let end = a.view();
        for _ in 0..3 {
            while let Some(done) = a.undo().unwrap() {
                prop_assert_eq!(done.kept, 0);
            }
            prop_assert_eq!(&a.view(), &start);
            while let Some(done) = a.redo().unwrap() {
                prop_assert_eq!(done.kept, 0);
            }
            prop_assert_eq!(&a.view(), &end);
        }
    }

    /// Cycling through the history adds no keys beyond one marker per item ever created.
    #[test]
    fn undo_and_redo_do_not_grow_the_document(
        acts in prop::collection::vec(act(), 0..40),
        cycles in 1usize..30,
    ) {
        let (mut a, _) = pair(A, B);
        run(&mut a, &acts);
        while a.undo().unwrap().is_some() {}
        while a.redo().unwrap().is_some() {}
        while a.undo().unwrap().is_some() {}
        let keys = a.store.raw().len();
        for _ in 0..cycles {
            while a.redo().unwrap().is_some() {}
            while a.undo().unwrap().is_some() {}
        }
        prop_assert_eq!(a.store.raw().len(), keys);
    }
}

fn width(s: &S, id: &str) -> Option<u32> {
    s.view()
        .segments
        .iter()
        .find(|x| x.id == id)
        .map(|x| x.width)
}

#[test]
fn a_delete_can_be_undone_and_redone() {
    let (mut a, mut b) = pair(A, B);
    let id = a.segment_ids()[1].clone();
    let before = a.view();
    a.delete_segment(&id).unwrap();
    pull(&mut b, &mut a);
    assert_eq!(width(&b, &id), None);
    assert_eq!(
        a.undo().unwrap(),
        Some(Reverted {
            applied: 3,
            kept: 0
        })
    );
    assert_eq!(a.view(), before);
    pull(&mut b, &mut a);
    assert_eq!(b.view(), before);
    a.redo().unwrap();
    pull(&mut b, &mut a);
    assert_eq!(width(&b, &id), None);
}

#[test]
fn undo_leaves_a_field_the_other_side_changed() {
    let (mut a, mut b) = pair(A, B);
    let id = a.segment_ids()[0].clone();
    a.set_width(&id, 500).unwrap();
    pull(&mut b, &mut a);
    b.set_width(&id, 600).unwrap();
    pull(&mut a, &mut b);
    // The width is B's now; only A's editor mark is taken back.
    let done = a.undo().unwrap().unwrap();
    assert_eq!(done.kept, 1);
    assert_eq!(width(&a, &id), Some(600));
}

#[test]
fn successive_undos_walk_back_through_the_same_field() {
    let (mut a, _) = pair(A, B);
    let id = a.add_segment(0, 1, 300).unwrap();
    for w in [400, 500, 600] {
        a.set_width(&id, w).unwrap();
    }
    for expected in [Some(500), Some(400), Some(300), None] {
        a.undo().unwrap();
        assert_eq!(width(&a, &id), expected);
    }
    for expected in [300, 400, 500, 600] {
        a.redo().unwrap();
        assert_eq!(width(&a, &id), Some(expected));
    }
}

#[test]
fn a_new_action_drops_the_redo_list_and_only_own_actions_are_listed() {
    let (mut a, mut b) = pair(A, B);
    assert!(!a.can_undo() && a.undo().unwrap().is_none());
    b.add_note("theirs").unwrap();
    pull(&mut a, &mut b);
    assert!(!a.can_undo());
    a.vote("p", "A").unwrap();
    a.undo().unwrap();
    assert!(a.can_redo());
    a.vote("p", "B").unwrap();
    assert!(!a.can_redo());
}

#[test]
fn a_used_up_revision_is_reported_and_changes_nothing() {
    let (mut a, _) = pair(A, B);
    a.vote("p", "A").unwrap();
    let mut refused = None;
    for i in 0..70_000 {
        let step = if i % 2 == 0 { a.undo() } else { a.redo() };
        if let Err(e) = step {
            refused = Some((i, e));
            break;
        }
    }
    let (at, error) = refused.expect("the 16 bit revision runs out");
    assert!(at > 65_000);
    assert_eq!(error, street_core::Error::Frozen);
    let before = a.store.raw().clone();
    let again = if at % 2 == 0 { a.undo() } else { a.redo() };
    assert!(again.is_err());
    assert_eq!(a.store.raw(), &before);
    // A fresh write still works.
    a.vote("p", "C").unwrap();
    assert_eq!(a.store.get("vote/p"), Some(Val::Str("C".into())));
}

#[test]
fn undoing_a_plan_hides_it_unless_somebody_worked_on_it() {
    for touched in [false, true] {
        let (mut a, mut b) = pair(A, B);
        let plan = a.add_plan("plan", &[(0, 300), (1, 300)]).unwrap();
        pull(&mut b, &mut a);
        if touched {
            b.add_segment_in(&plan, 0, 4, 200).unwrap();
        }
        a.undo().unwrap();
        pull(&mut a, &mut b);
        pull(&mut b, &mut a);
        assert_eq!(a.view(), b.view());
        assert_eq!(a.view().plans.len(), usize::from(touched));
        if touched {
            assert_eq!(a.view().plans[0].segments.len(), 3);
        }
    }
}

#[test]
fn undoing_a_replaced_section_restores_the_old_one() {
    let (mut a, _) = pair(A, B);
    let before = a.view();
    a.replace_section("", &[(0, 200), (6, 300)]).unwrap();
    let after = a.view();
    assert_eq!(after.segments.len(), 2);
    a.undo().unwrap();
    assert_eq!(a.view(), before);
    a.redo().unwrap();
    assert_eq!(a.view(), after);
}
