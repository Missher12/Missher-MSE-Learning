//! A sparse read may reuse the layout of a content-addressed, authenticated
//! compact page. It never caches rows or file contents. The caller checks
//! the file identity before and after every read and verifies the whole
//! file or all the selected blocks against SHA-256. Untrusted page
//! decoding uses scan_page, which does not consult or populate this table.
use super::{ENTRY_ID_BYTES, INPUT, OUTPUT, PAGE_BYTES, PAGE_ROWS, compact, index_legacy};
use std::cell::RefCell;
const DIGEST: usize = 32;
const WANTED: usize = 3;
const SLOTS: usize = 4096;
const WAYS: usize = 32;
const WIDTH: usize = 5;
type Index = [u32; 1 + PAGE_ROWS * WIDTH];
type Request = [u8; DIGEST + WANTED * ENTRY_ID_BYTES];
type Key = [u8; DIGEST];
struct Layout {
    hash: Key,
    bytes: u32,
    depth: u32,
    first: u32,
    spans: Box<[u16]>,
    seal: Option<Box<sector::Seal>>,
}
thread_local! {
    static QUERY:RefCell<Request>=const{RefCell::new([0;DIGEST+WANTED*ENTRY_ID_BYTES])};
    static TABLE:RefCell<Vec<Option<Layout>>>=const{RefCell::new(Vec::new())};
}
#[unsafe(no_mangle)]
pub extern "C" fn sparse_ptr() -> *mut u8 {
    QUERY.with_borrow_mut(|data| data.as_mut_ptr())
}
#[unsafe(no_mangle)]
pub extern "C" fn scan_verified(size: usize, wanted: usize) -> i32 {
    if size > PAGE_BYTES || !(1..=WANTED).contains(&wanted) {
        return -1;
    }
    QUERY.with_borrow(|q| {
        INPUT.with_borrow(|page| {
            OUTPUT.with_borrow_mut(|out| {
                TABLE.with_borrow_mut(|table| {
                    let key = q.first_chunk::<DIGEST>().unwrap();
                    let keys = &q[DIGEST..DIGEST + wanted * ENTRY_ID_BYTES];
                    if table.is_empty() {
                        table.resize_with(SLOTS, || None)
                    }
                    let pos = u16::from_be_bytes([key[0], key[1]]) as usize % (SLOTS / WAYS) * WAYS;
                    in_set(&page[..size], key, keys, &mut table[pos..pos + WAYS], out)
                        .map_or(-1, |(n, hit)| n as i32 + (if hit { 256 } else { 0 }))
                })
            })
        })
    })
}
// Keep collision handling local and bounded. Never accept a short hash;
// the set number only determines which layouts to inspect. A miss or a
// non-compact page cannot accidentally promote the replaced layout.
fn in_set(
    page: &[u8],
    key: &Key,
    keys: &[u8],
    set: &mut [Option<Layout>],
    out: &mut Index,
) -> Option<(usize, bool)> {
    let pos = set
        .iter()
        .position(|s| {
            s.as_ref()
                .is_some_and(|old| old.hash == *key && old.bytes as usize == page.len())
        })
        .or_else(|| {
            set.iter()
                .rposition(|s| s.as_ref().is_none_or(|v| v.seal.is_none()))
        });
    // Small leaves need far fewer bytes to re-read. They cannot evict
    // an authenticated large page on an unrelated request.
    let pos = match pos {
        Some(i) => i,
        None if page.len() < sector::MIN => return read(page, key, keys, &mut None, out),
        None => set.len() - 1,
    };
    let result = read(page, key, keys, &mut set[pos], out)?;
    if pos != 0 && set[pos].as_ref().is_some_and(|item| item.hash == *key) {
        set[..=pos].rotate_right(1);
    }
    Some(result)
}
impl Layout {
    fn remember(hash: Key, size: usize, index: &Index, len: usize) -> Option<Self> {
        if len == 0 || len > PAGE_ROWS {
            return None;
        }
        let mut spans = Vec::with_capacity(len);
        let mut offset = index[1];
        for row in index[1..1 + len * WIDTH].chunks_exact(WIDTH) {
            if row[0] != offset {
                return None;
            }
            let end = row[1].checked_add(row[2])?;
            spans.push(u16::try_from(end.checked_sub(offset)?).ok()?);
            // Compact pages separate adjacent value and key by ],["
            offset = end.checked_add(4)?;
        }
        Some(Self {
            hash,
            bytes: size as u32,
            depth: index[0],
            first: index[1],
            spans: spans.into_boxed_slice(),
            seal: None,
        })
    }
    fn locate(&self, page: &[u8], keys: &[u8], out: &mut Index) -> Option<usize> {
        let mut offset = self.first as usize;
        let mut count = 0;
        out[0] = self.depth;
        for &span in &self.spans {
            let end = offset + span as usize;
            let id = page.get(offset..offset + ENTRY_ID_BYTES)?;
            if keys.chunks_exact(ENTRY_ID_BYTES).any(|k| k == id) {
                let sequence = offset + ENTRY_ID_BYTES + 2;
                let header = page.get(sequence..end)?;
                let digits = header.iter().take(16).position(|&b| b == b',')?;
                if digits == 0 {
                    return None;
                }
                let mut seq = 0u64;
                for &b in &header[..digits] {
                    if !b.is_ascii_digit() {
                        return None;
                    }
                    seq = seq * 10 + u64::from(b - 48)
                }
                let start = sequence + digits + 1;
                let dst = 1 + count * WIDTH;
                out[dst..dst + WIDTH].copy_from_slice(&[
                    offset as u32,
                    start as u32,
                    (end - start) as u32,
                    seq as u32,
                    (seq >> 32) as u32,
                ]);
                count += 1;
                if count * ENTRY_ID_BYTES == keys.len() {
                    break;
                }
            }
            offset = end + 4
        }
        Some(count)
    }
}
fn read(
    page: &[u8],
    key: &Key,
    keys: &[u8],
    slot: &mut Option<Layout>,
    out: &mut Index,
) -> Option<(usize, bool)> {
    if let Some(old) = slot
        && old.hash == *key
        && old.bytes as usize == page.len()
        && let Some(n) = old.locate(page, keys, out)
    {
        return Some((n, true));
    }
    let text = std::str::from_utf8(page).ok()?;
    let count = if let Some(n) = compact::scan(text, out) {
        if let Some(note) = Layout::remember(*key, page.len(), out, n) {
            *slot = Some(note)
        }
        n
    } else {
        index_legacy(text, out)?
    };
    let mut matched = 0;
    for i in 0..count {
        let j = 1 + WIDTH * i;
        let from = out[j] as usize;
        let id = page.get(from..from + ENTRY_ID_BYTES)?;
        if keys.chunks_exact(ENTRY_ID_BYTES).any(|k| k == id) {
            out.copy_within(j..j + WIDTH, 1 + matched * WIDTH);
            matched += 1
        }
    }
    Some((matched, false))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn evict_only_the_cold_layout() {
        let mut set: [Option<Layout>; WAYS] = std::array::from_fn(|_| None);
        let mut out = [0; 1 + PAGE_ROWS * WIDTH];
        let mut one = |id: usize| {
            let k = format!("mem_{id:024x}");
            let page =
                format!(r#"{{"kind":"collection-leaf","depth":3,"rows":[["{k}",{id},{{}}]]}}"#);
            let mut hash = [0; DIGEST];
            hash[31] = id as u8;
            let hit = in_set(page.as_bytes(), &hash, k.as_bytes(), &mut set, &mut out).unwrap();
            assert_eq!(hit.0, 1);
            assert_eq!(out[4], id as u32);
            hit.1
        };
        for i in 0..WAYS {
            assert!(!one(i))
        }
        assert!(one(0));
        assert!(!one(WAYS));
        assert!(one(0));
        assert!(!one(1));
    }
    #[test]
    fn reuse_exact_layout_not_colliding_slot() {
        let mut saved = None;
        let mut full = [0; 1 + PAGE_ROWS * WIDTH];
        let data = (1..=PAGE_ROWS)
            .map(|i| {
                format!(
                    r#"["mem_{i:024x}",{},{{"x":"汉字{i}","y":[0,true,{},null]}}]"#,
                    i * 1234567891usize,
                    i * 3
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        let text = format!(r#"{{"kind":"collection-leaf","depth":3,"rows":[{data}]}}"#);
        assert_eq!(compact::scan(&text, &mut full), Some(PAGE_ROWS));
        for i in 0..=PAGE_ROWS + 1 {
            let mut out = [0; 1 + PAGE_ROWS * WIDTH];
            let id = format!("mem_{i:024x}");
            let count = usize::from(i > 0 && i <= PAGE_ROWS);
            let want = id.as_bytes();
            assert_eq!(
                read(text.as_bytes(), &[0; 32], want, &mut saved, &mut out),
                Some((count, i > 0))
            );
            assert_eq!(out[0], 3);
            if count > 0 {
                assert_eq!(out[1..6], full[(i - 1) * 5 + 1..i * 5 + 1])
            }
        }
        let wanted = format!("mem_{:024x}mem_{:024x}mem_{:024x}", 254, 115, 4);
        assert_eq!(
            read(
                text.as_bytes(),
                &[0; 32],
                wanted.as_bytes(),
                &mut saved,
                &mut full
            ),
            Some((3, true))
        );
        let mut other = [0; 32];
        other[31] = 1;
        assert_eq!(
            read(
                text.as_bytes(),
                &other,
                wanted.as_bytes(),
                &mut saved,
                &mut full
            ),
            Some((3, false))
        );
        assert_eq!(
            read(
                b"not a page",
                &[2; 32],
                wanted.as_bytes(),
                &mut saved,
                &mut full
            ),
            None
        );
    }
}

// A verified compact leaf can service a subsequent request for a single
// row by authenticating one block. This table is private to a short-lived
// reader. It contains no page data. Reusing it requires the full content
// address, five file identity fields, the full SHA-256 of the returned
// block, and the complete entry ID. An ambiguous locator is only a miss.
mod sector {
    use super::*;
    const BLOCK: usize = 16 * 1024;
    pub(super) const MIN: usize = 64 * 1024;
    const BLOCKS: usize = PAGE_BYTES / BLOCK;
    type Identity = [u64; 4]; // dev, ino, mtimeNs, ctimeNs; length lives in Layout.
    pub(super) struct Seal {
        file: Identity,
        blocks: Box<[Key]>,
        hints: Box<[u16]>,
    }
    thread_local! {
        static PROOFS:RefCell<[Key; BLOCKS]>=const{RefCell::new([[0; DIGEST]; BLOCKS])};
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn sector_ptr() -> *mut u8 {
        PROOFS.with_borrow_mut(|v| v.as_mut_ptr().cast())
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn sector_bytes() -> usize {
        BLOCK
    }

    fn use_layout<R>(size: usize, f: impl FnOnce(&mut Layout, &[u8]) -> Option<R>) -> Option<R> {
        if !(MIN..=PAGE_BYTES).contains(&size) {
            return None;
        }
        QUERY.with_borrow(|q| {
            let key = q.first_chunk::<DIGEST>()?;
            let pos = u16::from_be_bytes([key[0], key[1]]) as usize % (SLOTS / WAYS) * WAYS;
            TABLE.with_borrow_mut(|table| {
                let page = table
                    .get_mut(pos..pos + WAYS)?
                    .iter_mut()
                    .flatten()
                    .find(|row| row.hash == *key && row.bytes as usize == size)?;
                f(page, &q[DIGEST..])
            })
        })
    }
    // This is only a locator. Verify the complete canonical key on the
    // checked block. Never accept a collision, prefix, or partial row.
    fn hint(id: &[u8]) -> u16 {
        id.iter()
            .fold(0u16, |s, &c| s.wrapping_mul(31).wrapping_add(u16::from(c)))
    }
    fn seal(page: &mut Layout, bytes: &[u8], file: Identity) -> Option<()> {
        if bytes.len() != page.bytes as usize || bytes.len() > PAGE_BYTES {
            return None;
        }
        let mut hints = Vec::with_capacity(page.spans.len());
        let mut at = page.first as usize;
        for &n in &page.spans {
            hints.push(hint(bytes.get(at..at + ENTRY_ID_BYTES)?));
            at += n as usize + 4;
        }
        let count = bytes.len().div_ceil(BLOCK);
        let blocks = PROOFS.with_borrow(|v| v[..count].into());
        page.seal = Some(Box::new(Seal {
            file,
            blocks,
            hints: hints.into_boxed_slice(),
        }));
        Some(())
    }

    #[unsafe(no_mangle)]
    pub extern "C" fn needs_sectors(
        size: usize,
        dev: u64,
        ino: u64,
        mtime: u64,
        ctime: u64,
    ) -> u32 {
        use_layout(size, |page, _| {
            Some(u32::from(
                page.seal
                    .as_ref()
                    .is_none_or(|s| s.file != [dev, ino, mtime, ctime]),
            ))
        })
        .unwrap_or(0)
    }
    // Called only after full read and hash verification against the
    // manifest. All digests come from that same, unmodified byte buffer.
    #[unsafe(no_mangle)]
    pub extern "C" fn seal_sectors(size: usize, dev: u64, ino: u64, mtime: u64, ctime: u64) -> u32 {
        u32::from(
            use_layout(size, |page, _| {
                INPUT.with_borrow(|bytes| seal(page, &bytes[..size], [dev, ino, mtime, ctime]))
            })
            .is_some(),
        )
    }
    fn locate(page: &Layout, id: &[u8], file: Identity) -> Option<(usize, usize)> {
        let saved = page.seal.as_ref()?;
        if saved.file != file {
            return None;
        }
        let wanted = hint(id);
        let mut at = page.first as usize;
        let mut found = None;
        for (&n, &h) in page.spans.iter().zip(saved.hints.iter()) {
            let end = at + n as usize;
            if h == wanted {
                if found.is_some() || end > page.bytes as usize {
                    return None;
                }
                found = Some((at, end))
            }
            at = end + 4;
        }
        found
    }
    // Adjacent blocks form one bounded read. A selector may ask for
    // up to three IDs. Never read a partial span or accept just a subset.
    fn plan(page: &Layout, keys: &[u8], file: Identity, out: &mut Index) -> Option<i32> {
        let mut start = BLOCKS;
        let mut stop = 0;
        let slots = keys.chunks_exact(ENTRY_ID_BYTES);
        if !(1..=WANTED).contains(&slots.len()) || !slots.remainder().is_empty() {
            return None;
        }
        let n = slots.len();
        out[0] = page.depth;
        for (index, id) in slots.enumerate() {
            let (at, end) = locate(page, id, file)?;
            start = start.min(at / BLOCK);
            stop = stop.max(end.div_ceil(BLOCK));
            let base = 1 + index * WIDTH;
            out[base] = at as u32;
            out[base + 1] = end as u32;
        }
        let count = stop.checked_sub(start)?;
        if count == 0 || count * BLOCK * 2 > page.bytes as usize {
            return None;
        }
        for part in out[1..1 + n * WIDTH].chunks_exact_mut(WIDTH) {
            part[0] -= (start * BLOCK) as u32;
            part[1] -= (start * BLOCK) as u32;
        }
        let digests = page.seal.as_ref()?.blocks.get(start..stop)?;
        PROOFS.with_borrow_mut(|v| v[..count].copy_from_slice(digests));
        Some(((start << 8) | count) as i32)
    }
    #[unsafe(no_mangle)]
    pub extern "C" fn plan_sector(
        size: usize,
        wanted: usize,
        dev: u64,
        ino: u64,
        mtime: u64,
        ctime: u64,
    ) -> i32 {
        if !(1..=WANTED).contains(&wanted) {
            return -1;
        }
        use_layout(size, |page, keys| {
            OUTPUT.with_borrow_mut(|out| {
                plan(
                    page,
                    &keys[..wanted * ENTRY_ID_BYTES],
                    [dev, ino, mtime, ctime],
                    out,
                )
            })
        })
        .unwrap_or(-1)
    }

    fn finish(bytes: &[u8], id: &[u8], part: &mut [u32]) -> Option<()> {
        let at = part[0] as usize;
        let end = part[1] as usize;
        let row = bytes.get(at..end)?;
        if row.get(..ENTRY_ID_BYTES)? != id
            || row.get(ENTRY_ID_BYTES..ENTRY_ID_BYTES + 2)? != b"\","
        {
            return None;
        }
        let head = ENTRY_ID_BYTES + 2;
        let numbers = row.get(head..)?;
        let digits = numbers.iter().take(17).position(|&b| b == b',')?;
        if digits == 0 {
            return None;
        }
        let mut seq = 0u64;
        for &b in &numbers[..digits] {
            if !b.is_ascii_digit() {
                return None;
            }
            seq = seq * 10 + u64::from(b - 48);
        }
        let start = at + head + digits + 1;
        if seq > super::super::MAX_SEQUENCE || start >= end {
            return None;
        }
        part[1..5].copy_from_slice(&[
            start as u32,
            (end - start) as u32,
            seq as u32,
            (seq >> 32) as u32,
        ]);
        Some(())
    }
    // Called only after *every* selected block matches its original
    // digest. No bytes outside the returned range enter the final scan.
    #[unsafe(no_mangle)]
    pub extern "C" fn scan_sector(length: usize, wanted: usize) -> usize {
        if length > PAGE_BYTES || !(1..=WANTED).contains(&wanted) {
            return 0;
        }
        QUERY
            .with_borrow(|q| {
                INPUT.with_borrow(|bytes| {
                    OUTPUT.with_borrow_mut(|out| {
                        for (key, part) in q[DIGEST..]
                            .chunks_exact(ENTRY_ID_BYTES)
                            .zip(out[1..].chunks_exact_mut(WIDTH))
                            .take(wanted)
                        {
                            finish(&bytes[..length], key, part)?;
                        }
                        Some(wanted)
                    })
                })
            })
            .unwrap_or(0)
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        fn input() -> (Vec<String>, String, Index, Layout) {
            let ids: Vec<_> = (0..PAGE_ROWS).map(|n| format!("mem_{n:024x}")).collect();
            let data = ids
                .iter()
                .enumerate()
                .map(|(i, id)| {
                    format!(
                        r#"["{id}",{},{{"item":"{}","seq":{i}}}]"#,
                        999_999_999_999_999u64 - i as u64,
                        "试".repeat(212)
                    )
                })
                .collect::<Vec<_>>()
                .join(",");
            let text = format!(r#"{{"kind":"collection-leaf","depth":3,"rows":[{data}]}}"#);
            let mut index = [0u32; 1 + PAGE_ROWS * WIDTH];
            assert_eq!(compact::scan(&text, &mut index), Some(PAGE_ROWS));
            let mut table = Layout::remember([32; 32], text.len(), &index, PAGE_ROWS).unwrap();
            assert!(locate(&table, ids[0].as_bytes(), [1; 4]).is_none());
            PROOFS.with_borrow_mut(|p| {
                for (idx, key) in p.iter_mut().enumerate() {
                    *key = [idx as u8; 32]
                }
            });
            seal(&mut table, text.as_bytes(), [1; 4]).unwrap();
            (ids, text, index, table)
        }
        #[test]
        fn every_accepted_range_matches_the_verified_whole_page() {
            let (ids, text, index, table) = input();
            let mut checked = 0;
            let mut crossing = 0;
            for i in 0..PAGE_ROWS {
                for n in 1..=3.min(PAGE_ROWS - i) {
                    let keys = ids[i..i + n].concat();
                    let mut out = [0; 1 + WIDTH * PAGE_ROWS];
                    let Some(region) = plan(&table, keys.as_bytes(), [1; 4], &mut out) else {
                        continue;
                    };
                    let start = (region as usize >> 8) * BLOCK;
                    let blocks = region as usize & 255;
                    PROOFS.with_borrow(|r| {
                        for (i, proof) in r[..blocks].iter().enumerate() {
                            assert_eq!(*proof, [(start / BLOCK + i) as u8; 32]);
                        }
                    });
                    let bytes = &text.as_bytes()[start..(start + blocks * BLOCK).min(text.len())];
                    for (k, row) in out[1..].chunks_exact_mut(WIDTH).take(n).enumerate() {
                        let id = ids[i + k].as_bytes();
                        let base = 1 + (i + k) * WIDTH;
                        let at = row[0] as usize;
                        let end = row[1] as usize;
                        assert!(finish(&bytes[..end - 1], id, row).is_none());
                        assert!(
                            finish(bytes, ids[(i + k + 1) % PAGE_ROWS].as_bytes(), row).is_none()
                        );
                        assert_eq!(finish(bytes, id, row), Some(()));
                        assert_eq!(at + start, index[base] as usize);
                        assert_eq!(row[1] as usize + start, index[base + 1] as usize);
                        assert_eq!(row[2..], index[base + 2..base + WIDTH]);
                    }
                    assert_eq!(out[0], index[0]);
                    checked += 1;
                    crossing += usize::from(blocks > 1);
                }
            }
            assert!(checked > 600 && crossing > 0);
        }
        #[test]
        fn sixteen_digit_sequence_requires_the_lossless_host_reader() {
            let sequence = super::super::super::MAX_SEQUENCE;
            let id = "mem_000000000000000000000001";
            let body = format!(
                r#"{{"kind":"collection-leaf","depth":3,"rows":[["{id}",{sequence},{{}}]]}}"#
            );
            let mut out = [0; 1 + WIDTH * PAGE_ROWS];
            assert!(compact::scan(&body, &mut out).is_none());
            assert!(index_legacy(&body, &mut out).is_none());
            let mut saved = None;
            assert!(
                read(
                    body.as_bytes(),
                    &[9; DIGEST],
                    id.as_bytes(),
                    &mut saved,
                    &mut out
                )
                .is_none()
            );
            assert!(saved.is_none());
        }
        #[test]
        fn changed_identity_duplicate_hint_and_partial_sets_are_never_accepted() {
            let (ids, _, _, mut table) = input();
            let mut out = [0; 1 + WIDTH * PAGE_ROWS];
            for i in 0..4 {
                let mut file = [1; 4];
                file[i] += 1;
                assert!(plan(&table, ids[0].as_bytes(), file, &mut out).is_none())
            }
            for s in [
                String::new(),
                ids[..4].concat(),
                [&ids[0], &ids[255]].map(|s| s.as_str()).concat(),
                ids[3].clone() + "a",
                format!("{}mem_ffffffffffffffffffffffff", ids[1]),
            ] {
                assert!(plan(&table, s.as_bytes(), [1; 4], &mut out).is_none());
            }
            let seal = table.seal.as_mut().unwrap();
            seal.hints[1] = seal.hints[0];
            assert!(plan(&table, ids[0].as_bytes(), [1; 4], &mut out).is_none());
            assert_eq!(scan_sector(PAGE_BYTES + 1, 1), 0);
            for invalid in [0, 4, usize::MAX] {
                assert_eq!(plan_sector(MIN, invalid, 0, 0, 0, 0), -1);
                assert_eq!(scan_sector(MIN, invalid), 0);
            }
        }
    }
}
