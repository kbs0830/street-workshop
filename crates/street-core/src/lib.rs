//! Shared street document model, independent of the CRDT library behind it.
//!
//! The document is one flat key/value map, so both candidates run the exact same model.
//! Normalisation is a pure function of the merged map and is never written back.

pub mod file;
mod history;
pub mod position;
#[cfg(feature = "testkit")]
pub mod testkit;
pub mod view;

pub use history::Reverted;
use std::collections::BTreeMap;
pub use view::View;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Val {
    Int(i64),
    Str(String),
}

pub type Entries = BTreeMap<String, Val>;

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    TooLarge,
    Truncated,
    BadHeader,
    BadChecksum,
    WrongLibrary,
    WrongRoom,
    Corrupt,
    /// A key or string is over the store's length limit.
    TooLong,
    /// The document has no room for the write.
    Full,
    /// The key sits at the counter limit and this write cannot beat it.
    Frozen,
}

/// Identifies one write of one key: `(counter, peer)`.
pub type Stamp = (u64, u64);

/// A write with the stamp it expects to replace; `None` means a key never written.
pub type Revision = (String, Option<Val>, Option<Stamp>);

/// What a CRDT library has to provide.
pub trait Store: Sized {
    /// Identifier stored in offline files.
    const LIBRARY: u8;
    fn new(peer: u64) -> Self;
    fn load(snapshot: &[u8], peer: u64) -> Result<Self, Error>;
    /// Applies every change (`None` deletes the key) or, on error, none of them.
    fn write(&mut self, changes: Vec<(String, Option<Val>)>) -> Result<(), Error>;
    fn put(&mut self, key: &str, value: Val) -> Result<(), Error> {
        self.write(vec![(key.into(), Some(value))])
    }
    fn delete(&mut self, key: &str) -> Result<(), Error> {
        self.write(vec![(key.into(), None)])
    }
    fn entries(&self) -> Entries;
    fn get(&self, key: &str) -> Option<Val> {
        self.entries().remove(key)
    }
    /// Stores without stamps (the comparison candidates) keep no undo history.
    fn stamp(&self, _key: &str) -> Option<Stamp> {
        None
    }
    /// Writes that take the place of the writes they undo, all or none.
    fn revise(&mut self, changes: Vec<Revision>) -> Result<(), Error> {
        self.write(changes.into_iter().map(|(k, v, _)| (k, v)).collect())
    }
    fn commit(&mut self);
    fn snapshot(&mut self) -> Vec<u8>;
    fn version(&mut self) -> Vec<u8>;
    fn export_since(&mut self, version: &[u8]) -> Result<Vec<u8>, Error>;
    fn import(&mut self, data: &[u8]) -> Result<(), Error>;
}

pub struct Street<S: Store> {
    pub store: S,
    peer: u64,
    counter: u32,
    history: history::History,
}

impl<S: Store> Street<S> {
    /// Creates a room. Every other participant must start from its snapshot.
    pub fn create(room: u64, total_cm: u32, peer: u64) -> Self {
        let mut street = Self::wrap(S::new(peer), peer);
        street
            .write(vec![
                set("meta/room", Val::Str(format!("{room:016x}"))),
                set("total", Val::Int(total_cm.into())),
            ])
            .expect("two short entries fit an empty document");
        street.history = history::History::default();
        street
    }

    /// One user action: all of its keys change, or none do.
    fn write(&mut self, changes: Vec<(String, Option<Val>)>) -> Result<(), Error> {
        let before: Vec<_> = changes
            .iter()
            .map(|(k, _)| (k.clone(), self.store.get(k), self.store.stamp(k)))
            .collect();
        self.store.write(changes)?;
        self.store.commit();
        self.history.record(&self.store, before);
        Ok(())
    }

