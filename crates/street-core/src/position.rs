//! Fractional index over base-62 strings, compared byte-wise.

const DIGITS: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const MAX_LEN: usize = 512;

fn value(c: u8) -> u8 {
    DIGITS.iter().position(|&d| d == c).unwrap_or(0) as u8
}

/// Positions from a merged document are untrusted; a trailing zero would stall `between`.
pub fn is_valid(p: &str) -> bool {
    !p.is_empty()
        && p.len() <= MAX_LEN
        && p.bytes().all(|c| c.is_ascii_alphanumeric())
        && !p.ends_with('0')
}

/// Returns a position after `before` (empty means start) and before `after`.
/// The peer suffix keeps concurrent inserts at one spot from tying.
pub fn between(before: &str, after: Option<&str>, peer: u64) -> String {
    let a = before.as_bytes();
    let mut b = after.filter(|b| *b > before).map(str::as_bytes);
    let mut out = String::new();
    let mut i = 0;
    loop {
        let x = a.get(i).map_or(0, |&c| value(c));
        let y = b.map_or(62, |b| b.get(i).map_or(0, |&c| value(c)));
        if y > x + 1 {
            out.push(char::from(DIGITS[usize::from((x + y) / 2)]));
            break;
        }
        out.push(char::from(DIGITS[usize::from(x)]));
        if y > x {
            b = None;
        }
        i += 1;
    }
    let mixed = peer.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    for shift in [40, 52] {
        out.push(char::from(DIGITS[1 + ((mixed >> shift) % 61) as usize]));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_strictly_between_under_repeated_inserts() {
        let (mut low, high) = (String::new(), between("", None, 1));
        for peer in 0..300 {
            let next = between(&low, Some(&high), peer);
            assert!(low.as_str() < next.as_str() && next < high && is_valid(&next));
            low = next;
        }
        let mut high = high;
        for peer in 0..300 {
            let next = between("", Some(&high), peer);
            assert!(next < high && is_valid(&next));
            high = next;
        }
    }
}
