//! Offline export file: a checked header in front of a CRDT snapshot.
//! Layout: "SWS1", library (1), room (8), length (4), CRC-32 (4), payload.

use crate::Error;

pub const MAX_FILE: usize = 2 * 1024 * 1024;
pub const HEADER: usize = 21;
const MAGIC: &[u8; 4] = b"SWS1";

pub fn wrap(library: u8, room: u64, payload: &[u8]) -> Result<Vec<u8>, Error> {
    if payload.len() > MAX_FILE - HEADER {
        return Err(Error::TooLarge);
    }
    let mut out = Vec::with_capacity(HEADER + payload.len());
    out.extend_from_slice(MAGIC);
    out.push(library);
    out.extend_from_slice(&room.to_le_bytes());
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(&crc32fast::hash(payload).to_le_bytes());
    out.extend_from_slice(payload);
    Ok(out)
}

/// Callers must check the size before reading a file into memory; this checks it again.
pub fn unwrap(bytes: &[u8], library: u8, room: u64) -> Result<&[u8], Error> {
    if bytes.len() > MAX_FILE {
        return Err(Error::TooLarge);
    }
    let (header, payload) = bytes.split_at_checked(HEADER).ok_or(Error::Truncated)?;
    if &header[..4] != MAGIC {
        return Err(Error::BadHeader);
    }
    if header[4] != library {
        return Err(Error::WrongLibrary);
    }
    if header[5..13] != room.to_le_bytes() {
        return Err(Error::WrongRoom);
    }
    if header[13..17] != (payload.len() as u32).to_le_bytes() {
        return Err(Error::Truncated);
    }
    if header[17..21] != crc32fast::hash(payload).to_le_bytes() {
        return Err(Error::BadChecksum);
    }
    Ok(payload)
}
