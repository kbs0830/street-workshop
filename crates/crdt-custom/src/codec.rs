//! Wire format of the custom core. Every byte here is untrusted on the way in.
//!
//! `"SWC2"`, entry count (u32), entries, CRC-32 of everything before it. An entry is
//! key length (u16), key, counter (u64), peer (u64), tag (u8), value. Keys strictly increase.

use crate::{Entry, MAX_DOC, MAX_ENTRIES, MAX_KEY, MAX_TEXT_BYTES, Slot};

/// `SWC1` counters had no delete and revision bits.
const MAGIC: &[u8; 4] = b"SWC2";
const VERSION_MAGIC: &[u8; 4] = b"SWV1";
/// Magic, count and checksum.
pub const FRAME: usize = 12;
/// Smallest possible entry: empty key and a tombstone.
const MIN_ENTRY: usize = 2 + 8 + 8 + 1;

/// Why an input was refused. Callers of `Store` only see `Error::Corrupt`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Reject {
    Size,
    Magic,
    Checksum,
    Count,
    Truncated,
    Key,
    Order,
    Counter,
    Tag,
    Value,
    Trailing,
}

pub fn entry_len(key: &str, slot: &Slot) -> usize {
    MIN_ENTRY
        + key.len()
        + match slot {
            Slot::Int(_) => 8,
            Slot::Str(s) => 4 + s.len(),
            Slot::Deleted => 0,
        }
}

/// `entries` must come in key order and respect the limits, as the document does.
pub fn encode<'a>(entries: impl Iterator<Item = (&'a str, &'a Entry)>) -> Vec<u8> {
    let mut out = MAGIC.to_vec();
    out.extend_from_slice(&[0; 4]);
    let mut count = 0u32;
    for (key, entry) in entries {
        count += 1;
        out.extend_from_slice(&(key.len() as u16).to_le_bytes());
        out.extend_from_slice(key.as_bytes());
        out.extend_from_slice(&entry.counter.to_le_bytes());
        out.extend_from_slice(&entry.peer.to_le_bytes());
        match &entry.slot {
            Slot::Int(i) => {
                out.push(0);
                out.extend_from_slice(&i.to_le_bytes());
            }
            Slot::Str(s) => {
                out.push(1);
                out.extend_from_slice(&(s.len() as u32).to_le_bytes());
                out.extend_from_slice(s.as_bytes());
            }
            Slot::Deleted => out.push(2),
        }
    }
    out[4..8].copy_from_slice(&count.to_le_bytes());
    let crc = crc32fast::hash(&out);
    out.extend_from_slice(&crc.to_le_bytes());
    out
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Reject> {
        let (head, tail) = self.0.split_at_checked(n).ok_or(Reject::Truncated)?;
        self.0 = tail;
        Ok(head)
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], Reject> {
        let (head, tail) = self.0.split_first_chunk::<N>().ok_or(Reject::Truncated)?;
        self.0 = tail;
        Ok(*head)
    }

    fn u8(&mut self) -> Result<u8, Reject> {
        self.array().map(u8::from_le_bytes)
    }

    fn u16(&mut self) -> Result<u16, Reject> {
        self.array().map(u16::from_le_bytes)
    }

    fn u32(&mut self) -> Result<u32, Reject> {
        self.array().map(u32::from_le_bytes)
    }

    fn u64(&mut self) -> Result<u64, Reject> {
        self.array().map(u64::from_le_bytes)
    }

    /// A UTF-8 string of at most `max` bytes, checked before anything is allocated.
    fn text(&mut self, len: usize, max: usize, reject: Reject) -> Result<&'a str, Reject> {
        if len > max {
            return Err(reject);
        }
        std::str::from_utf8(self.take(len)?).map_err(|_| reject)
    }
}

pub fn decode(data: &[u8]) -> Result<Vec<(String, Entry)>, Reject> {
    if !(FRAME..=MAX_DOC).contains(&data.len()) {
        return Err(Reject::Size);
    }
    let (body, crc) = data.split_last_chunk::<4>().ok_or(Reject::Size)?;
    let mut r = Reader(body);
    if r.array()? != *MAGIC {
        return Err(Reject::Magic);
    }
    if crc32fast::hash(body) != u32::from_le_bytes(*crc) {
        return Err(Reject::Checksum);
    }
    let count = r.u32()? as usize;
    if count > MAX_ENTRIES || count > r.0.len() / MIN_ENTRY {
        return Err(Reject::Count);
    }
    let mut out: Vec<(String, Entry)> = Vec::with_capacity(count);
    for _ in 0..count {
        let len = r.u16()?.into();
        let key = r.text(len, MAX_KEY, Reject::Key)?;
        if out.last().is_some_and(|(last, _)| last.as_str() >= key) {
            return Err(Reject::Order);
        }
        let counter = r.u64()?;
        let peer = r.u64()?;
        let slot = match r.u8()? {
            0 => Slot::Int(i64::from_le_bytes(r.array()?)),
            1 => {
                let len = r.u32()? as usize;
                Slot::Str(r.text(len, MAX_TEXT_BYTES, Reject::Value)?.into())
            }
            2 => Slot::Deleted,
            _ => return Err(Reject::Tag),
        };
        if !Entry::counter_is_valid(counter, &slot) {
            return Err(Reject::Counter);
        }
        out.push((
            key.into(),
            Entry {
                counter,
                peer,
                slot,
            },
        ));
    }
    if !r.0.is_empty() {
        return Err(Reject::Trailing);
    }
    Ok(out)
}

pub fn encode_version(hashes: &[u64]) -> Vec<u8> {
    let mut out = VERSION_MAGIC.to_vec();
    out.extend_from_slice(&(hashes.len() as u32).to_le_bytes());
    hashes
        .iter()
        .for_each(|h| out.extend_from_slice(&h.to_le_bytes()));
    out
}

pub fn decode_version(data: &[u8]) -> Result<Vec<u64>, Reject> {
    let mut r = Reader(data);
    if r.array()? != *VERSION_MAGIC {
        return Err(Reject::Magic);
    }
    let count = r.u32()? as usize;
    if count > MAX_ENTRIES || count.checked_mul(8) != Some(r.0.len()) {
        return Err(Reject::Count);
    }
    (0..count).map(|_| r.u64()).collect()
}