    /// Writes a new item. Undoing it retracts the item instead of deleting its keys.
    fn create_item(
        &mut self,
        item: &str,
        changes: Vec<(String, Option<Val>)>,
    ) -> Result<(), Error> {
        self.store.write(changes)?;
        self.store.commit();
        self.history.record_creation(format!("{item}/r"));
        Ok(())
    }

    /// Marks an edit of somebody else's item, which keeps it visible if they retract it.
    fn touch(&self, prefix: &str, id: &str, changes: &mut Vec<(String, Option<Val>)>) {
        if !id.starts_with(&format!("{:x}-", self.peer)) {
            changes.push(set(format!("{prefix}/{id}/t/{:x}", self.peer), Val::Int(1)));
        }
    }

    /// Takes back this session's latest action, where nobody has changed it since.
    /// `None` means there is nothing to undo.
    pub fn undo(&mut self) -> Result<Option<Reverted>, Error> {
        self.history.step(&mut self.store, false)
    }

    pub fn redo(&mut self) -> Result<Option<Reverted>, Error> {
        self.history.step(&mut self.store, true)
    }

    pub fn can_undo(&self) -> bool {
        self.history.can(false)
    }

    pub fn can_redo(&self) -> bool {
        self.history.can(true)
    }

    /// `peer` must be unique per editing session.
    pub fn join(snapshot: &[u8], peer: u64) -> Result<Self, Error> {
        Ok(Self::wrap(S::load(snapshot, peer)?, peer))
    }

    fn wrap(store: S, peer: u64) -> Self {
        Self {
            store,
            peer,
            counter: 0,
            history: history::History::default(),
        }
    }

    pub fn room(&self) -> u64 {
        room_of(&self.store.entries())
    }

    pub fn view(&self) -> View {
        View::from_entries(&self.store.entries())
    }

    fn next_id(&mut self) -> String {
        self.counter += 1;
        format!("{:x}-{}", self.peer, self.counter)
    }

    /// Position for an item placed before index `at` of the ordered list, ignoring `skip`.
    fn position_at(&self, at: usize, skip: Option<&str>) -> String {
        let order = view::order(&self.store.entries());
        let others: Vec<_> = order
            .iter()
            .filter(|s| Some(s.id.as_str()) != skip)
            .collect();
        let at = at.min(others.len());
        let before = at
            .checked_sub(1)
            .map_or("", |i| others[i].position.as_str());
        let after = others.get(at).map(|s| s.position.as_str());
        position::between(before, after, self.peer)
    }

    pub fn add_segment(&mut self, at: usize, kind: u8, width_cm: u32) -> Result<String, Error> {
        let position = self.position_at(at, None);
        let id = self.next_id();
        self.create_item(
            &format!("seg/{id}"),
            vec![
                set(format!("seg/{id}/k"), Val::Int(kind.into())),
                set(format!("seg/{id}/w"), Val::Int(width_cm.into())),
                set(format!("seg/{id}/p"), Val::Str(position)),
            ],
        )?;
        Ok(id)
    }

    /// Ids in display order, including the ones that currently overflow the street.
    pub fn segment_ids(&self) -> Vec<String> {
        view::order(&self.store.entries())
            .into_iter()
            .map(|s| s.id)
            .collect()
    }

    fn has_segment(&self, id: &str) -> bool {
        self.segment_ids().iter().any(|s| s == id)
    }

    /// Editing something that no longer exists does nothing and is not an error.
    pub fn move_segment(&mut self, id: &str, to: usize) -> Result<(), Error> {
        if !self.has_segment(id) {
            return Ok(());
        }
        let position = self.position_at(to, Some(id));
        let mut changes = vec![set(format!("seg/{id}/p"), Val::Str(position))];
        self.touch("seg", id, &mut changes);
        self.write(changes)
    }

    pub fn set_width(&mut self, id: &str, width_cm: u32) -> Result<(), Error> {
        if !self.has_segment(id) {
            return Ok(());
        }
        let mut changes = vec![set(format!("seg/{id}/w"), Val::Int(width_cm.into()))];
        self.touch("seg", id, &mut changes);
        self.write(changes)
    }

