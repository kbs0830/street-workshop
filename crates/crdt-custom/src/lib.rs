//! A last-writer-wins map: the whole CRDT this project needs.
//!
//! Each key holds one `(counter, peer, value or tombstone)`. Merging keeps, per key, the
//! entry that is greater in a total order, so it is commutative, associative and idempotent.
//! Design and limits: `docs/ARCHITECTURE.md` section 6.

#![forbid(unsafe_code)]

pub mod codec;

use std::collections::{BTreeMap, HashSet, btree_map};
use std::hash::{DefaultHasher, Hash, Hasher};
use street_core::{Entries, Error, Revision, Stamp, Store, Val, file};

/// A document has to fit in one offline file.
pub const MAX_DOC: usize = file::MAX_FILE - file::HEADER;
pub const MAX_ENTRIES: usize = 50_000;
pub const MAX_KEY: usize = 128;
pub const MAX_TEXT_BYTES: usize = 4_096;
/// A counter is `lamport (31 bits) | delete (1 bit) | revision (16 bits)`.
pub const MAX_COUNTER: u64 = (1 << 48) - 1;
/// Set by a write that deletes; a revision keeps the bit of the write it replaces.
pub const DELETE_BIT: u64 = 1 << 16;
pub const LAMPORT_SHIFT: u32 = 17;
/// Far above any real editing session.
pub const MAX_LAMPORT: u64 = MAX_COUNTER >> LAMPORT_SHIFT;
const REVISION: u64 = DELETE_BIT - 1;

/// The order of the variants is the last tie-break.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Slot {
    Int(i64),
    Str(String),
    Deleted,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Entry {
    pub counter: u64,
    pub peer: u64,
    pub slot: Slot,
}

impl Entry {
    /// Lamport, then delete over write, then peer. The revision comes after the peer, so an
    /// undo sorts right behind the write it undoes and changes nothing against anyone else.
    fn rank(&self) -> (u64, u64, u64, bool, &Slot) {
        (
            self.counter >> 16,
            self.peer,
            self.counter & REVISION,
            self.slot == Slot::Deleted,
            &self.slot,
        )
    }

    /// At the last lamport value only a real delete may carry the delete bit, so that a
    /// crafted value there can still be deleted.
    pub fn counter_is_valid(counter: u64, slot: &Slot) -> bool {
        (1..=MAX_COUNTER).contains(&counter)
            && (counter >> LAMPORT_SHIFT < MAX_LAMPORT
                || counter & DELETE_BIT == 0
                || *slot == Slot::Deleted)
    }
}

fn digest(key: &str, entry: &Entry) -> u64 {
    // Not stable across builds; a mismatch only re-sends an entry, which merging ignores.
    let mut h = DefaultHasher::new();
    (key, entry).hash(&mut h);
    h.finish()
}

fn slot(value: Option<Val>) -> Result<Slot, Error> {
    match value {
        None => Ok(Slot::Deleted),
        Some(Val::Int(i)) => Ok(Slot::Int(i)),
        Some(Val::Str(s)) if s.len() <= MAX_TEXT_BYTES => Ok(Slot::Str(s)),
        Some(Val::Str(_)) => Err(Error::TooLong),
    }
}

fn value(slot: &Slot) -> Option<Val> {
    match slot {
        Slot::Int(i) => Some(Val::Int(*i)),
        Slot::Str(s) => Some(Val::Str(s.clone())),
        Slot::Deleted => None,
    }
}

pub struct CustomStore {
    map: BTreeMap<String, Entry>,
    peer: u64,
    /// Highest counter in `map`.
    clock: u64,
    /// Encoded size of `map`.
    size: usize,
}

impl CustomStore {
    /// Applies every incoming entry that beats the current one, or nothing at all.
    fn merge(&mut self, mut incoming: Vec<(String, Entry)>) -> Result<(), Error> {
        let (mut count, mut added, mut removed) = (self.map.len(), 0, 0);
        incoming.retain(|(key, new)| match self.map.get(key) {
            Some(old) if new.rank() <= old.rank() => false,
            old => {
                added += codec::entry_len(key, &new.slot);
                match old {
                    Some(old) => removed += codec::entry_len(key, &old.slot),
                    None => count += 1,
                }
                true
            }
        });
        let size = self.size + added - removed;
        if count > MAX_ENTRIES || size > MAX_DOC {
            return Err(Error::TooLarge);
        }
        self.size = size;
        for (key, entry) in incoming {
            self.clock = self.clock.max(entry.counter);
            match self.map.entry(key) {
                btree_map::Entry::Occupied(mut o) => {
                    o.insert(entry);
                }
                btree_map::Entry::Vacant(v) => {
                    v.insert(entry);
                }
            }
        }
        Ok(())
    }

