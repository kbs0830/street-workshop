//! Extra conditions for the custom core: merge algebra, hostile counters, limits, decoder.

use crdt_custom::codec::{self, Reject};
use crdt_custom::{CustomStore, Entry, MAX_COUNTER, MAX_ENTRIES, MAX_KEY, MAX_TEXT_BYTES, Slot};
use proptest::prelude::*;
use std::collections::BTreeMap;
use street_core::testkit::{self, ROOM};
use street_core::{Error, Store, Street, Val};

type Doc = BTreeMap<String, Entry>;

/// Few keys, peers and counters, so that ties and reused peer ids are common.
fn doc() -> impl Strategy<Value = Doc> {
    let slot = prop_oneof![
        (0i64..3).prop_map(Slot::Int),
        "[ab]{0,2}".prop_map(Slot::Str),
        Just(Slot::Deleted),
    ];
    let counter = prop_oneof![8 => 1u64..5, 1 => Just(MAX_COUNTER - 1), 1 => Just(MAX_COUNTER)];
    let entry = (counter, 0u64..3, slot).prop_map(|(counter, peer, slot)| Entry {
        counter,
        peer,
        slot,
    });
    prop::collection::btree_map("k[0-5]", entry, 0..7)
}

fn bytes(doc: &Doc) -> Vec<u8> {
    codec::encode(doc.iter().map(|(k, e)| (k.as_str(), e)))
}

fn join(docs: &[&Doc]) -> CustomStore {
    let mut store = CustomStore::new(9);
    for d in docs {
        store.import(&bytes(d)).expect("valid document");
    }
    store
}

fn merged(docs: &[&Doc]) -> Doc {
    join(docs).raw().clone()
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 2_000, failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn merge_is_a_join(a in doc(), b in doc(), c in doc()) {
        prop_assert_eq!(merged(&[&a, &b]), merged(&[&b, &a]));
        let (ab, bc) = (merged(&[&a, &b]), merged(&[&b, &c]));
        prop_assert_eq!(merged(&[&ab, &c]), merged(&[&a, &bc]));
        prop_assert_eq!(merged(&[&a, &a, &b, &a]), ab);
    }

    #[test]
    fn snapshot_and_delta_carry_everything(a in doc(), b in doc()) {
        let (mut x, mut y) = (join(&[&a]), join(&[&b]));
        let reloaded = CustomStore::load(&x.snapshot(), 1).unwrap();
        prop_assert_eq!(reloaded.raw(), x.raw());
        let (vx, vy) = (x.version(), y.version());
        let (to_x, to_y) = (y.export_since(&vx).unwrap(), x.export_since(&vy).unwrap());
        x.import(&to_x).unwrap();
        y.import(&to_y).unwrap();
        let union = merged(&[&a, &b]);
        prop_assert_eq!(x.raw(), &union);
        prop_assert_eq!(y.raw(), &union);
        prop_assert_eq!(x.export_since(&y.version()).unwrap().len(), codec::FRAME);
    }

    #[test]
    fn random_bytes_never_panic(data in prop::collection::vec(any::<u8>(), 0..512)) {
        let mut framed = b"SWC1".to_vec();
        framed.extend_from_slice(&data);
        framed.extend_from_slice(&crc32fast::hash(&framed).to_le_bytes());
        let _ = codec::decode(&data);
        let _ = codec::decode(&framed);
        let _ = codec::decode_version(&data);
    }

    /// Two tabs or a restored file: every replica writes under the same peer id.
    #[test]
    fn reused_peer_id_still_converges(
        scripts in prop::collection::vec(prop::collection::vec(testkit::op(), 0..10), 2..=3),
    ) {
        let base = Street::<CustomStore>::create(ROOM, 2_000, 7).store.snapshot();
        let mut reps: Vec<_> = scripts
            .iter()
            .map(|_| Street::<CustomStore>::join(&base, 7).unwrap())
            .collect();
        for (rep, script) in reps.iter_mut().zip(&scripts) {
            script.iter().for_each(|o| testkit::apply(rep, o));
        }
        let exports: Vec<_> = reps.iter_mut().map(|r| r.store.snapshot()).collect();
        for (i, rep) in reps.iter_mut().enumerate() {
            for step in 0..exports.len() {
                rep.store.import(&exports[(i + step) % exports.len()]).unwrap();
            }
        }
        for rep in &reps[1..] {
            prop_assert_eq!(rep.store.raw(), reps[0].store.raw());
            prop_assert_eq!(rep.view(), reps[0].view());
            prop_assert!(rep.view().is_legal());
        }
    }
}

fn entry(counter: u64, peer: u64, slot: Slot) -> Entry {
    Entry {
        counter,
        peer,
        slot,
    }
}

#[test]
fn same_stamp_different_value_resolves_the_same_way() {
    let one: Doc = [("k".into(), entry(3, 5, Slot::Int(1)))].into();
    let two: Doc = [("k".into(), entry(3, 5, Slot::Int(2)))].into();
    assert_eq!(join(&[&one, &two]).entries()["k"], Val::Int(2));
    assert_eq!(join(&[&two, &one]).entries()["k"], Val::Int(2));
}

#[test]
fn writes_advance_past_the_highest_counter_seen() {
    let theirs: Doc = [("other".into(), entry(1_000, 99, Slot::Int(1)))].into();
    let mut s = join(&[&theirs]);
    s.put("k", Val::Int(1));
    assert_eq!(s.raw()["k"].counter, 1_001);
}

