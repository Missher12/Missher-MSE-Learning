//! Collection ordering and commit protocol. The host provides filesystem
//! primitives. The durability decision lives here, not in the I/O wrappers.
use super::number;
pub fn collection(input: &[u32]) -> Option<Vec<u32>> {
    if input.len() % 3 != 0 {
        return None;
    }
    let n = input.len() / 3;
    let mut keys = vec![false; n];
    let mut order = Vec::with_capacity(n);
    for (i, item) in input.chunks_exact(3).enumerate() {
        let key = keys.get_mut(item[0] as usize)?;
        if *key {
            return None;
        }
        *key = true;
        let sequence = number(item[1], item[2]);
        if sequence > 9_007_199_254_740_991 {
            return None;
        }
        order.push((sequence, i as u32))
    }
    order.sort_unstable();
    if order.windows(2).any(|pair| pair[0].0 == pair[1].0) {
        return None;
    }
    Some(order.into_iter().map(|(_, i)| i).collect())
}

#[unsafe(no_mangle)]
pub extern "C" fn valid_sequence(count: f64, next: f64) -> u32 {
    let valid = |n: f64| n >= 0. && n <= 9_007_199_254_740_991. && n.trunc() == n;
    (valid(count) && valid(next) && next >= count) as u32
}

// Exclusive creation -> written -> synced -> closed -> atomic rename ->
// directory (or replaced file) sync. Never report a post-rename failure as
// an aborted write. No state survives the writer lease.
#[repr(u32)]
enum Stage {
    Open = 1,
    Write = 2,
    Flush = 3,
    Close = 4,
    Publish = 5,
    SyncParent = 6,
    Done = 7,
    Aborted = 8,
    Uncertain = 9,
}
#[unsafe(no_mangle)]
pub extern "C" fn commit_step(stage: u32, success: u32) -> u32 {
    use Stage::*;
    let next = match (stage, success) {
        (0, 1) => Open,
        (1, 1) => Write,
        (2, 1) => Flush,
        (3, 1) => Close,
        (4, 1) => Publish,
        (5, 1) => SyncParent,
        (6, 1) => Done,
        (6, 0) => Uncertain,
        _ => Aborted,
    };
    next as u32
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn duplicate_id_and_position_refused() {
        assert!(collection(&[0, 0, 0, 0, 1, 0]).is_none());
        assert!(collection(&[0, 1, 0, 1, 1, 0]).is_none());
        assert_eq!(collection(&[0, 0, 1, 1, 999, 0]).unwrap(), vec![1, 0]);
        assert_eq!(valid_sequence(1., 0.), 0);
        assert_eq!(valid_sequence(-1., 10.), 0);
        assert_eq!(valid_sequence(0., 0.5), 0);
    }
    #[test]
    fn exact_commit_boundary() {
        for s in 1..=6 {
            assert_eq!(commit_step(s, 0), if s < 6 { 8 } else { 9 });
            assert_eq!(commit_step(s, 1), s + 1)
        }
    }
}

// A compact receipt can cover a thousand shallow lookups without keeping
// the corresponding thousand multi-kilobyte JSON pages alive. The upper
// bound is independent of the normal object cache size.
const MAX_DEPS: u32 = 2048;
#[unsafe(no_mangle)]
pub extern "C" fn max_dependencies() -> u32 {
    MAX_DEPS
}

#[unsafe(no_mangle)]
pub extern "C" fn page_matches(
    file: u32,
    dev: u64,
    ino: u64,
    size: u64,
    modified: u64,
    changed: u64,
    expected_dev: u64,
    expected_ino: u64,
    expected_size: u64,
    expected_mod: u64,
    expected_change: u64,
) -> u32 {
    u32::from(
        file == 1
            && (dev, ino, size, modified, changed)
                == (
                    expected_dev,
                    expected_ino,
                    expected_size,
                    expected_mod,
                    expected_change,
                ),
    )
}

// A broad sparse read otherwise churns all 512 cache slots and evicts even
// the index branches used for every lookup. Keep branches and dense leaves.
#[unsafe(no_mangle)]
pub extern "C" fn keep_index_page(depth: u32, leaf: u32, wanted: u32, bytes: u32) -> u32 {
    u32::from(leaf == 0 || depth < 3 || wanted > 3 || bytes < 8192)
}

