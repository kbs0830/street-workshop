//! Property and scenario tests shared by every CRDT backend.

use crate::{BASE, Entries, Error, Store, Street, Val, View, file};
use proptest::prelude::*;

#[derive(Clone, Debug)]
pub enum Op {
    Add(usize, u8, u32),
    Move(usize, usize),
    Width(usize, u32),
    Delete(usize),
    Total(u32),
    Vote(u8, u8),
    Pin(u32),
    Unpin(usize),
    Note(u8),
    EditNote(usize, u8),
    DeleteNote(usize),
    Plan(u8, u32),
    PlanAdd(usize, u8, u32),
    PlanWidth(usize, usize, u32),
    PlanRename(usize, u8),
    PlanDelete(usize),
    /// Replaces a plan's section, or the street's own.
    Replace(usize, u8, u32),
    PlanPin(usize, bool),
}

pub fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        3 => (0usize..12, 0u8..6, 0u32..2_500).prop_map(|(a, k, w)| Op::Add(a, k, w)),
        3 => (0usize..12, 0usize..12).prop_map(|(a, b)| Op::Move(a, b)),
        3 => (0usize..12, 0u32..2_500).prop_map(|(a, w)| Op::Width(a, w)),
        2 => (0usize..12).prop_map(Op::Delete),
        1 => (0u32..12_000).prop_map(Op::Total),
        2 => (0u8..4, 0u8..6).prop_map(|(p, r)| Op::Vote(p, r)),
        1 => (0u32..12_000).prop_map(Op::Pin),
        1 => (0usize..8).prop_map(Op::Unpin),
        1 => (0u8..9).prop_map(Op::Note),
        1 => (0usize..8, 0u8..9).prop_map(|(a, t)| Op::EditNote(a, t)),
        1 => (0usize..8).prop_map(Op::DeleteNote),
        1 => (0u8..4, 0u32..1_500).prop_map(|(n, w)| Op::Plan(n, w)),
        1 => (0usize..4, 0u8..7, 0u32..2_500).prop_map(|(i, k, w)| Op::PlanAdd(i, k, w)),
        1 => (0usize..4, 0usize..6, 0u32..2_500).prop_map(|(i, a, w)| Op::PlanWidth(i, a, w)),
        1 => (0usize..4, 0u8..4).prop_map(|(i, n)| Op::PlanRename(i, n)),
        1 => (0usize..4).prop_map(Op::PlanDelete),
        1 => (0usize..5, 0u8..4, 0u32..1_500).prop_map(|(i, n, w)| Op::Replace(i, n, w)),
        1 => (0usize..4, any::<bool>()).prop_map(|(i, x)| Op::PlanPin(i, x)),
    ]
}

fn pick(list: &[String], i: usize) -> Option<String> {
    (!list.is_empty()).then(|| list[i % list.len()].clone())
}

fn plan<S: Store>(street: &Street<S>, i: usize) -> Option<String> {
    let ids: Vec<_> = street.view().plans.into_iter().map(|p| p.id).collect();
    pick(&ids, i)
}

fn blocks(n: u8, width: u32) -> Vec<(u8, u32)> {
    (0..n).map(|k| (k, width)).collect()
}

