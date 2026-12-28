//! The host supplies exact JSON sizes, content hash nibbles, and opaque row
//! positions. Plans never hold a file descriptor, an object, or a draft.
use crate::{
    Input,
    storage::{branch_fits, leaf_fits},
};
const COLLECTION: u32 = 0;
const FEATURES: u32 = 1;
const POSTING: u32 = 2;
const REQUEST: u32 = 3;

// Return drop / persist / partition / capacity. One large collection row
// may exceed a normal page, but the file bound always applies.
#[unsafe(no_mangle)]
pub extern "C" fn page_action(kind: u32, depth: u32, rows: u32, bytes: f64) -> u32 {
    if kind > REQUEST || depth > 64 || !bytes.is_finite() || bytes < 0. {
        return 3;
    }
    if rows == 0 {
        return 0;
    }
    let fits = match kind {
        COLLECTION => leaf_fits(rows, bytes) == 1,
        FEATURES => rows <= 256 && bytes <= 262144.,
        POSTING => bytes <= 262144.,
        REQUEST => rows <= 128 && bytes <= 65536.,
        _ => false,
    };
    if fits {
        1
    } else if depth + route_width(kind) > 64 {
        3
    } else {
        2
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn route_width(kind: u32) -> u32 {
    if kind == REQUEST { 2 } else { 1 }
}

// Preserve first-seen order of children and stable row order within them.
// The host can write the result in order, without retaining N arrays.
pub fn partition(words: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(words);
    let kind = c.next()?;
    let depth = c.next()?;
    let width = route_width(kind);
    if kind > REQUEST || depth > 64 - width || c.0.is_empty() {
        return None;
    }
    let mut counts = [0usize; 256];
    let mut order = Vec::new();
    for &digit in c.0 {
        if digit >= 1 << (width * 4) {
            return None;
        }
        if counts[digit as usize] == 0 {
            order.push(digit)
        }
        counts[digit as usize] += 1;
    }
    if kind != REQUEST && branch_fits(depth, order.len() as u32) == 0 {
        return Some(vec![]);
    }
    let mut positions = [0usize; 256];
    let mut plan = Vec::with_capacity(c.0.len() + order.len() * 2 + 1);
    plan.push(depth + width);
    for digit in order {
        let n = counts[digit as usize];
        plan.extend([digit, n as u32]);
        positions[digit as usize] = plan.len();
        plan.resize(plan.len() + n, 0);
    }
    for (idx, &digit) in c.0.iter().enumerate() {
        let p = &mut positions[digit as usize];
        plan[*p] = idx as u32;
        *p += 1;
    }
    Some(plan)
}

// Given a leaf's keys and an optional replacement key, emit the complete
// sorted next leaf as indices. The replacement is at index rows.len().
// Request shards use host ICU collation and do not pass through this path.
pub fn edit(words: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(words);
    let remove = c.next()?;
    let key = c.block()?;
    if remove > 1 || key.is_empty() {
        return None;
    }
    let mut rows = Vec::new();
    let mut i = 0;
    while !c.0.is_empty() {
        let id = c.block()?;
        if id != key {
            rows.push((id, i))
        }
        i += 1;
    }
    if remove == 0 {
        rows.push((key, i))
    }
    rows.sort_unstable();
    if rows.windows(2).any(|x| x[0].0 == x[1].0) {
        return None;
    }
    Some(rows.into_iter().map(|(_, i)| i).collect())
}

#[unsafe(no_mangle)]
pub extern "C" fn patch_child(remaining: u32, missing: u32, removed: u32) -> u32 {
    match (removed != 0, missing != 0, remaining) {
        (false, _, _) => 1,
        (true, false, 1) | (true, true, 0) => 0,
        _ => 2,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn write_plan(
    bootstrap: u32,
    partial: u32,
    membership: u32,
    entries: u32,
    problems: u32,
    methods: u32,
    adaptive: u32,
    strategies: u32,
    events: u32,
) -> i32 {
    if bootstrap == 0 && partial != 0 && membership != 0 {
        return -1;
    }
    let changes = [entries, problems, methods, adaptive, strategies, events];
    changes.iter().enumerate().fold(0, |mask, (i, &n)| {
        if bootstrap != 0 || (n > 128 && (i != 0 || partial == 0)) {
            mask | (1 << i)
        } else {
            mask
        }
    })
}

// Return the posting mutation in the low byte. The next count and the
// threshold for folding a sparse posting back into the feature live here.
#[unsafe(no_mangle)]
pub extern "C" fn posting_action(remove: u32, prior: u32, inline: u32, count: u32) -> i32 {
    let op = match (remove != 0, prior != 0, inline != 0) {
        (true, false, _) => return -1,
        (true, true, true) => 1,
        (true, true, false) => 2,
        (false, true, _) => 0,
        (false, false, true) => 3,
        (false, false, false) => 4,
    };
    let delta = match op {
        1 | 2 => -1,
        3 | 4 => 1,
        _ => 0,
    };
    let next = i64::from(count) + delta;
    if next < 0 {
        return -1;
    }
    op | if inline == 0 && (1..=16).contains(&next) {
        8
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn inline_posting(ids: u32, bytes: u32) -> u32 {
    u32::from(ids <= 16 && bytes <= 2048)
}
#[unsafe(no_mangle)]
pub extern "C" fn fold_overlays(n: u32) -> u32 {
    n.saturating_sub(256)
}
#[unsafe(no_mangle)]
pub extern "C" fn borrow_page(depth: u32, wanted: u32, total: u32) -> u32 {
    u32::from(depth >= 3 && wanted <= 3 && total >= 32)
}
#[unsafe(no_mangle)]
pub extern "C" fn transaction_action(
    rollback: u32,
    requested_no_commit: u32,
    stored: u32,
    unchanged: u32,
) -> u32 {
    if rollback != 0 {
        0
    } else if requested_no_commit != 0 && stored != 0 && unchanged != 0 {
        1
    } else {
        2
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn target_gate(
    directory: u32,
    symlink: u32,
    owner: u32,
    exists: u32,
    extra: u32,
) -> u32 {
    if symlink != 0 || directory == 0 {
        1
    } else if owner == 0 || exists != 0 {
        2
    } else if extra != 0 {
        1
    } else {
        0
    }
}

// Recovery driver. No publish before the entire source has been verified
// and synced. After rename even a failed sync must retain all objects.
#[repr(u32)]
enum Recover {
    Stage = 1,
    Flush,
    Publish,
    Done,
    Cleanup,
    Resync,
    Fail,
}
#[unsafe(no_mangle)]
pub extern "C" fn recover_step(last: u32, remaining: u32, failed: u32, published: u32) -> u32 {
    use Recover::*;
    let action = if failed != 0 {
        if published != 0 || last == 6 {
            Fail
        } else if remaining > 0 {
            Cleanup
        } else {
            Resync
        }
    } else {
        match last {
            0 | 1 if remaining > 0 => Stage,
            0 | 1 => Flush,
            2 => Publish,
            3 => Done,
            _ => Fail,
        }
    };
    action as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn recovery_discard(
    published: u32,
    regular: u32,
    symlink: u32,
    identity: u32,
) -> u32 {
    u32::from(published == 0 && regular != 0 && symlink == 0 && identity != 0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn page_boundaries() {
        assert_eq!(page_action(0, 1, 256, 262144.), 1);
        assert_eq!(page_action(0, 1, 257, 262144.), 2);
        assert_eq!(page_action(0, 1, 1, 262145.), 1);
        assert_eq!(page_action(1, 1, 1, 262145.), 2);
        assert_eq!(page_action(2, 64, 4000, 262145.), 3);
        assert_eq!(page_action(3, 62, 129, 65536.), 2);
        assert_eq!(
            partition(&[1, 3, 6, 4, 6, 4, 0]),
            Some(vec![4, 6, 2, 0, 2, 4, 2, 1, 3, 0, 1, 4])
        );
        assert_eq!(partition(&[1, 63, 0, 0]), Some(vec![]));
        assert_eq!(partition(&[1, 3, 16]), None);
        assert_eq!(partition(&[3, 62, 254, 254]), Some(vec![64, 254, 2, 0, 1]));
    }
    #[test]
    fn update_and_delete_preserve_order() {
        assert_eq!(edit(&[0, 1, 2, 1, 1, 1, 2, 1, 3]), Some(vec![0, 3, 2]));
        assert_eq!(edit(&[1, 1, 2, 1, 1, 1, 2, 1, 3]), Some(vec![0, 2]));
        assert_eq!(edit(&[1, 1, 2, 1, 2]), Some(vec![]));
        assert_eq!(edit(&[0, 1, 1, 1, 3, 1, 3]), None);
        assert_eq!(patch_child(1, 0, 1), 0);
    }
    #[test]
    fn partial_write_guards() {
        assert_eq!(write_plan(0, 1, 1, 3, 0, 0, 0, 0, 0), -1);
        assert_eq!(write_plan(0, 1, 0, 129, 128, 129, 0, 0, 0), 4);
        assert_eq!(write_plan(1, 1, 0, 0, 0, 0, 0, 0, 0), 63);
        assert_eq!(transaction_action(1, 1, 1, 1), 0);
        assert_eq!(transaction_action(0, 1, 1, 0), 2);
        assert_eq!(transaction_action(0, 1, 1, 1), 1);
    }
    #[test]
    fn publication_is_irreversible() {
        for remaining in 0..9 {
            for stage in 0..=6 {
                assert_eq!(recover_step(stage, remaining, 1, 1), 7)
            }
            assert_eq!(
                recover_step(0, remaining, 0, 0),
                if remaining == 0 { 2 } else { 1 }
            );
        }
        assert_eq!(recover_step(1, 2, 1, 0), 5);
        assert_eq!(recover_step(5, 0, 1, 0), 6);
        assert_eq!(recover_step(6, 0, 1, 0), 7);
        for f in 0..16 {
            assert_eq!(
                recovery_discard(f & 1, f & 2, f & 4, f & 8),
                u32::from(f == 10)
            )
        }
    }
    #[test]
    fn posting_fold() {
        for n in 1..100 {
            assert_eq!(posting_action(1, 0, 0, n), -1);
            assert_eq!(
                posting_action(1, 1, 0, n),
                if n > 1 && n <= 17 { 10 } else { 2 }
            );
            assert_eq!(inline_posting(n, 2048), u32::from(n <= 16));
            assert_eq!(inline_posting(n, 2049), 0);
        }
    }
}

// Plan the material winner, active tickets and the historical 96-row view
// against the same stable sequence numbers. Upserts never re-open history.
#[unsafe(no_mangle)]
pub extern "C" fn request_mask(
    bootstrap: u32,
    projected: u32,
    created: u32,
    settled: u32,
    material: u32,
    seq: f64,
    previous: f64,
) -> u32 {
    let project = bootstrap | projected | created;
    let active = u32::from(settled == 0);
    let latest = u32::from(material != 0 && (!previous.is_finite() || seq >= previous));
    project | (active << 1) | (latest << 2)
}
#[unsafe(no_mangle)]
pub extern "C" fn projection_begin(size: u32) -> u32 {
    size.saturating_sub(96)
}
#[unsafe(no_mangle)]
pub extern "C" fn recovery_input(link: u32, folder: u32) -> u32 {
    if link != 0 {
        0
    } else if folder != 0 {
        2
    } else {
        1
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn bundle_readable(exists: u32, format: u32, has_bytes: u32) -> u32 {
    u32::from(exists == 1 && has_bytes == 1 && matches!(format, 5 | 6))
}
#[cfg(test)]
mod request_tests {
    use super::*;
    #[test]
    fn bootstrap_and_settled() {
        assert_eq!(request_mask(1, 0, 0, 0, 1, 1., f64::NAN), 7);
        assert_eq!(request_mask(0, 0, 0, 1, 1, 1., 2.), 0);
        assert_eq!(request_mask(0, 0, 1, 1, 1, 3., 2.), 5);
        assert_eq!(projection_begin(97), 1);
        assert_eq!(target_gate(1, 1, 1, 0, 0), 1);
        assert_eq!(target_gate(1, 0, 0, 0, 0), 2);
        assert_eq!(target_gate(1, 0, 1, 1, 0), 2);
        assert_eq!(target_gate(1, 0, 1, 0, 0), 0);
        assert_eq!(bundle_readable(1, 4, 1), 0);
    }
}

// Format 5 stores insertion order separately from its hash buckets. A bucket
// moves edited rows to the end, in first-edit order with the last value.
// The manifest order, on the other hand, retains an edited row's position.
pub fn legacy_patch(words: &[u32]) -> Option<Vec<u32>> {
    use std::collections::{HashMap, HashSet};
    let mut c = Input(words);
    let mode = c.next()?;
    let prior = c.block()?;
    if mode > 1 || c.0.len() % 2 != 0 {
        return None;
    }
    let mut seen: HashSet<u32> = prior.iter().copied().collect();
    let mut delta = 0i32;
    let mut edits = HashMap::new();
    let mut order = Vec::new();
    for (idx, change) in c.0.chunks_exact(2).enumerate() {
        let id = change[0];
        let status = change[1];
        if status > 1 {
            return None;
        }
        if mode == 1 {
            if status == 0 {
                seen.remove(&id);
                edits.insert(id, None);
            } else if seen.insert(id) {
                order.push((prior.len() + idx) as u32)
            }
        } else {
            delta += status as i32 - i32::from(seen.contains(&id));
            if edits
                .insert(id, (status == 1).then_some((prior.len() + idx) as u32))
                .is_none()
            {
                order.push(id)
            }
        }
    }
    let mut out = vec![delta as u32];
    for (idx, id) in prior.iter().enumerate() {
        if !edits.contains_key(id) {
            out.push(idx as u32)
        }
    }
    if mode == 1 {
        out.extend(order)
    } else {
        out.extend(order.into_iter().filter_map(|id| edits[&id]))
    }
    Some(out)
}
#[unsafe(no_mangle)]
pub extern "C" fn legacy_storage(prior: u32, explicit: u32, full: u32) -> u32 {
    if prior == 0 {
        0
    } else if explicit != 0 {
        1
    } else if full != 0 {
        2
    } else {
        3
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn legacy_effect(before: u32, after: u32, hot: u32) -> i32 {
    // Bits: write bucket, write overlay, update recall, add order, delete order.
    let mut result = if hot == 0 {
        5
    } else if after != 0 {
        2
    } else {
        0
    };
    if before == 0 && after != 0 {
        result |= 8
    }
    if before != 0 && after == 0 {
        result |= 16
    }
    result
}
#[cfg(test)]
mod legacy_tests {
    use super::*;
    #[test]
    fn replacement_is_stable() {
        assert_eq!(
            legacy_patch(&[0, 3, 1, 2, 3, 1, 1, 4, 1, 1, 1, 2, 0]),
            Some(vec![0, 2, 5, 4])
        );
        assert_eq!(
            legacy_patch(&[1, 3, 1, 2, 3, 2, 0, 4, 1, 4, 1, 1, 1]),
            Some(vec![0, 0, 2, 4])
        );
        assert_eq!(legacy_patch(&[0, 1, 9, 9, 0]), Some(vec![u32::MAX]));
        assert_eq!(legacy_patch(&[0, 0, 1]), None);
    }
}