#[cfg(test)]
mod identity_tests {
    use super::*;
    #[test]
    fn any_single_difference_denies_reuse() {
        let matches =
            |x: [u64; 5]| page_matches(1, 1, 2, 3, u64::MAX, 5, x[0], x[1], x[2], x[3], x[4]);
        let expected = [1, 2, 3, u64::MAX, 5];
        assert_eq!(matches(expected), 1);
        for i in 0..5 {
            let mut changed = expected;
            changed[i] ^= 1;
            assert_eq!(matches(changed), 0);
        }
        assert_eq!(page_matches(0, 1, 2, 3, 4, 5, 1, 2, 3, 4, 5), 0);
        assert_eq!(keep_index_page(3, 1, 1, 65536), 0);
        assert_eq!(keep_index_page(3, 0, 1, 65536), 1);
        assert_eq!(keep_index_page(3, 1, 10, 65536), 1);
        assert_eq!(keep_index_page(2, 1, 1, 65536), 1);
    }
}

// A frame is retained in its original UTF-8 encoding unless it was
// actually reused. Repeated expansion can otherwise pin one new external
// string per query until the host collector runs. Only one encoding lives
// in a frame. The 4 MiB wire cap bounds promoted UTF-16 to at most 8 MiB.
#[unsafe(no_mangle)]
pub extern "C" fn warm_text(bytes: u32) -> u32 {
    u32::from((1024 * 1024..=4 * 1024 * 1024).contains(&bytes))
}

/// Compact private leaf copies once the query frame has taken over.
/// The timer is detached and never runs I/O. Branches, public snapshots,
/// drafts and the file-identity witnesses live outside this pool.
#[unsafe(no_mangle)]
pub extern "C" fn page_idle_ms(bytes: u32) -> u32 {
    if bytes >= 4 * 1024 * 1024 { 1500 } else { 0 }
}

// Yield before the next page would take the slice past one MiB. A single
// leaf fits in 256 KiB. The scheduler never holds a file or writer lease.
#[unsafe(no_mangle)]
pub extern "C" fn yield_page_ms(used: u32, next: u32) -> u32 {
    if used > 0 && used.saturating_add(next) > 1024 * 1024 {
        4
    } else {
        0
    }
}