pub fn apply<S: Store>(street: &mut Street<S>, op: &Op) {
    const RANKINGS: [&str; 6] = ["A", "B", "A,B", "B,A", "A,A,B", ""];
    match *op {
        Op::Add(at, kind, width) => drop(street.add_segment(at, kind, width).expect("write")),
        Op::Move(i, to) => {
            if let Some(id) = pick(&street.segment_ids(), i) {
                street.move_segment(&id, to).expect("write");
            }
        }
        Op::Width(i, w) => {
            if let Some(id) = pick(&street.segment_ids(), i) {
                street.set_width(&id, w).expect("write");
            }
        }
        Op::Delete(i) => {
            if let Some(id) = pick(&street.segment_ids(), i) {
                street.delete_segment(&id).expect("write");
            }
        }
        Op::Total(t) => street.set_total(t).expect("write"),
        Op::Vote(p, r) => street
            .vote(&format!("p{p}"), RANKINGS[usize::from(r) % 6])
            .expect("write"),
        Op::Pin(at) => drop(street.add_pin(at, "hazard").expect("write")),
        Op::Unpin(i) => {
            let ids: Vec<_> = street.view().pins.into_keys().collect();
            if let Some(id) = pick(&ids, i) {
                street.delete_pin(&id).expect("write");
            }
        }
        Op::Note(t) => drop(street.add_note(&format!("note {t}")).expect("write")),
        Op::EditNote(i, t) => {
            let ids: Vec<_> = street.view().notes.into_keys().collect();
            if let Some(id) = pick(&ids, i) {
                street.edit_note(&id, &format!("edit {t}")).expect("write");
            }
        }
        Op::DeleteNote(i) => {
            let ids: Vec<_> = street.view().notes.into_keys().collect();
            if let Some(id) = pick(&ids, i) {
                street.delete_note(&id).expect("write");
            }
        }
        Op::Plan(n, w) => drop(street.add_plan("plan", &blocks(n, w)).expect("write")),
        Op::PlanAdd(i, kind, w) => {
            if let Some(id) = plan(street, i) {
                street.add_segment_in(&id, 1, kind, w).expect("write");
            }
        }
        Op::PlanWidth(i, at, w) => {
            if let Some(id) = plan(street, i)
                && let Some(segment) = pick(&street.segment_ids_in(&id), at)
            {
                street.set_width(&segment, w).expect("write");
                street.move_segment(&segment, 0).expect("write");
            }
        }
        Op::PlanRename(i, n) => {
            if let Some(id) = plan(street, i) {
                street
                    .rename_plan(&id, &format!("plan {n}"))
                    .expect("write");
            }
        }
        Op::PlanDelete(i) => {
            if let Some(id) = plan(street, i) {
                street.delete_plan(&id).expect("write");
            }
        }
        Op::Replace(i, n, w) => {
            let id = if i == 4 { None } else { plan(street, i) };
            let id = id.as_deref().unwrap_or(BASE);
            street.replace_section(id, &blocks(n, w)).expect("write");
        }
        Op::PlanPin(i, junction) => {
            let id = plan(street, i).unwrap_or_default();
            let at = (!junction).then_some(400);
            street.add_pin_in(&id, at, "hazard").expect("write");
        }
    }
}

pub const ROOM: u64 = 0x5eed;

/// A shared base plus `n` replicas that all start from it.
pub fn replicas<S: Store>(base: &[Op], n: usize) -> Vec<Street<S>> {
    let mut first = Street::<S>::create(ROOM, 2_000, 1);
    base.iter().for_each(|o| apply(&mut first, o));
    let snapshot = first.store.snapshot();
    (0..n)
        .map(|i| Street::join(&snapshot, 10 + i as u64).expect("own snapshot"))
        .collect()
}

fn state<S: Store>(s: &Street<S>) -> (Entries, View) {
    (s.store.entries(), s.view())
}

fn check_convergence<S: Store>(
    base: &[Op],
    scripts: &[Vec<Op>],
    order: &[usize],
    early_sync: bool,
) -> Result<(), TestCaseError> {
    let mut reps = replicas::<S>(base, scripts.len());
    for (rep, script) in reps.iter_mut().zip(scripts) {
        script[..script.len() / 2]
            .iter()
            .for_each(|o| apply(rep, o));
    }
    if early_sync {
        let data = reps[0].store.snapshot();
        reps[1].store.import(&data).expect("import");
    }
    for (rep, script) in reps.iter_mut().zip(scripts) {
        script[script.len() / 2..]
            .iter()
            .for_each(|o| apply(rep, o));
    }
    let exports: Vec<_> = reps.iter_mut().map(|r| r.store.snapshot()).collect();
    let n = reps.len();
    for (i, rep) in reps.iter_mut().enumerate() {
        // Each replica gets its own order, and one file arrives twice.
        for step in 0..=n {
            let from = order[(i + step) % order.len()] % n;
            rep.store.import(&exports[from]).expect("import");
        }
        for data in &exports {
            rep.store.import(data).expect("import");
        }
    }
    let expected = state(&reps[0]);
    for rep in &reps {
        prop_assert_eq!(&state(rep), &expected);
        prop_assert!(rep.view().is_legal(), "illegal view: {:?}", rep.view());
    }
    Ok(())
}

