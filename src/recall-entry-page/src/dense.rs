//! An idle index page is private and optional. Keep the original byte
//! offsets, replace repeated spans with backwards references, and only
//! keep the result after an exact round trip. Nothing is written to the
//! store. A cache miss always returns to the normal authenticated reader.
use super::{INPUT, PAGE_BYTES};
use std::cell::RefCell;
const PACKED: usize = PAGE_BYTES / 2;
const BITS: usize = 12;
const SLOTS: usize = 1 << BITS;
const MIN: usize = 16;
thread_local! {
    static COLD:RefCell<[u8;PACKED]>=const{RefCell::new([0;PACKED])};
    static LAST:RefCell<[u32;SLOTS]>=const{RefCell::new([0;SLOTS])};
}
#[unsafe(no_mangle)]
pub extern "C" fn cold_ptr() -> *mut u8 {
    COLD.with_borrow_mut(|buf| buf.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn fold_leaf(size: usize) -> i32 {
    if !(8192..=PAGE_BYTES).contains(&size) {
        return -1;
    }
    LAST.with_borrow_mut(|dict| {
        INPUT.with_borrow(|page| {
            COLD.with_borrow_mut(|out| {
                fold(&page[..size], &mut out[..size / 2], dict).map_or(-1, |n| n as i32)
            })
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn unfold_leaf(bytes: usize, size: usize) -> i32 {
    if !(8192..=PAGE_BYTES).contains(&size) || bytes > size / 2 {
        return -1;
    }
    INPUT.with_borrow_mut(|page| {
        COLD.with_borrow(|data| {
            unfold(&data[..bytes], &mut page[..size]).map_or(-1, |()| size as i32)
        })
    })
}

#[inline]
fn word(b: &[u8], p: usize) -> u64 {
    u64::from_le_bytes(b[p..p + 8].try_into().unwrap())
}
fn emit(out: &mut [u8], cursor: usize, literals: &[u8], src: usize, len: usize) -> Option<usize> {
    let count = u16::try_from(literals.len()).ok()?;
    let end = cursor + 8 + literals.len();
    let block = out.get_mut(cursor..end)?;
    block[..2].copy_from_slice(&count.to_le_bytes());
    block[2..4].copy_from_slice(&(len as u16).to_le_bytes());
    block[4..8].copy_from_slice(&(src as u32).to_le_bytes());
    block[8..].copy_from_slice(literals);
    Some(end)
}
fn fold(input: &[u8], out: &mut [u8], table: &mut [u32; SLOTS]) -> Option<usize> {
    table.fill(0);
    let (mut p, mut pos, mut start) = (0, 0, 0);
    while p + MIN <= input.len() {
        if pos + 8 + (p - start) > out.len() {
            return None;
        }
        let a = word(input, p);
        // This only locates one earlier candidate. Compare the actual bytes.
        let slot = (a.wrapping_mul(0x9e3779b97f4a7c15) >> (64 - BITS)) as usize;
        let old = table[slot] as usize;
        if old == 0 || p + 1 - old >= MIN {
            table[slot] = p as u32 + 1;
        }
        if old == 0 || p + 1 - old < MIN {
            p += 1;
            continue;
        }
        let q = old - 1;
        if a != word(input, q) || word(input, p + 8) != word(input, q + 8) {
            p += 1;
            continue;
        }
        let limit = (p - q).min(input.len() - p).min(u16::MAX as usize);
        let mut len = MIN;
        while len + 8 <= limit && word(input, p + len) == word(input, q + len) {
            len += 8;
        }
        while len < limit && input[p + len] == input[q + len] {
            len += 1;
        }
        pos = emit(out, pos, &input[start..p], q, len)?;
        p += len;
        start = p;
    }
    if start != input.len() {
        pos = emit(out, pos, &input[start..], 0, 0)?;
    }
    Some(pos)
}
fn unfold(mut src: &[u8], out: &mut [u8]) -> Option<()> {
    let mut p = 0;
    while !src.is_empty() {
        let (header, body) = src.split_at_checked(8)?;
        let literals = u16::from_le_bytes(header[0..2].try_into().ok()?) as usize;
        let count = u16::from_le_bytes(header[2..4].try_into().ok()?) as usize;
        let from = u32::from_le_bytes(header[4..8].try_into().ok()?) as usize;
        let mid = p + literals;
        let end = mid + count;
        let past = from.checked_add(count)?;
        if past > mid || end > out.len() || end == p {
            return None;
        }
        let (chunk, left) = body.split_at_checked(literals)?;
        src = left;
        out[p..mid].copy_from_slice(chunk);
        if count > 0 {
            out.copy_within(from..past, mid);
        }
        p = end;
    }
    (p == out.len()).then_some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_success_restores_every_byte() {
        let mut seed = 8712331u32;
        let mut table = [0; SLOTS];
        let mut successes = 0;
        for n in [13, 16, 8191, 8192, 35000, 65535, 65536, 130001, PAGE_BYTES] {
            for period in [1, 17, 83, 211, 1300, 5120, 65539] {
                let mut source = vec![0; n];
                for i in 0..n {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    source[i] = if i < period || seed % 211 == 0 {
                        (seed >> 13) as u8
                    } else {
                        source[i - period]
                    };
                }
                let mut out = vec![0; n / 2];
                if let Some(len) = fold(&source, &mut out, &mut table) {
                    let mut raw = vec![0; n];
                    assert_eq!(unfold(&out[..len], &mut raw), Some(()));
                    assert_eq!(source, raw);
                    assert_eq!(unfold(&out[..len - 1], &mut raw), None);
                    successes += 1;
                }
            }
        }
        assert!(successes >= 20);
    }
    #[test]
    fn malformed_and_oversize_are_rejected() {
        for size in [0, 8191, PAGE_BYTES + 1, usize::MAX] {
            assert_eq!(fold_leaf(size), -1);
            assert_eq!(unfold_leaf(7, size), -1);
        }
        assert_eq!(unfold_leaf(usize::MAX, 8192), -1);
        let mut out = [0; 17];
        for bad in [
            &[0, 0, 0, 0, 0, 0, 0, 0][..],
            &[0, 0, 17, 0, 255, 255, 255, 255],
            &[0, 0, 17, 0, 0, 0, 0, 0],
            &[1, 0, 16, 0, 0, 0, 0, 0, 1],
            &[17, 0, 0, 0, 0, 0, 0, 0],
        ] {
            assert_eq!(unfold(bad, &mut out), None);
        }
    }
}