// A frame is only a snapshot optimization. A writer, a new manifest, a
// rotated/missing page, or an incomplete dependency trace forces a fresh read.
#[unsafe(no_mangle)]
pub extern "C" fn reuse_frame(
    read_only: u32,
    same_manifest: u32,
    same_query: u32,
    dependencies: u32,
    verified: u32,
) -> u32 {
    u32::from(
        read_only == 1
            && same_manifest == 1
            && same_query == 1
            && dependencies > 0
            && dependencies <= MAX_DEPS
            && verified == dependencies,
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn keep_frame(n: u32, dependencies: u32, bytes: f64) -> u32 {
    (n > 0 && n <= 6144 && dependencies > 0 && dependencies <= MAX_DEPS && bytes <= 4194304.) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn collection_change(remove: u32, present: u32) -> u32 {
    match (remove, present) {
        (1, 1) => 1,
        (1, 0) => 0,
        (0, 0) => 2,
        (0, 1) => 3,
        _ => 0,
    }
}
#[cfg(test)]
mod traces {
    use super::*;
    #[test]
    fn small_stores_allocate_no_timer_and_one_time_reads_need_no_text_cache() {
        assert_eq!(warm_text(1024 * 1024 - 1), 0);
        assert_eq!(warm_text(1024 * 1024), 1);
        assert_eq!(warm_text(4 * 1024 * 1024), 1);
        assert_eq!(warm_text(4 * 1024 * 1024 + 1), 0);
        assert_eq!(page_idle_ms(4 * 1024 * 1024 - 1), 0);
        assert_eq!(page_idle_ms(4 * 1024 * 1024), 1500);
        assert_eq!(yield_page_ms(0, 256 * 1024), 0);
        assert_eq!(yield_page_ms(768 * 1024, 256 * 1024), 0);
        assert_eq!(yield_page_ms(768 * 1024 + 1, 256 * 1024), 4);
        assert_eq!(yield_page_ms(u32::MAX, 1), 4);
    }
    #[test]
    fn incomplete_trace_must_miss() {
        for refs in [0, 1, 64, 512, 513, 2048, 2049] {
            for flags in 0..8 {
                assert_eq!(
                    reuse_frame(flags & 1, (flags >> 1) & 1, (flags >> 2) & 1, refs, refs) == 1,
                    flags == 7 && refs > 0 && refs <= MAX_DEPS
                );
                assert_eq!(reuse_frame(1, 1, 1, refs, refs + 1), 0)
            }
        }
        assert_eq!(keep_frame(1, 1, 4194305.), 0);
        assert_eq!(keep_frame(6145, 1, 100.), 0);
    }
}

// Avoid staging raw text when it would outweigh a bounded frame. This
// merely selects a codec. Eligibility and byte ceilings are rechecked.
#[unsafe(no_mangle)]
pub extern "C" fn capture_payloads(n: u32) -> u32 {
    u32::from((128..=6144).contains(&n))
}

#[unsafe(no_mangle)]
pub extern "C" fn lease_eligible(kind: u32, file: u32, link: u32, bytes: f64, age: f64) -> u32 {
    u32::from(file != 0 && link == 0 && bytes <= 512. && (kind == 1 || age >= 300_000.))
}
#[unsafe(no_mangle)]
pub extern "C" fn lease_owner(pid: f64, token: u32) -> u32 {
    u32::from(token != 0 && pid >= 1. && pid <= 9007199254740991. && pid.trunc() == pid)
}
#[unsafe(no_mangle)]
pub extern "C" fn lease_confirm(same: u32, t1: f64, t2: f64, a: f64, b: f64, contents: u32) -> u32 {
    u32::from(same != 0 && t1 == t2 && a == b && contents != 0)
}
#[cfg(test)]
mod lease_tests {
    use super::*;
    #[test]
    fn never_reap_early_or_replaced() {
        assert_eq!(lease_eligible(0, 1, 0, 512., 299999.), 0);
        assert_eq!(lease_eligible(0, 1, 0, 512., 300000.), 1);
        assert_eq!(lease_eligible(0, 1, 1, 40., 300000.), 0);
        assert_eq!(lease_eligible(1, 1, 0, 513., 10.), 0);
        assert_eq!(lease_confirm(1, 1., 1., 10., 10., 0), 0);
        assert_eq!(lease_confirm(1, 1., 2., 10., 10., 1), 0);
        assert_eq!(lease_confirm(0, 1., 1., 10., 10., 1), 0);
        assert_eq!(lease_owner(1.5, 1), 0);
        assert_eq!(lease_owner(1., 0), 0)
    }
}

// Storage contracts are byte based. The only alternate page limit is for
// one indivisible legacy record. Bytes are computed by the wire codec.
const FILE_LIMIT: f64 = 2_097_152.;
#[unsafe(no_mangle)]
pub extern "C" fn leaf_fits(rows: u32, bytes: f64) -> u32 {
    u32::from(rows <= 256 && bytes <= 262_144. || rows == 1 && bytes <= FILE_LIMIT)
}
#[unsafe(no_mangle)]
pub extern "C" fn branch_fits(depth: u32, groups: u32) -> u32 {
    u32::from(depth < 64 && (groups > 1 || depth < 63))
}
#[unsafe(no_mangle)]
pub extern "C" fn pack_audit(total: f64, reserve: f64, settled: u32, bytes: f64) -> u32 {
    if total + reserve > FILE_LIMIT {
        0
    } else if settled != 0 && bytes >= 4096. {
        2
    } else {
        1
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn audit_shape(
    keys: u32,
    codec: u32,
    ticket: u32,
    bytes: f64,
    used: f64,
    body: u32,
) -> u32 {
    u32::from(
        keys == 4
            && codec != 0
            && (1..=64).contains(&ticket)
            && bytes > 0.
            && bytes <= FILE_LIMIT - used
            && bytes.trunc() == bytes
            && body != 0,
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn receipt_size(unit: i32, bytes: f64, limit: f64, tokens: f64) -> u32 {
    if !(0.0..=15360.0).contains(&bytes) || bytes.trunc() != bytes {
        return 0;
    }
    u32::from(match unit {
        0 => tokens == -1. && limit == -1. && bytes <= 1536.,
        1 => {
            (128.0..=16384.0).contains(&limit)
                && tokens >= 0.
                && tokens <= limit
                && tokens.trunc() == tokens
                && limit.trunc() == limit
        }
        2 => {
            (128.0..768.0).contains(&limit)
                && limit.trunc() == limit
                && tokens == -1.
                && bytes <= limit
        }
        _ => false,
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn legacy_version(lesson: u32, old: f64, current: f64, archived: u32) -> u32 {
    u32::from(
        lesson != 0
            && old >= 1.
            && old <= 9_007_199_254_740_991.
            && old.trunc() == old
            && old < current
            && archived == 0,
    )
}
#[cfg(test)]
mod contracts {
    use super::*;
    #[test]
    fn no_budget_widening() {
        assert_eq!(receipt_size(0, 1537., -1., -1.), 0);
        assert_eq!(receipt_size(2, 500., 768., -1.), 0);
        assert_eq!(receipt_size(1, 500., 128., 129.), 0);
        assert_eq!(receipt_size(1, 500., 128., 128.), 1);
        assert_eq!(receipt_size(1, 15361., 128., 128.), 0);
        assert_eq!(receipt_size(1, f64::NAN, 128., 128.), 0)
    }
    #[test]
    fn exact_capacity() {
        assert_eq!(leaf_fits(1, FILE_LIMIT), 1);
        assert_eq!(leaf_fits(2, FILE_LIMIT), 0);
        assert_eq!(branch_fits(63, 1), 0);
        assert_eq!(branch_fits(63, 2), 1);
        assert_eq!(pack_audit(FILE_LIMIT, 1., 1, 5000.), 0);
        assert_eq!(pack_audit(FILE_LIMIT, 0., 0, 5000.), 1);
        assert_eq!(audit_shape(4, 1, 8, 1., FILE_LIMIT, 1), 0);
        assert_eq!(legacy_version(1, 1., 2., 0), 1);
        assert_eq!(legacy_version(1, 1., 2., 1), 0)
    }
}

// A byte tape is optional. If a single authenticated selection exceeds
// the cache cap, parse normally and abandon just the snapshot optimization.
#[unsafe(no_mangle)]
pub extern "C" fn frame_capacity(rows: u32, current: u32, need: u32) -> u32 {
    if keep_frame(rows, 1, need as f64) == 0 || current > 4 << 20 {
        return 0;
    }
    if current >= need {
        return current;
    }
    let next = if current == 0 {
        rows * 768
    } else {
        current * 2
    };
    next.max(need).min(4 << 20)
}
// The hot working set is priced in both materialised data and I/O. A large
// single prompt still has exactly the previous limits. A sequence of new
// prompts cannot retain an unbounded set of pages, prompts or user objects.
// Input pairs are ordered from most recently read to least recently read.
pub fn window(v: &[u32]) -> Option<Vec<u32>> {
    const FRAMES: usize = 8;
    const BYTES: u32 = 4 * 1024 * 1024;
    const FILES: u32 = MAX_DEPS * 3;
    if v.len() % 2 != 0 || v.len() > (FRAMES + 1) * 2 {
        return None;
    }
    let (mut bytes, mut files, mut kept) = (BYTES, FILES, 0);
    for pair in v.chunks_exact(2).take(FRAMES) {
        if pair[0] == 0 || pair[0] > bytes || pair[1] == 0 || pair[1] > files || pair[1] > MAX_DEPS
        {
            break;
        }
        bytes -= pair[0];
        files -= pair[1];
        kept += 1;
    }
    Some(vec![kept])
}

// Use a short, per-store access history to avoid evicting two proven
// dense frames on an isolated broad query. This chooses what to admit,
// never which dependencies to verify. The input contains only local
// topic ordinals. An additional requested ID changes the exact cache key
// but belongs to the same topic. No prompt, digest or live entry crosses.
// Layout: frame count, (encoded bytes, dependency count, ordinal) in
// newest-first order, then the six most recent successful lookups.
pub fn admission(input: &[u32]) -> Option<Vec<u32>> {
    const HISTORY: usize = 6;
    const DENSE: u32 = 1 << 20;
    let n = *input.first()? as usize;
    if !(1..=9).contains(&n) {
        return None;
    }
    let frames = input.get(1..1 + n * 3)?;
    let past = input.get(1 + n * 3..)?;
    if past.len() > HISTORY {
        return None;
    }
    let mut price = [0; 18];
    for (row, fields) in frames.chunks_exact(3).zip(price.chunks_exact_mut(2)) {
        fields.copy_from_slice(&row[..2]);
    }
    // Always apply the original limits, independently of hit rates.
    let capacity = window(&price[..n * 2])?[0] as usize;
    let respond = |accept: bool| Some(vec![u32::from(accept), capacity as u32, HISTORY as u32]);
    if capacity == 0 {
        return respond(false);
    }
    let query = frames[2];
    if capacity == n || frames[0] < DENSE || past.first() == Some(&query) {
        return respond(true);
    }
    let occurrences = |key: u32| past.iter().filter(|&&id| id == key).count();
    let mut saved = 0;
    let mut repeated = false;
    let mut recent = false;
    for row in frames[capacity * 3..].chunks_exact(3) {
        if row[0] < DENSE {
            return respond(true);
        }
        let count = occurrences(row[2]);
        saved += count;
        repeated |= count >= 2;
        recent |= past.iter().take(2).any(|&id| id == row[2]);
    }
    // Repeated access to a new pair supersedes the old pair. A scan
    // of unrelated prompts cannot keep an old result indefinitely.
    let switching = past.get(1) == Some(&query) && !recent;
    respond(!repeated || switching || occurrences(query) > saved)
}

// Keep short sessions and the hot window on the caller. Isolate only
// resolved, bounded tree reads after sustained pressure from distinct topics.
// A zero result always means that the ordinary validated reader is used.
#[unsafe(no_mangle)]
pub extern "C" fn sparse_window(total: f64, rows: u32, refs: u32, distinct: u32) -> u32 {
    u32::from(
        total.is_finite()
            && total >= 131_072.
            && (512..=2048).contains(&rows)
            && (512..=MAX_DEPS).contains(&refs)
            && distinct >= 4,
    )
}

// Check the new topic in the reader, before allocating row storage. This
// is a scheduling limit only, never a filter on the returned entries.
#[unsafe(no_mangle)]
pub extern "C" fn sparse_read(rows: u32, extra: u32) -> u32 {
    u32::from((512..=2048).contains(&rows) && extra == 0)
}

// Bound private decode work. Larger posting lists or host objects use
// the foreground path with their original borrow and exception semantics.
#[unsafe(no_mangle)]
pub extern "C" fn sparse_posting_budget() -> u32 {
    8192
}
#[unsafe(no_mangle)]
pub extern "C" fn sparse_lease_ms() -> u32 {
    1500
}

#[cfg(test)]
mod hot_window_tests {
    use super::*;
    #[test]
    fn sparse_reader_is_bounded_and_never_warms_on_small_tables() {
        for n in [0., 15., 24_000., 100_000., 131071., f64::NAN, f64::INFINITY] {
            assert_eq!(sparse_window(n, 1000, 1250, 4), 0);
        }
        for n in [131_072., 1_000_000.] {
            for count in [0, 1, 3, 4, 6] {
                for rows in [0, 511, 512, 767, 768, 1000, 2048, 2049, u32::MAX] {
                    for refs in [511, 512, 1537, 2048, 2049] {
                        assert_eq!(
                            sparse_window(n, rows, refs, count) != 0,
                            count >= 4
                                && (512..=2048).contains(&rows)
                                && (512..=2048).contains(&refs)
                        );
                    }
                    assert_eq!(sparse_read(rows, 1), 0);
                    assert_eq!(sparse_read(rows, 0) == 1, (512..=2048).contains(&rows));
                }
            }
        }
        assert_eq!(sparse_lease_ms(), 1500);
        assert_eq!(sparse_posting_budget(), 8192);
    }
    #[test]
    fn admission_never_overbooks_bytes_or_dependencies() {
        let b = 1u32 << 20;
        let new = |history: &[u32]| {
            let mut args = vec![3, 4 * b, 276, 2, 2 * b, 275, 1, 2 * b, 276, 0];
            args.extend(history);
            admission(&args).unwrap()
        };
        assert_eq!(new(&[0, 1, 0, 1, 0, 1]), [0, 1, 6]);
        // Different result, same topic. Keep its independent cache entry
        // even if that means replacing a previously frequent second topic.
        let extension = [
            3,
            2 * b,
            277,
            1,
            2 * b,
            276,
            1,
            2 * b,
            275,
            0,
            1,
            0,
            0,
            1,
            1,
            1,
        ];
        assert_eq!(admission(&extension).unwrap(), [1, 2, 6]);
        assert_eq!(new(&[2, 1, 0, 1, 0, 1]), [1, 1, 6]);
        assert_eq!(new(&[3, 2, 0, 1, 0, 1]), [1, 1, 6]);
        assert_eq!(new(&[4, 5, 6, 7, 8, 9]), [1, 1, 6]);
        assert!(admission(&[0]).is_none());
        assert!(admission(&[1, 1, 1]).is_none());
        assert!(admission(&[1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]).is_none());
        let mut seed = 0x6e473d_u32;
        let mut next = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed
        };
        for _ in 0..10000 {
            let len = 1 + (next() as usize % 9);
            let mut frames = vec![len as u32];
            let mut price = vec![];
            for i in 0..len {
                let bytes = 1 + next() % (5 * b);
                let files = 1 + next() % 2500;
                frames.extend([bytes, files, i as u32]);
                price.extend([bytes, files]);
            }
            for _ in 0..6 {
                frames.push(next() % 9)
            }
            let result = admission(&frames).unwrap();
            let capacity = window(&price).unwrap()[0];
            assert_eq!(capacity, result[1]);
            assert_eq!(result[2], 6);
            if result[0] == 1 {
                assert!((1..=8).contains(&capacity));
                let selected = &price[..capacity as usize * 2];
                assert!(selected.iter().step_by(2).sum::<u32>() <= 4 * b);
                assert!(selected.iter().skip(1).step_by(2).sum::<u32>() <= MAX_DEPS * 3);
            } else if capacity > 0 {
                assert!(price[0] >= b);
            }
        }
    }
    #[test]
    fn tape_never_overruns_the_frame() {
        for rows in [0, 1, 128, 1000, 6144, 6145, u32::MAX] {
            for need in [1, 768, 650001, 2956789, 4 << 20, (4 << 20) + 1, u32::MAX] {
                for cap in [0, 32768, 1048576, 4 << 20] {
                    let n = frame_capacity(rows, cap, need);
                    assert_eq!(n > 0, keep_frame(rows, 1, need as f64) == 1);
                    assert!(n == 0 || (need <= n && cap <= n && n <= 4 << 20));
                }
            }
        }
    }
    #[test]
    fn prices_recent_prefix_by_capacity_and_io() {
        assert_eq!(window(&[]).unwrap(), [0]);
        assert_eq!(window(&[4 << 20, 1, 1, 1]).unwrap(), [1]);
        assert_eq!(
            window(&[1, MAX_DEPS, 1, MAX_DEPS, 1, MAX_DEPS, 1, 1]).unwrap(),
            [3]
        );
        assert_eq!(window(&[1; 18]).unwrap(), [8]);
        assert!(window(&[1; 20]).is_none());
        assert_eq!(window(&[1, 0]).unwrap(), [0]);
    }
    #[test]
    fn never_grow_or_skip_the_newest_frame() {
        for size in [1, 65536, 629001, 2_031_343, 4 << 20, u32::MAX] {
            for pages in [1, 128, 1024, 1800, 2048, 2049] {
                for n in 1..=9u32 {
                    let input = [size, pages].repeat(n as usize);
                    let k = window(&input).unwrap()[0];
                    let expected = if pages > MAX_DEPS {
                        0
                    } else {
                        n.min(8).min(4_194_304 / size).min(MAX_DEPS * 3 / pages)
                    };
                    assert_eq!(k, expected);
                }
            }
        }
    }
}

// A metadata transaction may discard a complete catalogue only after verifying
// every record, or every identity from a previous complete verification. The
// inventory limit is distinct from the much smaller recall-frame limit.
// An indexed million-entry tree may contain more than 16k leaves.
// 32768 packed identities occupy at most 2.25 MiB in the host.
const CATALOGUE_PAGES: u32 = 32_768;

#[unsafe(no_mangle)]
pub extern "C" fn catalogue_pages() -> u32 {
    CATALOGUE_PAGES
}
#[unsafe(no_mangle)]
pub extern "C" fn catalogue_mode(format: u32, count: f64, shadow: u32, purpose: u32) -> u32 {
    if format != 6
        || shadow != 0
        || valid_sequence(count, count) == 0
        || !(32_768.0..=2_097_152.0).contains(&count)
    {
        return 0;
    }
    match purpose {
        1 | 2 => 2, // stale audit sweep and backlog update do not consult entries
        0 | 3 => 1, // remember a fully validated inventory
        _ => 0,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn complete_catalogue(total: u32, verified: u32) -> u32 {
    u32::from(total > 0 && total <= CATALOGUE_PAGES && verified == total)
}
// No sorting order is exposed to callers by this check. Compare all 96 id
// bits and all 53 sequence bits, not a hash of either. The caller uses a
// short-lived instance so a large validation cannot enlarge the reader heap.
pub fn catalogue_check(words: &mut [u32]) -> Option<Vec<u32>> {
    let (count, rest) = words.split_first_mut()?;
    let n = *count as usize;
    if n == 0 || n > 2_097_152 || rest.len() != n * 5 {
        return Some(vec![0]);
    }
    let (raw_ids, raw_order) = rest.split_at_mut(3 * n);
    let ids = raw_ids.as_chunks_mut::<3>().0;
    let order = raw_order.as_chunks_mut::<2>().0;
    if !order.iter().all(|pair| pair[1] <= 0x1f_ffff) {
        return Some(vec![0]);
    }
    ids.sort_unstable();
    order.sort_unstable();
    let valid = ids.windows(2).all(|s| s[0] != s[1]) && order.windows(2).all(|s| s[0] != s[1]);
    Some(vec![valid as u32])
}

#[cfg(test)]
mod maintenance_tests {
    use super::*;

    #[test]
    fn never_approve_an_ambiguous_order() {
        let mut valid = [2, 0, 1, 1, 0, 1, 2, 7, 0, 7, 1];
        assert_eq!(catalogue_check(&mut valid), Some(vec![1]));
        for mut broken in [
            [2, 0, 1, 1, 0, 1, 1, 7, 0, 7, 1],
            [2, 0, 1, 1, 0, 1, 2, 7, 1, 7, 1],
            [2, 0, 1, 1, 0, 1, 2, 7, 0, 7, 0x20_0000],
            [3, 0, 1, 1, 0, 1, 2, 7, 0, 7, 1],
        ] {
            assert_eq!(catalogue_check(&mut broken), Some(vec![0]));
        }
        assert!(catalogue_check(&mut []).is_none());
    }
    #[test]
    fn only_bounded_current_catalogues_support_metadata_drafts() {
        for purpose in 0..=4 {
            for count in [
                32_767.,
                32_768.,
                1_000_000.,
                2_097_152.,
                2_097_153.,
                f64::NAN,
                32768.1,
            ] {
                for format in [3, 4, 5, 6] {
                    assert_eq!(catalogue_mode(format, count, 1, purpose), 0);
                    let active = format == 6 && [32_768., 1_000_000., 2_097_152.].contains(&count);
                    let expected = match purpose {
                        1 | 2 if active => 2,
                        0 | 3 if active => 1,
                        _ => 0,
                    };
                    assert_eq!(catalogue_mode(format, count, 0, purpose), expected);
                }
            }
        }
        for n in [0, 1, 512, 2048, 4352, 16384, 16385, 32768, 32769] {
            assert_eq!(
                complete_catalogue(n, n),
                (n != 0 && n <= CATALOGUE_PAGES) as u32
            );
            assert_eq!(complete_catalogue(n, n + 1), 0);
        }
    }
}

// Within a small foreground turn several observational readers inspect one
// committed state. Capturing this bounded projection confers no write rights.
#[unsafe(no_mangle)]
pub extern "C" fn observe_turn(entries: f64, manifest: u32, turn: u32) -> u32 {
    u32::from(
        (0.0..=128.0).contains(&entries)
            && entries.trunc() == entries
            && manifest <= 131_072
            && turn <= 512,
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn keep_observation(dependencies: u32, source: f64, body: u32) -> u32 {
    u32::from(
        (1..=192).contains(&dependencies) && (0.0..=524_288.0).contains(&source) && body <= 262_144,
    )
}
#[cfg(test)]
mod observation_bounds {
    use super::*;
    #[test]
    fn observational_cache_is_not_an_archive() {
        assert_eq!(observe_turn(15., 20143, 64), 1);
        assert_eq!(observe_turn(128., 131072, 512), 1);
        assert_eq!(observe_turn(129., 131072, 512), 0);
        assert_eq!(observe_turn(128., 131073, 512), 0);
        assert_eq!(observe_turn(128., 131072, 513), 0);
        assert_eq!(observe_turn(f64::NAN, 1, 1), 0);
        assert_eq!(keep_observation(192, 524288., 262144), 1);
        assert_eq!(keep_observation(193, 524288., 262144), 0);
        assert_eq!(keep_observation(0, 1., 1), 0);
        assert_eq!(keep_observation(192, 524289., 262144), 0);
        assert_eq!(keep_observation(192, 524288., 262145), 0);
    }
}