    /// An entry that beats the current one for this key.
    fn fresh(&self, key: &str, value: Option<Val>) -> Result<Entry, Error> {
        let slot = slot(value)?;
        if key.len() > MAX_KEY {
            return Err(Error::TooLong);
        }
        let old = self.map.get(key);
        let seen = self.clock >> LAMPORT_SHIFT;
        let lamport = if seen < MAX_LAMPORT {
            seen + 1
        } else {
            // The clock was pushed to the limit: only order this key against itself.
            old.map_or(1, |e| ((e.counter >> LAMPORT_SHIFT) + 1).min(MAX_LAMPORT))
        };
        let delete = if slot == Slot::Deleted { DELETE_BIT } else { 0 };
        let entry = Entry {
            counter: lamport << LAMPORT_SHIFT | delete,
            peer: self.peer,
            slot,
        };
        if old.is_some_and(|e| entry.rank() < e.rank()) {
            return Err(Error::Frozen);
        }
        Ok(entry)
    }

    fn apply(&mut self, batch: BTreeMap<String, Entry>) -> Result<(), Error> {
        self.merge(batch.into_iter().collect())
            .map_err(|_| Error::Full)
    }

    /// The whole state, tombstones included.
    pub fn raw(&self) -> &BTreeMap<String, Entry> {
        &self.map
    }
}

impl Store for CustomStore {
    const LIBRARY: u8 = 3;

    fn new(peer: u64) -> Self {
        Self {
            map: BTreeMap::new(),
            peer,
            clock: 0,
            size: codec::FRAME,
        }
    }

    fn load(snapshot: &[u8], peer: u64) -> Result<Self, Error> {
        let mut store = Self::new(peer);
        store.import(snapshot)?;
        Ok(store)
    }

    /// A local write is a merge of entries newer than everything seen.
    fn write(&mut self, changes: Vec<(String, Option<Val>)>) -> Result<(), Error> {
        let mut batch = BTreeMap::new();
        for (key, value) in changes {
            let old = self.map.get(&key);
            // Only what has been seen can be deleted, so unknown keys leave no tombstone.
            if value.is_none() && old.is_none_or(|e| e.slot == Slot::Deleted) {
                continue;
            }
            let entry = self.fresh(&key, value)?;
            batch.insert(key, entry);
        }
        self.apply(batch)
    }

    fn revise(&mut self, changes: Vec<Revision>) -> Result<(), Error> {
        let mut batch = BTreeMap::new();
        for (key, value, expect) in changes {
            let entry = match expect {
                None => self.fresh(&key, value)?,
                Some(stamp) => {
                    if self.stamp(&key) != Some(stamp) || stamp.0 & REVISION == REVISION {
                        return Err(Error::Frozen);
                    }
                    let (counter, slot) = (stamp.0 + 1, slot(value)?);
                    if !Entry::counter_is_valid(counter, &slot) {
                        return Err(Error::Frozen);
                    }
                    Entry {
                        counter,
                        peer: self.peer,
                        slot,
                    }
                }
            };
            batch.insert(key, entry);
        }
        self.apply(batch)
    }

    fn get(&self, key: &str) -> Option<Val> {
        self.map.get(key).and_then(|e| value(&e.slot))
    }

    fn stamp(&self, key: &str) -> Option<Stamp> {
        self.map.get(key).map(|e| (e.counter, e.peer))
    }

    fn entries(&self) -> Entries {
        self.map
            .iter()
            .filter_map(|(k, e)| Some((k.clone(), value(&e.slot)?)))
            .collect()
    }

    fn commit(&mut self) {}

    fn snapshot(&mut self) -> Vec<u8> {
        codec::encode(self.map.iter().map(|(k, e)| (k.as_str(), e)))
    }

    fn version(&mut self) -> Vec<u8> {
        let hashes: Vec<_> = self.map.iter().map(|(k, e)| digest(k, e)).collect();
        codec::encode_version(&hashes)
    }

    fn export_since(&mut self, version: &[u8]) -> Result<Vec<u8>, Error> {
        let seen: HashSet<u64> = codec::decode_version(version)
            .map_err(|_| Error::Corrupt)?
            .into_iter()
            .collect();
        Ok(codec::encode(
            self.map
                .iter()
                .filter(|(k, e)| !seen.contains(&digest(k, e)))
                .map(|(k, e)| (k.as_str(), e)),
        ))
    }

    fn import(&mut self, data: &[u8]) -> Result<(), Error> {
        let incoming = codec::decode(data).map_err(|_| Error::Corrupt)?;
        self.merge(incoming)
    }
}
