//! Production recall packing. The host resolves entry references and calls
//! material guards only when a slot is open. Never keep a borrow or a draft
//! across that call. The offline historical packer has its own byte policy.
use crate::{Input, decisions, language, policy, recall};

const BYTE_LIMIT: f64 = 768.;
const LINE_BYTES: u32 = 5120;

/// A previously offered edition is ineligible. A guard cannot consume a
/// method slot even when every method is over budget. The first word marks
/// the boundary between methods and guards in the returned permutation.
pub fn order(words: &[u32]) -> Option<Vec<u32>> {
    let mut indices = Vec::with_capacity(words.len() + 1);
    indices.push(0);
    for tier in [1, 0, 2] {
        for (i, &flags) in words.iter().enumerate() {
            if flags > 15 {
                return None;
            }
            if flags & 1 != 0 {
                continue;
            }
            let guard = decisions::method_guard((flags >> 1) & 1, (flags >> 2) & 1);
            let kind = if guard != 0 { 2 } else { flags >> 3 };
            if kind == tier {
                indices.push(i as u32)
            }
        }
        if tier == 0 {
            indices[0] = (indices.len() - 1) as u32;
        }
    }
    Some(indices)
}

/// Negative means stop before observing more material. Zero is different:
/// it permits the caller to perform the original admission check and reject
/// the rendered line. Old callers can supply a fractional or NaN byte cap.
#[unsafe(no_mangle)]
pub extern "C" fn packing_room(
    tokens: u32,
    guard: u32,
    used: u32,
    total: u32,
    slots: f64,
    bytes: u32,
    limit: f64,
) -> i32 {
    if tokens == 1 {
        return if policy::offer_slot(guard, used, total, slots) == 1 {
            LINE_BYTES as i32
        } else {
            -1
        };
    }
    if tokens != 0 || guard > 1 {
        return -1;
    }
    let cap = if limit.is_nan() {
        limit
    } else {
        limit.min(BYTE_LIMIT)
    };
    if guard == 1 {
        if !(slots > 0. && used == 0 && (bytes as f64) < cap) {
            return -1;
        }
    } else if used as f64 >= slots || (used >= 2 && !slots.is_nan()) {
        return -1;
    }
    if cap.is_nan() {
        i32::MAX
    } else {
        (cap - bytes as f64) as i32
    }
}

/// Only count each admitted line once. Every rendered line starts with LF,
/// so no surrogate pair can cross a line boundary. Round after including
/// the prefix and all lines together, never once per entry.
pub fn line(data: &[u32]) -> Option<Vec<u32>> {
    let mut input = Input(data);
    let room = input.next()?;
    let tokens = input.next()?;
    let ceiling = input.next()?;
    let east = input.next()?;
    let other = input.next()?;
    if tokens > 1 || (tokens == 1 && (ceiling > 16384 || room > LINE_BYTES)) {
        return None;
    }
    let mut out = recall::render_with_header(input.0, vec![0; 4])?;
    let text = &out[4..];
    if text.len() > room as usize {
        return Some(vec![]);
    }
    let mut bytes = 0u32;
    for c in char::decode_utf16(text.iter().map(|&v| v as u16)) {
        bytes = bytes.checked_add(c.unwrap_or(char::REPLACEMENT_CHARACTER).len_utf8() as u32)?;
        if bytes > room {
            return Some(vec![]);
        }
    }
    if tokens == 1 {
        let (a, b) = language::character_counts(text);
        let ea = east.checked_add(a)?;
        let rest = other.checked_add(b)?;
        let estimated = recall::estimate_tokens(ea, rest);
        if estimated > ceiling {
            return Some(vec![]);
        }
        out[1] = ea;
        out[2] = rest;
        out[3] = estimated;
    }
    out[0] = bytes;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn try_line(words: &[u32], room: u32, token_limit: Option<u32>, prior: (u32, u32)) -> Vec<u32> {
        let mut data = vec![
            room,
            token_limit.is_some() as u32,
            token_limit.unwrap_or(0),
            prior.0,
            prior.1,
            2,
            words.len() as u32,
        ];
        data.extend(words);
        line(&data).unwrap()
    }
    #[test]
    fn skipped_editions_and_guard_slots() {
        assert_eq!(
            order(&[0, 1, 6, 8, 7, 2, 14, 8]).unwrap(),
            [4, 3, 7, 0, 5, 2, 6]
        );
        assert_eq!(order(&[]).unwrap(), [0]);
        assert!(order(&[16]).is_none());
        for profile in 0..=1 {
            assert!(packing_room(profile, 0, 2, 2, 8., 60, 768.) < 0);
            assert!(packing_room(profile, 1, 0, 2, 1., 60, 768.) > 0);
            assert!(packing_room(profile, 1, 1, 3, 1., 60, 768.) < 0);
            assert!(packing_room(profile, 1, 0, 0, 0., 60, 768.) < 0);
        }
        assert_eq!(packing_room(0, 0, 0, 0, 1., 14, 2048.), 754);
        assert_eq!(packing_room(0, 0, 0, 0, 1., 0, 0.), 0);
        assert_eq!(packing_room(0, 1, 0, 1, 1., 768, 1024.), -1);
        assert_eq!(packing_room(1, 1, 0, 1, 1., 768, 10.), 5120);
    }
    #[test]
    fn exact_byte_ceiling_and_utf16_boundaries() {
        let input = [0xde00, 0x61, 0xd83d, 0xde03, 0xd800];
        let good = try_line(&input, 768, None, (0, 0));
        assert_eq!(&good[good.len() - 5..], input);
        assert_eq!(good[0], "\n- 经验：".len() as u32 + 11);
        assert_eq!(try_line(&input, good[0], None, (0, 0)), good);
        assert!(try_line(&input, good[0] - 1, None, (0, 0)).is_empty());
        assert!(line(&[5121, 1, 30, 0, 0, 0, 0]).is_none());
        assert!(line(&[1, 1, 40, 0, 0, 0, 10]).is_none());
    }
    #[test]
    fn count_prefix_once_and_round_once() {
        let prior = (11, 27);
        let mut counts = prior;
        let mut full = vec![0x597d; prior.0 as usize];
        full.extend(vec![65; prior.1 as usize]);
        for n in 0..24 {
            let words = vec![0x61; n];
            let good = try_line(&words, 5120, Some(16384), counts);
            full.extend_from_slice(&good[4..]);
            let (a, b) = language::character_counts(&full);
            let exact = recall::estimate_tokens(a, b);
            assert_eq!(&good[1..4], [a, b, exact]);
            assert_eq!(try_line(&words, 5120, Some(exact), counts), good);
            assert!(try_line(&words, 5120, Some(exact - 1), counts).is_empty());
            counts = (a, b);
        }
    }
}
