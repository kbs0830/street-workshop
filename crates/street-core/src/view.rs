//! What the screen shows: a pure, total function of the merged document.

use crate::{Entries, Val, position};
use std::collections::BTreeMap;

pub const MIN_TOTAL_CM: u32 = 300;
pub const MAX_TOTAL_CM: u32 = 10_000;
pub const MAX_SEGMENT_CM: u32 = 2_000;
/// Minimum width per segment kind: sidewalk, car, bike, bus, refuge, buffer.
pub const MIN_CM: [u32; 6] = [150, 280, 150, 300, 100, 30];
const MAX_SEGMENTS: usize = 200;
const MAX_ITEMS: usize = 2_000;
const MAX_TEXT: usize = 500;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Segment {
    pub id: String,
    pub kind: u8,
    pub width: u32,
    pub position: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct View {
    pub total: u32,
    pub segments: Vec<Segment>,
    /// Segments that cannot fit even at minimum width. Kept, not deleted.
    pub overflow: Vec<Segment>,
    pub votes: BTreeMap<String, Vec<String>>,
    pub pins: BTreeMap<String, (u32, String)>,
    pub notes: BTreeMap<String, String>,
}

fn int(v: Option<&Val>) -> Option<u32> {
    match v {
        Some(Val::Int(i)) => Some((*i).clamp(0, i64::from(u32::MAX)) as u32),
        _ => None,
    }
}

fn text(v: Option<&Val>) -> Option<&str> {
    match v {
        Some(Val::Str(s)) => Some(s),
        _ => None,
    }
}

fn short(s: &str) -> String {
    s.chars().take(MAX_TEXT).collect()
}

/// Ids that have the given marker field, e.g. `seg/<id>/k`.
fn ids<'a>(entries: &'a Entries, prefix: &'a str, field: &'a str) -> impl Iterator<Item = &'a str> {
    entries.keys().filter_map(move |k| {
        k.strip_prefix(prefix)?
            .strip_prefix('/')?
            .strip_suffix(field)?
            .strip_suffix('/')
    })
}

/// An undone creation stays visible if somebody else has edited the item.
fn retracted(entries: &Entries, prefix: &str, id: &str) -> bool {
    let edits = format!("{prefix}/{id}/t/");
    entries.contains_key(&format!("{prefix}/{id}/r"))
        && !entries
            .range(edits.clone()..)
            .next()
            .is_some_and(|(k, _)| k.starts_with(&edits))
}

/// Segments in display order with their stored (not yet normalised) widths.
pub fn order(entries: &Entries) -> Vec<Segment> {
    let mut list: Vec<Segment> = ids(entries, "seg", "k")
        .filter(|id| !retracted(entries, "seg", id))
        .filter_map(|id| {
            let field = |f: &str| entries.get(&format!("seg/{id}/{f}"));
            let kind = u8::try_from(int(field("k"))?).ok()?;
            let position = text(field("p")).filter(|p| position::is_valid(p))?;
            (usize::from(kind) < MIN_CM.len()).then(|| Segment {
                id: id.into(),
                kind,
                width: int(field("w")).unwrap_or(0),
                position: position.into(),
            })
        })
        .collect();
    list.sort_by(|a, b| (&a.position, &a.id).cmp(&(&b.position, &b.id)));
    list
}

fn min_of(s: &Segment) -> u32 {
    MIN_CM[usize::from(s.kind)]
}

/// Clamps each width, moves what cannot fit to overflow, then shrinks in proportion to slack.
fn fit(total: u32, mut segments: Vec<Segment>) -> (Vec<Segment>, Vec<Segment>) {
    for s in &mut segments {
        s.width = s.width.clamp(min_of(s), MAX_SEGMENT_CM);
    }
    let mut kept = 0;
    let mut needed = 0;
    while kept < segments.len().min(MAX_SEGMENTS) && needed + min_of(&segments[kept]) <= total {
        needed += min_of(&segments[kept]);
        kept += 1;
    }
    let overflow = segments.split_off(kept);
    let sum: u64 = segments.iter().map(|s| u64::from(s.width)).sum();
    let mut excess = sum.saturating_sub(total.into());
    if excess > 0 {
        let slack: u64 = segments
            .iter()
            .map(|s| u64::from(s.width - min_of(s)))
            .sum();
        let wanted = excess;
        for s in &mut segments {
            let cut = wanted * u64::from(s.width - min_of(s)) / slack;
            s.width -= cut as u32;
            excess -= cut;
        }
        for s in &mut segments {
            if excess > 0 && s.width > min_of(s) {
                s.width -= 1;
                excess -= 1;
            }
        }
    }
    (segments, overflow)
}

impl View {
    pub fn from_entries(entries: &Entries) -> Self {
        let total = int(entries.get("total"))
            .unwrap_or(MIN_TOTAL_CM)
            .clamp(MIN_TOTAL_CM, MAX_TOTAL_CM);
        let (segments, overflow) = fit(total, order(entries));
        let votes = entries
            .range("vote/".to_string()..)
            .take_while(|(k, _)| k.starts_with("vote/"))
            .take(MAX_ITEMS)
            .filter_map(|(k, v)| {
                let mut ranking: Vec<String> = Vec::new();
                for plan in short(text(Some(v))?).split(',') {
                    if !plan.is_empty() && !ranking.iter().any(|p| p == plan) {
                        ranking.push(plan.into());
                    }
                }
                Some((k[5..].into(), ranking))
            })
            .collect();
        let pins = ids(entries, "pin", "at")
            .filter(|id| !retracted(entries, "pin", id))
            .take(MAX_ITEMS)
            .filter_map(|id| {
                let at = int(entries.get(&format!("pin/{id}/at")))?.min(total);
                let body = text(entries.get(&format!("pin/{id}/text"))).unwrap_or("");
                Some((id.into(), (at, short(body))))
            })
            .collect();
        let notes = ids(entries, "note", "by")
            .filter(|id| !retracted(entries, "note", id))
            .take(MAX_ITEMS)
            .map(|id| {
                let body = text(entries.get(&format!("note/{id}/text"))).unwrap_or("");
                (id.into(), short(body))
            })
            .collect();
        Self {
            total,
            segments,
            overflow,
            votes,
            pins,
            notes,
        }
    }

    pub fn is_legal(&self) -> bool {
        (MIN_TOTAL_CM..=MAX_TOTAL_CM).contains(&self.total)
            && self
                .segments
                .iter()
                .all(|s| (min_of(s)..=MAX_SEGMENT_CM).contains(&s.width))
            && self
                .segments
                .iter()
                .map(|s| u64::from(s.width))
                .sum::<u64>()
                <= self.total.into()
    }
}
