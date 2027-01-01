//! Extra conditions for the custom core: merge algebra, hostile counters, limits, decoder.

use crdt_custom::codec::{self, Reject};
use crdt_custom::{
    CustomStore, DELETE_BIT, Entry, LAMPORT_SHIFT, MAX_COUNTER, MAX_ENTRIES, MAX_KEY, MAX_LAMPORT,
    MAX_TEXT_BYTES, Slot,
};
use proptest::prelude::*;
use std::collections::BTreeMap;
use street_core::testkit::{self, ROOM};
use street_core::{Error, Store, Street, Val};

type Doc = BTreeMap<String, Entry>;

/// The highest counter a live value may carry.
const LAST_LIVE: u64 = MAX_LAMPORT << LAMPORT_SHIFT | 0xffff;

/// Few keys, peers and counters, so that ties and reused peer ids are common.
fn doc() -> impl Strategy<Value = Doc> {
    let slot = prop_oneof![
        (0i64..3).prop_map(Slot::Int),
        "[ab]{0,2}".prop_map(Slot::Str),
        Just(Slot::Deleted),
    ];
    // Lamport, delete bit and revision all collide often.
    let low = (1u64..4, 0u64..2, 0u64..3)
        .prop_map(|(l, d, r)| (l << LAMPORT_SHIFT) | (d * DELETE_BIT) | r);
    let counter = prop_oneof![8 => low, 1 => Just(LAST_LIVE - 1), 1 => Just(LAST_LIVE)];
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
        let mut framed = b"SWC2".to_vec();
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
    let seen = 1_000 << LAMPORT_SHIFT;
    let theirs: Doc = [("other".into(), entry(seen, 99, Slot::Int(1)))].into();
    let mut s = join(&[&theirs]);
    s.put("k", Val::Int(1)).unwrap();
    assert_eq!(s.raw()["k"].counter, 1_001 << LAMPORT_SHIFT);
}

#[test]
fn a_counter_pushed_to_the_limit_freezes_only_its_own_key() {
    let hostile: Doc = [("total".into(), entry(LAST_LIVE, u64::MAX, Slot::Int(1)))].into();
    let mut a = join(&[&hostile]);
    let mut b = join(&[&hostile]);
    // Other keys keep working, including repeated writes, and still replicate.
    for i in 0..3 {
        a.put("k", Val::Int(i)).unwrap();
        assert_eq!(a.entries()["k"], Val::Int(i));
    }
    b.import(&a.snapshot()).unwrap();
    assert_eq!(b.entries()["k"], Val::Int(2));
    // The frozen key cannot be rewritten, but it can be deleted.
    let before = a.raw().clone();
    assert_eq!(a.put("total", Val::Int(2_000)), Err(Error::Frozen));
    assert_eq!(a.raw(), &before);
    a.delete("total").unwrap();
    assert!(!a.entries().contains_key("total"));
    b.import(&a.snapshot()).unwrap();
    assert_eq!(a.raw(), b.raw());
}

