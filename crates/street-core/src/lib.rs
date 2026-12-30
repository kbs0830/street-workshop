//! Shared street document model, independent of the CRDT library behind it.
//!
//! The document is one flat key/value map, so both candidates run the exact same model.
//! Normalisation is a pure function of the merged map and is never written back.

pub mod file;
pub mod position;
#[cfg(feature = "testkit")]
pub mod testkit;
pub mod view;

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
}

/// What a CRDT library has to provide.
pub trait Store: Sized {
    /// Identifier stored in offline files.
    const LIBRARY: u8;
    fn new(peer: u64) -> Self;
    fn load(snapshot: &[u8], peer: u64) -> Result<Self, Error>;
    fn put(&mut self, key: &str, value: Val);
    fn delete(&mut self, key: &str);
    fn entries(&self) -> Entries;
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
}

impl<S: Store> Street<S> {
    /// Creates a room. Every other participant must start from its snapshot.
    pub fn create(room: u64, total_cm: u32, peer: u64) -> Self {
        let mut street = Self::wrap(S::new(peer), peer);
        street
            .store
            .put("meta/room", Val::Str(format!("{room:016x}")));
        street.store.put("total", Val::Int(total_cm.into()));
        street.store.commit();
        street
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

    pub fn add_segment(&mut self, at: usize, kind: u8, width_cm: u32) -> String {
        let position = self.position_at(at, None);
        let id = self.next_id();
        self.store
            .put(&format!("seg/{id}/k"), Val::Int(kind.into()));
        self.store
            .put(&format!("seg/{id}/w"), Val::Int(width_cm.into()));
        self.store.put(&format!("seg/{id}/p"), Val::Str(position));
        self.store.commit();
        id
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

    pub fn move_segment(&mut self, id: &str, to: usize) {
        if self.has_segment(id) {
            let position = self.position_at(to, Some(id));
            self.store.put(&format!("seg/{id}/p"), Val::Str(position));
            self.store.commit();
        }
    }

    pub fn set_width(&mut self, id: &str, width_cm: u32) {
        if self.has_segment(id) {
            self.store
                .put(&format!("seg/{id}/w"), Val::Int(width_cm.into()));
            self.store.commit();
        }
    }

    pub fn delete_segment(&mut self, id: &str) {
        self.delete_keys("seg", id, &["k", "w", "p"]);
    }

    fn delete_keys(&mut self, prefix: &str, id: &str, fields: &[&str]) {
        for field in fields {
            self.store.delete(&format!("{prefix}/{id}/{field}"));
        }
        self.store.commit();
    }

    pub fn set_total(&mut self, total_cm: u32) {
        self.store.put("total", Val::Int(total_cm.into()));
        self.store.commit();
    }

    /// One register per participant, so voting again replaces the earlier vote.
    pub fn vote(&mut self, participant: &str, ranking: &str) {
        self.store
            .put(&format!("vote/{participant}"), Val::Str(ranking.into()));
        self.store.commit();
    }

    pub fn add_pin(&mut self, at_cm: u32, text: &str) -> String {
        let id = self.next_id();
        self.store
            .put(&format!("pin/{id}/at"), Val::Int(at_cm.into()));
        self.store
            .put(&format!("pin/{id}/text"), Val::Str(text.into()));
        self.store.commit();
        id
    }

    pub fn delete_pin(&mut self, id: &str) {
        self.delete_keys("pin", id, &["at", "text"]);
    }

    pub fn add_note(&mut self, text: &str) -> String {
        let id = self.next_id();
        self.store.put(
            &format!("note/{id}/by"),
            Val::Str(format!("{:x}", self.peer)),
        );
        self.store
            .put(&format!("note/{id}/text"), Val::Str(text.into()));
        self.store.commit();
        id
    }

    pub fn edit_note(&mut self, id: &str, text: &str) {
        if self.store.entries().contains_key(&format!("note/{id}/by")) {
            self.store
                .put(&format!("note/{id}/text"), Val::Str(text.into()));
            self.store.commit();
        }
    }

    pub fn delete_note(&mut self, id: &str) {
        self.delete_keys("note", id, &["by", "text"]);
    }

    /// Offline export file.
    pub fn export_file(&mut self) -> Result<Vec<u8>, Error> {
        let room = self.room();
        file::wrap(S::LIBRARY, room, &self.store.snapshot())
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

fn room_of(entries: &Entries) -> u64 {
    match entries.get("meta/room") {
        Some(Val::Str(s)) => u64::from_str_radix(s, 16).unwrap_or(0),
        _ => 0,
    }
}