    pub fn delete_segment(&mut self, id: &str) -> Result<(), Error> {
        self.delete_keys("seg", id, &["k", "w", "p"])
    }

    fn delete_keys(&mut self, prefix: &str, id: &str, fields: &[&str]) -> Result<(), Error> {
        self.write(
            fields
                .iter()
                .map(|field| (format!("{prefix}/{id}/{field}"), None))
                .collect(),
        )
    }

    pub fn set_total(&mut self, total_cm: u32) -> Result<(), Error> {
        self.write(vec![set("total", Val::Int(total_cm.into()))])
    }

    /// One register per participant, so voting again replaces the earlier vote.
    pub fn vote(&mut self, participant: &str, ranking: &str) -> Result<(), Error> {
        self.write(vec![set(
            format!("vote/{participant}"),
            Val::Str(ranking.into()),
        )])
    }

    pub fn add_pin(&mut self, at_cm: u32, text: &str) -> Result<String, Error> {
        let id = self.next_id();
        self.create_item(
            &format!("pin/{id}"),
            vec![
                set(format!("pin/{id}/at"), Val::Int(at_cm.into())),
                set(format!("pin/{id}/text"), Val::Str(text.into())),
            ],
        )?;
        Ok(id)
    }

    pub fn delete_pin(&mut self, id: &str) -> Result<(), Error> {
        self.delete_keys("pin", id, &["at", "text"])
    }

    pub fn add_note(&mut self, text: &str) -> Result<String, Error> {
        let id = self.next_id();
        self.create_item(
            &format!("note/{id}"),
            vec![
                set(
                    format!("note/{id}/by"),
                    Val::Str(format!("{:x}", self.peer)),
                ),
                set(format!("note/{id}/text"), Val::Str(text.into())),
            ],
        )?;
        Ok(id)
    }

    pub fn edit_note(&mut self, id: &str, text: &str) -> Result<(), Error> {
        if !self.store.entries().contains_key(&format!("note/{id}/by")) {
            return Ok(());
        }
        let mut changes = vec![set(format!("note/{id}/text"), Val::Str(text.into()))];
        self.touch("note", id, &mut changes);
        self.write(changes)
    }

    pub fn delete_note(&mut self, id: &str) -> Result<(), Error> {
        self.delete_keys("note", id, &["by", "text"])
    }

    /// Offline export file.
    pub fn export_file(&mut self) -> Result<Vec<u8>, Error> {
        let room = self.room();
        file::wrap(S::LIBRARY, room, &self.store.snapshot())
    }

    /// Merges a live update from a peer, refusing one that belongs to another room.
    pub fn sync_import(&mut self, payload: &[u8]) -> Result<(), Error> {
        let theirs = S::load(payload, self.peer)?;
        if theirs
            .get("meta/room")
            .is_some_and(|v| self.store.get("meta/room") != Some(v))
        {
            return Err(Error::WrongRoom);
        }
        self.store.import(payload)
    }

    /// Merges an offline file. Nothing changes unless the whole file is accepted.
    pub fn import_file(&mut self, bytes: &[u8]) -> Result<(), Error> {
        let room = self.room();
        let payload = file::unwrap(bytes, S::LIBRARY, room)?;
        // The header is not trusted: check the room recorded inside the document too.
        let incoming = S::load(payload, self.peer)?;
        if room_of(&incoming.entries()) != room {
            return Err(Error::WrongRoom);
        }
        self.store.import(payload)
    }
}

fn set(key: impl Into<String>, value: Val) -> (String, Option<Val>) {
    (key.into(), Some(value))
}

fn room_of(entries: &Entries) -> u64 {
    match entries.get("meta/room") {
        Some(Val::Str(s)) => u64::from_str_radix(s, 16).unwrap_or(0),
        _ => 0,
    }
}
