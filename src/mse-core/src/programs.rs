//! Data-only experiment language. The IR contains integer coordinates,
//! never method text, dynamic expressions, a file name or an executable.
use crate::Input;
const END: u32 = u32::MAX;
const EDIT_LIMIT: usize = 16;
const DEPTH: usize = 6;
const CAPACITY: u32 = 6;
const WIDTH: [u32; 9] = [2, 4, 4, 4, 2, 4, 2, 7, 3];
pub(crate) fn valid(coord: u32, value: u32) -> bool {
    let field = (coord / 4) as usize;
    WIDTH.get(field).is_some_and(|&n| value < n) && (field != 8 || coord == 32)
}
pub fn edits(v: &[u32]) -> Option<Vec<u32>> {
    if v.len() % 2 != 0 || v.len() > 2 * EDIT_LIMIT {
        return None;
    }
    let mut out = vec![];
    for edit in v.chunks_exact(2) {
        let (k, value) = (edit[0], edit[1]);
        if !valid(k, value) {
            return None;
        }
        let f = k / 4;
        out.extend([
            if f < 3 {
                0
            } else if f < 8 {
                1
            } else {
                2
            },
            k % 4,
            f,
            value,
        ])
    }
    Some(out)
}
pub fn primitives(v: &[u32]) -> Option<Vec<u32>> {
    if v.len() != 33 {
        return None;
    }
    let mut out = vec![];
    for (from, to, rows) in [(0, 3, 4), (3, 8, 4), (8, 9, 1)] {
        for row in 0..rows {
            for field in from..to {
                let k = field * 4 + row;
                for choice in 0..WIDTH[field] {
                    if v[k] != choice {
                        out.extend([k as u32, choice])
                    }
                }
            }
        }
    }
    Some(out)
}
struct Program<'a> {
    parent: u32,
    cut: usize,
    coords: &'a [u32],
    verified: bool,
}
/// Follow ancestry from the candidate. Return root-first code order and
/// the exact coordinate offsets of the inherited and ablated portions.
pub fn compile(v: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(v);
    let mut programs = vec![];
    while !c.0.is_empty() {
        programs.push(Program {
            parent: c.next()?,
            cut: c.next()? as usize,
            verified: c.next()? == 1,
            coords: c.block()?,
        });
    }
    let mut chain = vec![];
    let mut occupied = 0u64;
    let mut index = 0;
    loop {
        let p = programs.get(index as usize)?;
        if chain.len() >= DEPTH
            || chain.contains(&index)
            || !p.verified
            || p.cut >= p.coords.len()
            || p.coords.len() > EDIT_LIMIT
        {
            return None;
        }
        for &k in p.coords {
            if k > 32 || occupied & (1u64 << k) != 0 {
                return None;
            }
            occupied |= 1u64 << k;
        }
        if occupied.count_ones() as usize > EDIT_LIMIT {
            return None;
        }
        chain.push(index);
        if p.parent == END {
            break;
        }
        index = p.parent
    }
    let mut out = vec![
        chain.len() as u32,
        (occupied.count_ones() as usize - programs[0].coords.len()) as u32,
    ];
    out.extend(chain.into_iter().rev());
    for i in 0..programs[0].coords.len() {
        if i != programs[0].cut {
            out.push(i as u32)
        }
    }
    Some(out)
}