#[test]
fn counters_beyond_the_limit_are_refused_without_side_effects() {
    let mut s = CustomStore::new(1);
    s.put("k", Val::Int(1)).unwrap();
    let before = s.raw().clone();
    for counter in [0, MAX_COUNTER, MAX_COUNTER + 1, u64::MAX] {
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

/// Whatever was refused, the document still exports, deletes and merges.
fn still_usable(street: &mut Street<CustomStore>) {
    let file = street.export_file().unwrap();
    let mut other = Street::<CustomStore>::join(&street.store.snapshot(), 2).unwrap();
    if let Some(id) = other.segment_ids().first().cloned() {
        other.delete_segment(&id).unwrap();
    }
    street.import_file(&other.export_file().unwrap()).unwrap();
    assert_eq!(street.store.raw(), other.store.raw());
    street.import_file(&file).unwrap();
    assert_eq!(street.store.raw(), other.store.raw());
}

/// Fills the document with notes until exactly `free` bytes are left.
fn leave_free(store: &mut CustomStore, free: usize) {
    let mut i = 0;
    loop {
        let key = format!("note/{i:04}/text");
        let overhead = codec::entry_len(&key, &Slot::Str(String::new()));
        let left = crdt_custom::MAX_DOC - store.snapshot().len() - free;
        // Never leave a remainder too small to hold the next entry.
        let len = if left > overhead + MAX_TEXT_BYTES {
            MAX_TEXT_BYTES.min(left - 2 * overhead)
        } else {
            left - overhead
        };
        store.put(&key, Val::Str("x".repeat(len))).unwrap();
        if len == left - overhead {
            break;
        }
        i += 1;
    }
    assert_eq!(store.snapshot().len(), crdt_custom::MAX_DOC - free);
}

#[test]
fn a_too_long_write_is_reported_and_changes_nothing() {
    let mut s = Street::<CustomStore>::create(ROOM, 2_000, 1);
    s.add_segment(0, 1, 300).unwrap();
    let before = s.store.raw().clone();
    let long = "x".repeat(MAX_TEXT_BYTES + 1);
    assert_eq!(s.add_note(&long), Err(Error::TooLong));
    assert_eq!(s.add_pin(1, &long), Err(Error::TooLong));
    assert_eq!(s.vote(&"p".repeat(MAX_KEY), "A"), Err(Error::TooLong));
    // Neither half of the note or pin was written.
    assert_eq!(s.store.raw(), &before);
    still_usable(&mut s);
}

#[test]
fn a_write_to_a_full_document_is_reported_and_changes_nothing() {
    let mut s = Street::<CustomStore>::create(ROOM, 2_000, 1);
    let id = s.add_segment(0, 1, 300).unwrap();
    leave_free(&mut s.store, 0);
    let before = s.store.raw().clone();
    assert_eq!(s.vote("p1", "A"), Err(Error::Full));
    assert_eq!(s.add_segment(0, 1, 300), Err(Error::Full));
    assert_eq!(s.store.raw(), &before);
    // An edit that does not grow the document still works, and so does deleting.
    s.set_width(&id, 400).unwrap();
    still_usable(&mut s);
    s.delete_segment(&id).unwrap();

    let mut many = CustomStore::new(1);
    for i in 0..MAX_ENTRIES {
        many.put(&format!("{i}"), Val::Int(0)).unwrap();
    }
    assert_eq!(many.put("one more", Val::Int(0)), Err(Error::Full));
    assert_eq!(many.raw().len(), MAX_ENTRIES);
    assert!(CustomStore::load(&many.snapshot(), 2).is_ok());
}

#[test]
fn a_write_to_a_frozen_key_is_reported_and_changes_nothing() {
    let mut s = Street::<CustomStore>::create(ROOM, 2_000, 1);
    let hostile: Doc = [("total".into(), entry(LAST_LIVE, u64::MAX, Slot::Int(900)))].into();
    s.store.import(&bytes(&hostile)).unwrap();
    let before = s.store.raw().clone();
    assert_eq!(s.set_total(1_500), Err(Error::Frozen));
    // A batch containing the frozen key is refused as a whole.
    let batch = vec![
        ("vote/p1".into(), Some(Val::Str("A".into()))),
        ("total".into(), Some(Val::Int(1_500))),
    ];
    assert_eq!(s.store.write(batch), Err(Error::Frozen));
    assert_eq!(s.store.raw(), &before);
    s.add_segment(0, 1, 300).unwrap();
    still_usable(&mut s);
}

/// Room for the first key of a new segment but not for all three.
#[test]
fn an_action_that_only_partly_fits_is_not_applied() {
    let mut s = Street::<CustomStore>::create(ROOM, 2_000, 1);
    s.add_segment(0, 1, 300).unwrap();
    let one_key = codec::entry_len("seg/1-2/k", &Slot::Int(1));
    leave_free(&mut s.store, 2 * one_key - 1);
    let before = s.store.raw().clone();
    assert_eq!(s.add_segment(0, 1, 300), Err(Error::Full));
    assert_eq!(s.store.raw(), &before);
    // The space really was enough for one key.
    s.store.put("seg/1-2/k", Val::Int(1)).unwrap();
    still_usable(&mut s);
}

#[test]
fn imports_over_the_size_limit_are_refused_without_side_effects() {
    let big = |prefix: &str| {
        let mut s = CustomStore::new(1);
        for i in 0..300 {
            s.put(
                &format!("{prefix}{i}"),
                Val::Str("x".repeat(MAX_TEXT_BYTES)),
            )
            .unwrap();
        }
        s
    };
    let (mut a, mut b) = (big("a"), big("b"));
    let before = a.raw().clone();
    assert_eq!(a.import(&b.snapshot()), Err(Error::TooLarge));
    assert_eq!(a.raw(), &before);
}

/// Tombstones are never collected: record how far a document gets before it is full.
#[test]
fn tombstones_accumulate_until_the_document_is_full() {
    let mut s = Street::<CustomStore>::create(ROOM, 2_000, u64::MAX);
    let mut cycles = 0;
    let refused = loop {
        match s.add_segment(0, 1, 300) {
            Ok(id) => s.delete_segment(&id).unwrap(),
            Err(e) => break e,
        }
        cycles += 1;
        assert!(cycles < 100_000);
    };
    assert_eq!(refused, Error::Full);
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
        source.add_segment(i, (i % 6) as u8, 200).unwrap();
    }
    source.add_pin(100, "hazard").unwrap();
    source.vote("p1", "A,B").unwrap();
    let id = source.add_note("note").unwrap();
    source.delete_note(&id).unwrap();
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
            s.add_segment(1, 1, 300).unwrap();
            s.set_total(1_500).unwrap();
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