/// 500 random cases by default (criteria G1 and G2).
pub fn convergence<S: Store>() {
    let script = || prop::collection::vec(op(), 0..14);
    let strategy = (
        script(),
        prop::collection::vec(script(), 2..=3),
        Just(vec![0usize, 1, 2]).prop_shuffle(),
        any::<bool>(),
    );
    let mut runner = proptest::test_runner::TestRunner::new(ProptestConfig {
        cases: 500,
        failure_persistence: None,
        ..ProptestConfig::default()
    });
    runner
        .run(&strategy, |(base, scripts, order, early)| {
            check_convergence::<S>(&base, &scripts, &order, early)
        })
        .unwrap();
}

fn sync<S: Store>(a: &mut Street<S>, b: &mut Street<S>) {
    let (da, db) = (a.store.snapshot(), b.store.snapshot());
    a.store.import(&db).expect("import");
    b.store.import(&da).expect("import");
    assert_eq!(state(a), state(b));
}

fn two_with_segments<S: Store>() -> (Street<S>, Street<S>, Vec<String>) {
    let base = [Op::Add(0, 0, 200), Op::Add(1, 1, 300), Op::Add(2, 2, 200)];
    let mut r = replicas::<S>(&base, 2);
    let (b, a) = (r.pop().unwrap(), r.pop().unwrap());
    let ids = a.segment_ids();
    (a, b, ids)
}

pub fn concurrent_move_does_not_duplicate<S: Store>() {
    let (mut a, mut b, ids) = two_with_segments::<S>();
    a.move_segment(&ids[0], 2).expect("write");
    b.move_segment(&ids[0], 1).expect("write");
    sync(&mut a, &mut b);
    assert_eq!(a.segment_ids().len(), 3);
}

pub fn delete_beats_concurrent_resize_and_move<S: Store>() {
    let (mut a, mut b, ids) = two_with_segments::<S>();
    a.delete_segment(&ids[1]).expect("write");
    b.set_width(&ids[1], 500).expect("write");
    b.move_segment(&ids[1], 0).expect("write");
    sync(&mut a, &mut b);
    assert_eq!(a.segment_ids(), vec![ids[0].clone(), ids[2].clone()]);
}

pub fn one_vote_per_participant<S: Store>() {
    let (mut a, mut b, _) = two_with_segments::<S>();
    a.vote("p1", "A,B,A").expect("write");
    a.vote("p2", "B").expect("write");
    b.vote("p1", "B,A").expect("write");
    sync(&mut a, &mut b);
    let votes = a.view().votes;
    assert_eq!(votes.len(), 2);
    assert!(votes["p1"] == ["A", "B"] || votes["p1"] == ["B", "A"]);
}

pub fn plans_are_separate_sections<S: Store>() {
    let (mut a, mut b, ids) = two_with_segments::<S>();
    let plan = a
        .add_plan("A", &[(0, 300), (4, 200), (6, 300)])
        .expect("write");
    sync(&mut a, &mut b);
    assert_eq!(b.segment_ids(), ids);
    let blocks: Vec<_> = b.view().plans[0]
        .segments
        .iter()
        .map(|s| (s.kind, s.width))
        .collect();
    assert_eq!(blocks, [(0, 300), (4, 200), (6, 300)]);
    // Two plans made at the same time are both kept, in the same order everywhere.
    a.add_plan("B", &[]).expect("write");
    b.add_plan("B", &[]).expect("write");
    b.add_pin_in(&plan, None, "junction").expect("write");
    sync(&mut a, &mut b);
    assert_eq!(a.view().plans.len(), 3);
    assert_eq!(a.view().plans[0].id, plan);
    // Deleting a plan beats an edit made meanwhile, and hides what was on it.
    a.delete_plan(&plan).expect("write");
    b.add_segment_in(&plan, 0, 1, 300).expect("write");
    b.rename_plan(&plan, "late").expect("write");
    sync(&mut a, &mut b);
    assert_eq!(a.view().plans.len(), 2);
    assert!(a.view().pins.is_empty());
    assert_eq!(a.segment_ids(), ids);
}

