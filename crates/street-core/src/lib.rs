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

/// The plan id of the street as it is today. Candidate plans have ids of their own.
pub const BASE: &str = "";
/// Deleting these hides a segment. Its plan field stays, which nobody sees.
const SEGMENT_FIELDS: [&str; 3] = ["k", "w", "p"];

/// Keys to write; `None` deletes.
type Changes = Vec<(String, Option<Val>)>;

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

    /// What the keys of `changes` hold now.
    fn before(&self, changes: &Changes) -> Vec<(String, Option<Val>, Option<Stamp>)> {
        let entries = self.store.entries();
        changes
            .iter()
            .map(|(k, _)| (k.clone(), entries.get(k).cloned(), self.store.stamp(k)))
            .collect()
    }

    /// One user action: all of its keys change, or none do.
    fn write(&mut self, changes: Changes) -> Result<(), Error> {
        let before = self.before(&changes);
        self.store.write(changes)?;
        self.store.commit();
        self.history.record(&self.store, before, Vec::new());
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
        self.history
            .record(&self.store, Vec::new(), vec![format!("{item}/r")]);
        Ok(())
    }

    /// Marks an edit of somebody else's item, which keeps it visible if they retract it.
    fn touch(&self, prefix: &str, id: &str, changes: &mut Vec<(String, Option<Val>)>) {
        if !id.starts_with(&format!("{:x}-", self.peer)) {
            changes.push(set(format!("{prefix}/{id}/t/{:x}", self.peer), Val::Int(1)));
        }
    }

    /// Editing what a plan contains counts as editing the plan.
    fn touch_plan(&self, plan: &str, changes: &mut Vec<(String, Option<Val>)>) {
        if plan != BASE {
            self.touch("plan", plan, changes);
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

    /// Position for an item placed before index `at` of a plan's ordered list, ignoring `skip`.
    fn position_at(&self, plan: &str, at: usize, skip: Option<&str>) -> String {
        let order = view::order(&self.store.entries(), plan);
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
        self.add_segment_in(BASE, at, kind, width_cm)
    }

    /// Adds to a plan, or to the existing street with `BASE`.
    pub fn add_segment_in(
        &mut self,
        plan: &str,
        at: usize,
        kind: u8,
        width_cm: u32,
    ) -> Result<String, Error> {
        let position = self.position_at(plan, at, None);
        let id = self.next_id();
        let mut changes = segment_keys(&id, plan, kind, width_cm, position);
        self.touch_plan(plan, &mut changes);
        self.create_item(&format!("seg/{id}"), changes)?;
        Ok(id)
    }

    /// Ids in display order, including the ones that currently overflow the street.
    pub fn segment_ids(&self) -> Vec<String> {
        self.segment_ids_in(BASE)
    }

    pub fn segment_ids_in(&self, plan: &str) -> Vec<String> {
        view::order(&self.store.entries(), plan)
            .into_iter()
            .map(|s| s.id)
            .collect()
    }

    /// The plan a visible segment belongs to.
    fn plan_of(&self, id: &str) -> Option<String> {
        view::segments(&self.store.entries())
            .into_iter()
            .find(|s| s.id == id)
            .map(|s| s.plan)
    }

    /// Editing something that no longer exists does nothing and is not an error.
    pub fn move_segment(&mut self, id: &str, to: usize) -> Result<(), Error> {
        let Some(plan) = self.plan_of(id) else {
            return Ok(());
        };
        let position = self.position_at(&plan, to, Some(id));
        let mut changes = vec![set(format!("seg/{id}/p"), Val::Str(position))];
        self.touch("seg", id, &mut changes);
        self.touch_plan(&plan, &mut changes);
        self.write(changes)
    }

    pub fn set_width(&mut self, id: &str, width_cm: u32) -> Result<(), Error> {
        let Some(plan) = self.plan_of(id) else {
            return Ok(());
        };
        let mut changes = vec![set(format!("seg/{id}/w"), Val::Int(width_cm.into()))];
        self.touch("seg", id, &mut changes);
        self.touch_plan(&plan, &mut changes);
        self.write(changes)
    }

    pub fn delete_segment(&mut self, id: &str) -> Result<(), Error> {
        let plan = self.plan_of(id).unwrap_or_default();
        let mut changes = removal("seg", id, &SEGMENT_FIELDS);
        self.touch_plan(&plan, &mut changes);
        self.write(changes)
    }

    /// Keys and undo markers of new segments, in order.
    fn new_segments(&mut self, plan: &str, blocks: &[(u8, u32)]) -> (Changes, Vec<String>) {
        let (mut changes, mut markers) = (Vec::new(), Vec::new());
        let mut position = String::new();
        for &(kind, width) in blocks {
            position = position::between(&position, None, self.peer);
            let id = self.next_id();
            changes.extend(segment_keys(&id, plan, kind, width, position.clone()));
            markers.push(format!("seg/{id}/r"));
        }
        (changes, markers)
    }

    /// Adds a candidate plan with its own cross-section. Undoing it retracts the plan.
    pub fn add_plan(&mut self, name: &str, blocks: &[(u8, u32)]) -> Result<String, Error> {
        let last = view::plan_list(&self.store.entries()).last().map(|p| p.0);
        let order = last.map_or(0, |o| o.saturating_add(1));
        let id = self.next_id();
        let (mut changes, _) = self.new_segments(&id, blocks);
        changes.push(set(format!("plan/{id}/o"), Val::Int(order.into())));
        changes.push(set(format!("plan/{id}/n"), Val::Str(name.into())));
        self.create_item(&format!("plan/{id}"), changes)?;
        Ok(id)
    }

    fn has_plan(&self, id: &str) -> bool {
        view::plan_list(&self.store.entries())
            .iter()
            .any(|p| p.1 == id)
    }

    pub fn rename_plan(&mut self, id: &str, name: &str) -> Result<(), Error> {
        if !self.has_plan(id) {
            return Ok(());
        }
        let mut changes = vec![set(format!("plan/{id}/n"), Val::Str(name.into()))];
        self.touch_plan(id, &mut changes);
        self.write(changes)
    }

    /// Its segments and pins stay in the document, hidden, so that undo brings them back.
    pub fn delete_plan(&mut self, id: &str) -> Result<(), Error> {
        self.delete_keys("plan", id, &["o", "n"])
    }

    /// Replaces a whole cross-section in one action.
    pub fn replace_section(&mut self, plan: &str, blocks: &[(u8, u32)]) -> Result<(), Error> {
        if plan != BASE && !self.has_plan(plan) {
            return Ok(());
        }
        let mut edits: Changes = Vec::new();
        for id in self.segment_ids_in(plan) {
            edits.extend(removal("seg", &id, &SEGMENT_FIELDS));
        }
        self.touch_plan(plan, &mut edits);
        let before = self.before(&edits);
        let (added, markers) = self.new_segments(plan, blocks);
        edits.extend(added);
        self.store.write(edits)?;
        self.store.commit();
        self.history.record(&self.store, before, markers);
        Ok(())
    }

    /// The name of the street, shown on the proposal.
    pub fn set_title(&mut self, title: &str) -> Result<(), Error> {
        self.write(vec![set("title", Val::Str(title.into()))])
    }

    fn delete_keys(&mut self, prefix: &str, id: &str, fields: &[&str]) -> Result<(), Error> {
        self.write(removal(prefix, id, fields))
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
        self.add_pin_in(BASE, Some(at_cm), text)
    }

    /// `at_cm` is a place on the cross-section; `None` means the junction.
    pub fn add_pin_in(
        &mut self,
        plan: &str,
        at_cm: Option<u32>,
        text: &str,
    ) -> Result<String, Error> {
        let id = self.next_id();
        let mut changes = vec![
            set(format!("pin/{id}/at"), Val::Int(at_cm.unwrap_or(0).into())),
            set(format!("pin/{id}/text"), Val::Str(text.into())),
        ];
        if at_cm.is_none() {
            changes.push(set(format!("pin/{id}/x"), Val::Int(1)));
        }
        if plan != BASE {
            changes.push(set(format!("pin/{id}/s"), Val::Str(plan.into())));
        }
        self.touch_plan(plan, &mut changes);
        self.create_item(&format!("pin/{id}"), changes)?;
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

fn removal(prefix: &str, id: &str, fields: &[&str]) -> Changes {
    fields
        .iter()
        .map(|field| (format!("{prefix}/{id}/{field}"), None))
        .collect()
}

fn segment_keys(id: &str, plan: &str, kind: u8, width_cm: u32, position: String) -> Changes {
    let mut changes = vec![
        set(format!("seg/{id}/k"), Val::Int(kind.into())),
        set(format!("seg/{id}/w"), Val::Int(width_cm.into())),
        set(format!("seg/{id}/p"), Val::Str(position)),
    ];
    if plan != BASE {
        changes.push(set(format!("seg/{id}/s"), Val::Str(plan.into())));
    }
    changes
}

fn room_of(entries: &Entries) -> u64 {
    match entries.get("meta/room") {
        Some(Val::Str(s)) => u64::from_str_radix(s, 16).unwrap_or(0),
        _ => 0,
    }
}