#[test]
fn a_counter_pushed_to_the_limit_freezes_only_its_own_key() {
    let hostile: Doc = [("total".into(), entry(MAX_COUNTER, u64::MAX, Slot::Int(1)))].into();
    let mut a = join(&[&hostile]);
    let mut b = join(&[&hostile]);
    // Other keys keep working, including repeated writes, and still replicate.
    for i in 0..3 {
        a.put("k", Val::Int(i));
        assert_eq!(a.entries()["k"], Val::Int(i));
    }
    b.import(&a.snapshot()).unwrap();
    assert_eq!(b.entries()["k"], Val::Int(2));
    // The frozen key cannot be rewritten, but it can be deleted.
    a.put("total", Val::Int(2_000));
    assert_eq!(a.entries()["total"], Val::Int(1));
    a.delete("total");
    assert!(!a.entries().contains_key("total"));
    b.import(&a.snapshot()).unwrap();
    assert_eq!(a.raw(), b.raw());
}

#[test]
fn counters_beyond_the_limit_are_refused_without_side_effects() {
    let mut s = CustomStore::new(1);
    s.put("k", Val::Int(1));
    let before = s.raw().clone();
    for counter in [0, MAX_COUNTER + 1, u64::MAX] {
        let bad: Doc = [
            ("a".into(), entry(1, 1, Slot::Int(1))),
            ("k".into(), entry(counter, 1, Slot::Int(2))),
        ]
        .into();
        assert_eq!(codec::decode(&bytes(&bad)), Err(Reject::Counter));
        assert_eq!(s.import(&bytes(&bad)), Err(Error::Corrupt));
        assert_eq!(s.raw(), &before);
    }
}

#[test]
fn size_limits_hold_for_local_writes_and_imports() {
    let mut s = CustomStore::new(1);
    s.put(&"k".repeat(MAX_KEY + 1), Val::Int(1));
    s.put("k", Val::Str("x".repeat(MAX_TEXT_BYTES + 1)));
    assert!(s.raw().is_empty());

    let big = |prefix: &str| {
        let mut s = CustomStore::new(1);
        for i in 0..300 {
            s.put(
                &format!("{prefix}{i}"),
                Val::Str("x".repeat(MAX_TEXT_BYTES)),
            );
        }
        s
    };
    let (mut a, mut b) = (big("a"), big("b"));
    assert!(a.snapshot().len() <= crdt_custom::MAX_DOC);
    let before = a.raw().clone();
    assert_eq!(a.import(&b.snapshot()), Err(Error::TooLarge));
    assert_eq!(a.raw(), &before);

    let mut many = CustomStore::new(1);
    for i in 0..=MAX_ENTRIES {
        many.put(&format!("{i}"), Val::Int(0));
    }
    assert_eq!(many.raw().len(), MAX_ENTRIES);
    assert!(CustomStore::load(&many.snapshot(), 2).is_ok());
}

/// Tombstones are never collected: record how far a document gets before it is full.
#[test]
fn tombstones_accumulate_until_the_document_is_full() {
    let mut s = Street::<CustomStore>::create(ROOM, 2_000, u64::MAX);
    let mut cycles = 0;
    loop {
        let id = s.add_segment(0, 1, 300);
        if s.segment_ids().is_empty() {
            break;
        }
        s.delete_segment(&id);
        cycles += 1;
        assert!(cycles < 100_000);
    }
    let size = s.store.snapshot().len();
    println!(
        "add+delete cycles: {cycles}, entries: {}, bytes: {size}",
        s.store.raw().len()
    );
    assert!(cycles > 5_000);
    assert!(s.export_file().is_ok());
}

#[test]
fn mutated_documents_reach_the_parser_and_stay_usable() {
    let mut source = Street::<CustomStore>::create(ROOM, 3_000, 1);
    for i in 0..20 {
        source.add_segment(i, (i % 6) as u8, 200);
    }
    source.add_pin(100, "hazard");
    source.vote("p1", "A,B");
    let id = source.add_note("note");
    source.delete_note(&id);
    let good = source.store.snapshot();

    let mut x = 0x1234_5678u64;
    let mut next = move |n: usize| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        (x % n as u64) as usize
    };
    let mut seen: BTreeMap<Option<Reject>, u32> = BTreeMap::new();
    for i in 0..20_000 {
        let mut bad = good.clone();
        match i % 4 {
            0 => bad.truncate(next(good.len())),
            3 => {
                let at = 4 + next(good.len() - 8);
                bad[at..at + 4].fill(0xff);
            }
            _ => {
                for _ in 0..=next(4) {
                    let at = next(bad.len());
                    bad[at] ^= 1 + next(255) as u8;
                }
            }
        }
        if bad.len() >= 4 {
            let end = bad.len() - 4;
            let crc = crc32fast::hash(&bad[..end]).to_le_bytes();
            bad[end..].copy_from_slice(&crc);
        }
        let result = codec::decode(&bad);
        *seen.entry(result.as_ref().err().copied()).or_default() += 1;
        if result.is_ok() {
            // Accepted input must not poison later use.
            let mut s = Street::<CustomStore>::join(&bad, 2).unwrap();
            s.add_segment(1, 1, 300);
            s.set_total(1_500);
            assert!(s.view().is_legal());
            Street::<CustomStore>::join(&s.store.snapshot(), 3).unwrap();
        }
    }
    println!("decode outcomes (None = accepted): {seen:?}");
    for reached in [
        None,
        Some(Reject::Count),
        Some(Reject::Truncated),
        Some(Reject::Key),
        Some(Reject::Order),
        Some(Reject::Counter),
        Some(Reject::Tag),
        Some(Reject::Value),
        Some(Reject::Trailing),
    ] {
        assert!(seen.contains_key(&reached), "never reached {reached:?}");
    }
}