pub fn a_replaced_section_keeps_concurrent_additions<S: Store>() {
    let (mut a, mut b, _) = two_with_segments::<S>();
    a.replace_section(BASE, &[(1, 300), (1, 300)])
        .expect("write");
    b.add_segment(0, 2, 200).expect("write");
    sync(&mut a, &mut b);
    let mut kinds: Vec<_> = a.view().segments.iter().map(|s| s.kind).collect();
    kinds.sort_unstable();
    assert_eq!(kinds, [1, 1, 2]);
}

/// Same user edits, with and without a sync (and a redraw) in the middle.
fn run_history<S: Store>(write_back: bool, sync_early: bool) -> View {
    let (mut a, mut b, ids) = two_with_segments::<S>();
    a.set_total(900).expect("write");
    a.set_width(&ids[0], 600).expect("write");
    if sync_early {
        sync(&mut a, &mut b);
    }
    if write_back {
        // The rejected design: store the normalised widths.
        for s in a.view().segments {
            a.set_width(&s.id, s.width).expect("write");
        }
    }
    b.set_total(2_000).expect("write");
    sync(&mut a, &mut b);
    a.set_total(2_000).expect("write");
    sync(&mut a, &mut b);
    a.view()
}

pub fn derived_normalisation_ignores_history<S: Store>() {
    assert_eq!(
        run_history::<S>(false, false),
        run_history::<S>(false, true)
    );
    // Writing normalised values back still converges, but loses what the user asked for.
    assert_ne!(
        run_history::<S>(true, false).segments,
        run_history::<S>(false, false).segments
    );
}

pub fn offline_file_round_trip_and_rejections<S: Store>() {
    let (mut a, mut b, ids) = two_with_segments::<S>();
    a.set_width(&ids[0], 333).expect("write");
    let good = a.export_file().unwrap();
    b.import_file(&good).unwrap();
    assert_eq!(state(&a), state(&b));
    let before = state(&b);
    for cut in [0, 1, file::HEADER - 1, file::HEADER, good.len() - 1] {
        assert!(b.import_file(&good[..cut]).is_err());
    }
    assert_eq!(
        b.import_file(&vec![0; file::MAX_FILE + 1]),
        Err(Error::TooLarge)
    );
    let mut other = Street::<S>::create(ROOM + 1, 900, 77);
    assert_eq!(
        b.import_file(&other.export_file().unwrap()),
        Err(Error::WrongRoom)
    );
    // A forged header cannot smuggle another room's document in.
    let forged = file::wrap(S::LIBRARY, ROOM, &other.store.snapshot()).unwrap();
    assert_eq!(b.import_file(&forged), Err(Error::WrongRoom));
    let junk = file::wrap(S::LIBRARY, ROOM, b"not a snapshot").unwrap();
    assert!(b.import_file(&junk).is_err());
    assert_eq!(state(&b), before);
}

pub fn hostile_values_stay_legal<S: Store>() {
    let mut s = Street::<S>::create(ROOM, 2_000, 1);
    s.store.put("total", Val::Int(i64::MIN)).expect("write");
    for (i, position) in ["", "0", "V0", "V", "V"].into_iter().enumerate() {
        s.store
            .put(&format!("seg/x{i}/k"), Val::Int(1))
            .expect("write");
        s.store
            .put(&format!("seg/x{i}/w"), Val::Int(i64::MAX))
            .expect("write");
        s.store
            .put(&format!("seg/x{i}/p"), Val::Str(position.into()))
            .expect("write");
    }
    s.store.commit();
    s.add_segment(1, 1, 300).expect("write");
    assert!(s.view().is_legal());
}

#[macro_export]
macro_rules! backend_tests {
    ($store:ty) => {
        macro_rules! run {
            ($name:ident) => {
                #[test]
                fn $name() {
                    $crate::testkit::$name::<$store>();
                }
            };
        }
        run!(convergence);
        run!(concurrent_move_does_not_duplicate);
        run!(delete_beats_concurrent_resize_and_move);
        run!(one_vote_per_participant);
        run!(plans_are_separate_sections);
        run!(a_replaced_section_keeps_concurrent_additions);
        run!(derived_normalisation_ignores_history);
        run!(offline_file_round_trip_and_rejections);
        run!(hostile_values_stay_legal);
    };
}
