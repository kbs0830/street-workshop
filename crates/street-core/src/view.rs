//! What the screen shows: a pure, total function of the merged document.

use crate::{BASE, Entries, Val, position};
use std::collections::BTreeMap;

pub const MIN_TOTAL_CM: u32 = 300;
pub const MAX_TOTAL_CM: u32 = 10_000;
pub const MAX_SEGMENT_CM: u32 = 2_000;
/// Minimum width per segment kind: sidewalk, car, bike, bus lane, refuge, buffer, bus bay.
pub const MIN_CM: [u32; 7] = [150, 280, 150, 300, 100, 30, 300];
const MAX_SEGMENTS: usize = 200;
const MAX_PLANS: usize = 50;
const MAX_ITEMS: usize = 2_000;
const MAX_TEXT: usize = 500;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Segment {
    pub id: String,
    /// The plan it belongs to, or `BASE`.
    pub plan: String,
    pub kind: u8,
    pub width: u32,
    pub position: String,
}

/// A candidate for the redesign, as wide as the street itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub id: String,
    pub name: String,
    pub segments: Vec<Segment>,
    pub overflow: Vec<Segment>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pin {
    /// The plan it was put on, or `BASE`.
    pub plan: String,
    /// `None` means the junction, not a place on the cross-section.
    pub at: Option<u32>,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct View {
    pub title: String,
    pub total: u32,
    /// The street as it is today.
    pub segments: Vec<Segment>,
    /// Segments that cannot fit even at minimum width. Kept, not deleted.
    pub overflow: Vec<Segment>,
    pub votes: BTreeMap<String, Vec<String>>,
    pub pins: BTreeMap<String, Pin>,
    pub notes: BTreeMap<String, String>,
    /// Candidate plans, oldest first. More than the page allows if people add some offline.
    pub plans: Vec<Plan>,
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

/// Order and id of every plan that is shown, oldest first.
pub fn plan_list(entries: &Entries) -> Vec<(u32, String)> {
    let mut list: Vec<_> = ids(entries, "plan", "o")
        .filter(|id| !id.is_empty() && !retracted(entries, "plan", id))
        .filter_map(|id| Some((int(entries.get(&format!("plan/{id}/o")))?, id.to_string())))
        .collect();
    list.sort();
    list.truncate(MAX_PLANS);
    list
}

/// Segments of one plan in display order with their stored (not yet normalised) widths.
pub fn order(entries: &Entries, plan: &str) -> Vec<Segment> {
    let mut list = segments(entries);
    list.retain(|s| s.plan == plan);
    list
}

/// Segments of every plan that is shown, in display order.
pub fn segments(entries: &Entries) -> Vec<Segment> {
    let plans = plan_list(entries);
    let mut list: Vec<Segment> = ids(entries, "seg", "k")
        .filter(|id| !retracted(entries, "seg", id))
        .filter_map(|id| {
            let field = |f: &str| entries.get(&format!("seg/{id}/{f}"));
            let kind = u8::try_from(int(field("k"))?).ok()?;
            let position = text(field("p")).filter(|p| position::is_valid(p))?;
            let plan = text(field("s")).unwrap_or(BASE);
            let shown = plan == BASE || plans.iter().any(|p| p.1 == plan);
            (shown && usize::from(kind) < MIN_CM.len()).then(|| Segment {
                id: id.into(),
                plan: plan.into(),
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
        let mut by_plan: BTreeMap<String, Vec<Segment>> = BTreeMap::new();
        for s in segments(entries) {
            by_plan.entry(s.plan.clone()).or_default().push(s);
        }
        let mut section = |plan: &str| fit(total, by_plan.remove(plan).unwrap_or_default());
        let (segments, overflow) = section(BASE);
        let plans: Vec<Plan> = plan_list(entries)
            .into_iter()
            .map(|(_, id)| {
                let (segments, overflow) = section(&id);
                let name = short(text(entries.get(&format!("plan/{id}/n"))).unwrap_or(""));
                Plan {
                    id,
                    name,
                    segments,
                    overflow,
                }
            })
            .collect();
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
                let field = |f: &str| entries.get(&format!("pin/{id}/{f}"));
                let at = int(field("at"))?.min(total);
                let plan = text(field("s")).unwrap_or(BASE);
                let shown = plan == BASE || plans.iter().any(|p| p.id == plan);
                shown.then(|| {
                    let pin = Pin {
                        plan: plan.into(),
                        at: field("x").is_none().then_some(at),
                        text: short(text(field("text")).unwrap_or("")),
                    };
                    (id.into(), pin)
                })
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
            title: short(text(entries.get("title")).unwrap_or("")),
            total,
            segments,
            overflow,
            votes,
            pins,
            notes,
            plans,
        }
    }

    pub fn is_legal(&self) -> bool {
        (MIN_TOTAL_CM..=MAX_TOTAL_CM).contains(&self.total)
            && self
                .plans
                .iter()
                .map(|p| &p.segments)
                .chain([&self.segments])
                .all(|list| {
                    let sum: u64 = list.iter().map(|s| u64::from(s.width)).sum();
                    sum <= self.total.into()
                        && list
                            .iter()
                            .all(|s| (min_of(s)..=MAX_SEGMENT_CM).contains(&s.width))
                })
    }
}