/// Build the synthesis bank in the exact historical order. Ties among
/// changed single edits are stable; only three distinct observed outcomes
/// can expand into joint experiments. Entries name indices in the host pool.
pub fn expand(v: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(v);
    let parent = c.next()? != 0;
    let room = c.next()?;
    let history = c.next()?;
    let interactions = c.next()?;
    let used = c.block()?;
    let atoms = c.block()?;
    let operators = c.block()?;
    let observed = c.0;
    if room == 0 || room > EDIT_LIMIT as u32 || observed.len() % 3 != 0 {
        return None;
    }
    let mut out = vec![];
    if !parent {
        for i in 0..history {
            out.extend([0, i, END])
        }
    }
    for i in 0..atoms.len() {
        out.extend([1, i as u32, END])
    }
    if room >= 2 {
        for i in 0..interactions {
            out.extend([2, i, END])
        }
    }
    for (i, &op) in operators.iter().enumerate() {
        if used.contains(&op) {
            continue;
        }
        out.extend([3, i as u32, END]);
        if room >= 2 {
            for (j, &k) in atoms.iter().enumerate() {
                if k % 4 == op % 4 && area(k) != area(op) {
                    out.extend([3, i as u32, j as u32])
                }
            }
        }
    }
    if parent && room >= 2 {
        let mut rows = observed.chunks_exact(3).collect::<Vec<_>>();
        rows.sort_by_key(|s| std::cmp::Reverse(s[1]));
        let mut seen = vec![];
        for r in rows {
            if seen.contains(&r[2]) {
                continue;
            }
            seen.push(r[2]);
            let coord = atoms.get(r[0] as usize)?;
            for (i, k) in atoms.iter().enumerate() {
                if k != coord {
                    out.extend([4, r[0], i as u32])
                }
            }
            if seen.len() == 3 {
                break;
            }
        }
    }
    Some(out)
}
fn area(k: u32) -> u32 {
    if k < 12 {
        0
    } else if k < 32 {
        1
    } else {
        2
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn proposal_room(used: u32, depth: u32) -> u32 {
    if depth < DEPTH as u32 {
        (EDIT_LIMIT as u32).saturating_sub(used)
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn program_slot(reuse: u32, exists: u32, allowed: u32, occupied: u32) -> u32 {
    if reuse != 0 {
        if exists != 0 { 1 } else { 0 }
    } else if allowed != 0 && occupied == 0 {
        2
    } else {
        0
    }
}
/// 1 accept, 2 exhaust, 3 stop, 4 rollback, 5 restore; 0 rejects the event.
#[unsafe(no_mangle)]
pub extern "C" fn journal_transition(
    op: u32,
    n: u32,
    stopped: u32,
    allowed: u32,
    matched: u32,
) -> u32 {
    match op {
        1 if stopped == 0 && n < CAPACITY && allowed != 0 && matched == 0 => {
            if n + 1 == CAPACITY {
                2
            } else {
                1
            }
        }
        2 if stopped == 0 && allowed != 0 => 3,
        3 if n > 0 && matched != 0 => 4,
        4 if matched != 0 => 5,
        _ => 0,
    }
}
// Reviewed journal writers in chronological order. The first digest is
// shared by the 2.0.6 and 2.0.7 release packages. An unrecognized writer
// never becomes trusted simply because the host echoed its revision.
const JOURNAL_WRITERS: [&str; 7] = [
    "bb3963af8816570a3a35aaf5112ae590894e120c184cc5c60d3bd789c83f9ea4",
    "4e3893331d1c49b28f7e2997f24e52450b81d034ef98543d153f668fb30208b4",
    "3019f94413870300a9bde68e0ff6890f06a51fc0549f271e494f8c4d41ea28ba",
    "b6124125041ecdd447b015235503f3f4018d854d439991744dec3d090402ea3a",
    "09869f86a981958ab5d47def2d5d3d53d14752474ee3fb8c6232fe57808539f4",
    "f253050c9702a2254f64f9f6f0fa8b809a421ddf77bd8c1d2de6f90709055e47",
    "f219a66cb75fed66f64452fbc675e8c00e9116c520af10bba630143840aae6cb",
];
const CURRENT_EPOCH: u32 = JOURNAL_WRITERS.len() as u32 + 1;
#[cfg(not(feature = "laboratory"))]
pub fn journal_history(v: &[u32]) -> Option<Vec<u32>> {
    let [trusted, same, digest @ ..] = v else {
        return None;
    };
    if *trusted != 1 || digest.len() != 64 {
        return Some(vec![0]);
    }
    if *same == 1 {
        return Some(vec![CURRENT_EPOCH]);
    }
    let id = JOURNAL_WRITERS
        .iter()
        .position(|h| h.bytes().map(u32::from).eq(digest.iter().copied()));
    Some(vec![id.map_or(0, |i| i as u32 + 1)])
}
#[unsafe(no_mangle)]
pub extern "C" fn journal_epoch(last: u32, next: u32) -> u32 {
    u32::from(next > 0 && next <= CURRENT_EPOCH && next >= last)
}
#[unsafe(no_mangle)]
pub extern "C" fn transfer_gain(before: f64, after: f64, gain: f64, lost: f64) -> u32 {
    u32::from(lost == 0. && gain > 0. && after - before == gain)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_invalid_edit() {
        for k in [33, 48, END] {
            assert!(edits(&[k, 0]).is_none())
        }
        assert!(edits(&[32, 3]).is_none());
        assert!(edits(&[31, 6]).is_some())
    }
    #[test]
    fn repeated_or_unverified_ancestor_rejected() {
        assert_eq!(
            compile(&[1, 0, 1, 1, 0, END, 0, 1, 1, 1]).unwrap(),
            [2, 1, 1, 0]
        );
        for parent in [0, 1, 2, 3] {
            assert!(compile(&[parent, 0, 1, 1, 0, END, 0, 1, 1, 0]).is_none())
        }
        assert!(compile(&[END, 0, 0, 1, 0]).is_none());
    }
    #[cfg(not(feature = "laboratory"))]
    #[test]
    fn journal_writers_are_pinned_and_ordered() {
        for (i, s) in JOURNAL_WRITERS.iter().enumerate() {
            let mut v = vec![1, 0];
            v.extend(s.bytes().map(u32::from));
            assert_eq!(journal_history(&v), Some(vec![i as u32 + 1]));
            v[5] += 256;
            assert_eq!(journal_history(&v), Some(vec![0]));
            v[0] = 0;
            v[1] = 1;
            assert_eq!(journal_history(&v), Some(vec![0]));
        }
    }
    #[test]
    fn journal_is_forward_only() {
        for i in 1..=CURRENT_EPOCH {
            for j in 0..=CURRENT_EPOCH + 1 {
                assert_eq!(journal_epoch(i, j), u32::from(j >= i && j <= CURRENT_EPOCH))
            }
        }
        assert_eq!(journal_transition(1, 5, 0, 1, 0), 2);
        assert_eq!(journal_transition(1, 6, 0, 1, 0), 0);
        assert_eq!(journal_transition(3, 1, 0, 0, 0), 0);
        assert_eq!(transfer_gain(5., 7., 2., 1.), 0)
    }
}
