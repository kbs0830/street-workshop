//! Undo and redo of this session's own actions.
//!
//! A step lists, per key, the write it expects to find and the value to put back. A key that
//! someone else has written since no longer carries that stamp and is left alone. The write
//! that puts a value back goes through `Store::revise`, which sorts it right behind the write
//! it replaces: it beats nothing that the replaced write did not already beat.

use crate::{Error, Stamp, Store, Val};

/// Older actions are forgotten.
const DEPTH: usize = 100;

struct Change {
    key: String,
    /// The stamp of our own write; `None` for a key that was never written.
    expect: Option<Stamp>,
    value: Option<Val>,
    /// The stamp `value` had before we overwrote it.
    was: Option<Stamp>,
}

type Step = Vec<Change>;

#[derive(Default)]
pub(crate) struct History {
    undo: Vec<Step>,
    redo: Vec<Step>,
}

/// Fields put back, and fields left alone because they were changed since.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reverted {
    pub applied: u32,
    pub kept: u32,
}

impl History {
    fn push(&mut self, step: Step) {
        if step.is_empty() {
            return;
        }
        self.redo.clear();
        self.undo.push(step);
        if self.undo.len() > DEPTH {
            self.undo.remove(0);
        }
    }

    /// `before` holds the overwritten keys. Undoing a creation writes its marker, one of
    /// `created`, which nobody else writes.
    pub(crate) fn record<S: Store>(
        &mut self,
        store: &S,
        before: Vec<(String, Option<Val>, Option<Stamp>)>,
        created: Vec<String>,
    ) {
        let markers = created.into_iter().map(|key| Change {
            key,
            expect: None,
            value: Some(Val::Int(1)),
            was: None,
        });
        let step = before
            .into_iter()
            .filter_map(|(key, value, was)| {
                let expect = store.stamp(&key);
                (expect != was).then_some(Change {
                    key,
                    expect,
                    value,
                    was,
                })
            })
            .chain(markers)
            .collect();
        self.push(step);
    }

    pub(crate) fn can(&self, redo: bool) -> bool {
        let list = if redo { &self.redo } else { &self.undo };
        !list.is_empty()
    }

    pub(crate) fn step<S: Store>(
        &mut self,
        store: &mut S,
        redo: bool,
    ) -> Result<Option<Reverted>, Error> {
        let from = if redo { &mut self.redo } else { &mut self.undo };
        let Some(step) = from.pop() else {
            return Ok(None);
        };
        let (apply, kept): (Vec<_>, Vec<_>) = step
            .iter()
            // A marker was never written, so there is no stamp to compare.
            .partition(|c| store.stamp(&c.key) == c.expect);
        let kept = kept.len() as u32;
        let previous: Vec<_> = apply.iter().map(|c| store.get(&c.key)).collect();
        let revisions = apply
            .iter()
            .map(|c| (c.key.clone(), c.value.clone(), c.expect))
            .collect();
        if !apply.is_empty()
            && let Err(e) = store.revise(revisions)
        {
            from.push(step);
            return Err(e);
        }
        store.commit();
        let mut inverse = Step::new();
        let mut renamed = Vec::new();
        for (change, value) in apply.into_iter().zip(previous) {
            let now = store.stamp(&change.key);
            renamed.push((change.key.clone(), change.was, now));
            inverse.push(Change {
                key: change.key.clone(),
                expect: now,
                value,
                was: change.expect,
            });
        }
        // The value an older step wrote is back under a new stamp.
        for (key, was, now) in renamed {
            if was.is_none() {
                continue;
            }
            for older in self.undo.iter_mut().chain(&mut self.redo).flatten() {
                if older.key == key && older.expect == was {
                    older.expect = now;
                }
            }
        }
        let applied = inverse.len() as u32;
        if applied > 0 {
            if redo { &mut self.undo } else { &mut self.redo }.push(inverse);
        }
        Ok(Some(Reverted { applied, kept }))
    }
}
