//! Search and falsification over bounded, synthetic observations. This module
//! only sees numbered coordinates. It cannot inspect a session or open a file.
use super::Input;

/// Return a new pair of positions, preserving all protected and inherited
/// controls. A shared but still mutable control cannot be counted as protected.
pub fn slots(v: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(v);
    let duplicate = c.next()?;
    let shared = c.next()?;
    let choices = c.block()?;
    let mut vacant = choices.iter().copied().filter(|i| !c.0.contains(i));
    if duplicate != 0 || (shared != u32::MAX && vacant.clone().any(|i| i == shared)) {
        return Some(vec![]);
    }
    let Some(slot) = vacant.next() else {
        return Some(vec![]);
    };
    if shared != u32::MAX {
        return Some(vec![slot]);
    }
    Some(match vacant.next() {
        Some(other) => vec![slot, other],
        None => vec![],
    })
}

/// Atom flags: unseen, differs from the base, differs without parent.
/// Combinations use the host's stable fact-key order as the final tie break.
pub fn contrasts(v: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(v);
    let history = c.next()? != 0;
    let features = c.block()?;
    if features.len() != 13 || c.0.len() != 78 {
        return None;
    }
    let mut candidates = Vec::new();
    for (i, &a) in features.iter().enumerate() {
        for (j, &b) in features.iter().enumerate().skip(i + 1) {
            if c.next()? != 0 || (a | b) & 6 != 6 || (history && i != 0) {
                continue;
            }
            let value = 8 * ((a & 1) + (b & 1)) + ((a >> 1) & 1) + ((b >> 1) & 1);
            candidates.push((std::cmp::Reverse(value), i as u32, j as u32))
        }
    }
    candidates.sort_unstable();
    Some(
        candidates
            .into_iter()
            .take(if history { 8 } else { 2 })
            .flat_map(|(_, i, j)| [i, j])
            .collect(),
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn novelty(atoms: u32, pairs: u32) -> u32 {
    atoms * 30 + pairs
}
#[unsafe(no_mangle)]
pub extern "C" fn proposal_score(
    gain: u32,
    changed: u32,
    parent: u32,
    origin: u32,
    edits: i32,
) -> i32 {
    if origin == 3 {
        return changed as i32 * 10 - edits;
    }
    (gain
        + changed
        + if parent != 0 { 8 } else { 0 }
        + match origin {
            1 => 4,
            2 => 8,
            _ => 0,
        }) as i32
}

/// One-minimality after a non-monotone change. A descending pass tries every
/// deletion. A surviving deletion on the ascending pass restarts the search.
#[unsafe(no_mangle)]
pub extern "C" fn cut_step(length: i32, state: i32, removed: u32, relational: u32) -> i32 {
    if length <= 0 {
        return 0;
    }
    match state {
        0 => -length,
        i if i < -1 => i + 1,
        -1 if relational == 0 => 1,
        -1 if removed != 0 => -length,
        -1 => 0,
        _ if removed != 0 => -length,
        i if i < length => i + 1,
        _ => 0,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn relation_valid(passed: u32, redundant: u32, parent: u32, ablated: u32) -> u32 {
    u32::from(passed == 5 && redundant == 0 && (parent == 0 || ablated == 0))
}
#[unsafe(no_mangle)]
pub extern "C" fn certificate(relation: u32, practice: u32, transfer: u32) -> u32 {
    u32::from((relation, practice, transfer) == (1, 1, 1))
}
/// Sort by gain, novelty, edit count and lexical ordinal. Deduplicate only
/// *after* the best representative of each comparison is known.
pub fn shortlist(v: &[u32]) -> Option<Vec<u32>> {
    let (&limit, data) = v.split_first()?;
    if data.len() % 5 != 0 {
        return None;
    }
    let mut items = data.chunks_exact(5).enumerate().collect::<Vec<_>>();
    items.sort_by_key(|(_, x)| {
        (
            std::cmp::Reverse(x[0]),
            std::cmp::Reverse(x[1] as i32),
            x[2],
            x[3],
        )
    });
    let mut used = vec![false; items.len()];
    let mut winners = Vec::new();
    for (i, item) in items {
        if winners.len() >= limit as usize {
            break;
        }
        let mark = used.get_mut(item[4] as usize)?;
        if !*mark {
            winners.push(i as u32);
            *mark = true
        }
    }
    Some(winners)
}

// Independent judge. Record indices and literal labels travel back to the
// host for tests. The proposal generator receives no oracle outcomes.
// A perturbation specifies both the reported fault and the edits the
// adapter should replay on the caller-owned rows. Keep labels and the
// row operation independent. The grade oracle never sees these edits.
pub fn replay_edits(v: &[u32]) -> Option<Vec<u32>> {
    let rows = perturb(v)?;
    let mut at = 0;
    let mut out = Vec::with_capacity(rows.len() + 16);
    while at < rows.len() {
        let tag = rows[at];
        let operation = match tag {
            0..=6 => 0,           // select feedback by source index
            7 | 8 | 12..=15 => 1, // select observations by source index
            9 => 2,               // overwrite verification at the supplied indices
            10 => 3,              // overwrite every verification
            11 => 4,              // default absent cost, preserving observed values
            _ => return None,
        };
        let end = at + 2 + rows[at + 1] as usize;
        out.push(operation);
        out.extend_from_slice(&rows[at..end]);
        at = end;
    }
    Some(out)
}
pub fn perturb(v: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(v);
    let f = c.block()?;
    if f.len() % 5 != 0 || c.0.len() % 3 != 0 {
        return None;
    }
    let votes: Vec<_> = f.chunks_exact(5).collect();
    let observations: Vec<_> = c.0.chunks_exact(3).collect();
    let mut out = Vec::new();
    let mut emit = |tag: u32, ids: Vec<usize>| {
        out.extend([tag, ids.len() as u32]);
        out.extend(ids.iter().map(|i| *i as u32));
    };
    let mut seen = vec![false; votes.len() + observations.len()];
    for result in 0..3 {
        for field in 0..2 {
            seen.fill(false);
            let mut kept = vec![];
            for (i, vote) in votes.iter().enumerate() {
                if vote[4] & 1 != 0 && vote[3] == result {
                    let mark = seen.get_mut(vote[field] as usize)?;
                    if *mark {
                        continue;
                    }
                    *mark = true;
                }
                kept.push(i)
            }
            if kept.len() != votes.len() {
                emit(result * 2 + field as u32, kept)
            }
        }
    }
    for (k, rows) in [&votes, &observations].into_iter().enumerate() {
        let mut index = vec![None; seen.len()];
        let mut last = vec![];
        for (i, row) in rows.iter().enumerate() {
            let slot = index.get_mut(row[0] as usize)?;
            if let Some(j) = *slot {
                last[j] = i
            } else {
                *slot = Some(last.len());
                last.push(i)
            }
        }
        if last.len() != rows.len() {
            emit(6 + k as u32, last)
        }
    }
    let mut adverse = Vec::new();
    let mut targets = vec![false; seen.len()];
    let mut first = vec![None; seen.len()];
    seen.fill(false);
    for (i, r) in votes.iter().enumerate() {
        let id = r[0] as usize;
        let role = first.get_mut(id)?;
        if role.is_some_and(|a| a != r[1]) {
            seen[id] = true
        }
        *role = Some(r[1]);
        if r[3] == 2 && r[4] & 1 != 0 {
            adverse.push(i);
            *targets.get_mut(r[2] as usize)? = true;
        }
    }
    if !adverse.is_empty() {
        let mut retained = Vec::new();
        for (i, r) in observations.iter().enumerate() {
            if *targets.get(r[1] as usize)? {
                retained.push(i)
            }
        }
        if retained.len() < observations.len() {
            emit(8, retained)
        }
        adverse.retain(|&i| seen[votes[i][0] as usize]);
        if !adverse.is_empty() {
            emit(9, adverse)
        }
    }
    if votes.iter().any(|r| r[4] & 1 == 0) {
        emit(10, vec![])
    }
    if votes.iter().any(|r| r[4] & 2 != 0) {
        emit(11, vec![])
    }
    for kind in 0..4 {
        let mut found = false;
        let mut kept = vec![];
        for (i, row) in observations.iter().enumerate() {
            if row[2] == kind {
                if found {
                    continue;
                }
                found = true;
            }
            kept.push(i)
        }
        if kept.len() < observations.len() {
            emit(12 + kind, kept)
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn protected_or_occupied_control_only() {
        assert_eq!(slots(&[0, 5, 2, 5, 7]).unwrap(), vec![]);
        assert_eq!(slots(&[0, 5, 2, 5, 7, 5]).unwrap(), vec![7]);
        assert_eq!(slots(&[0, u32::MAX, 2, 5, 7]).unwrap(), vec![5, 7]);
        assert!(slots(&[0, u32::MAX, 1, 5]).unwrap().is_empty());
        assert!(slots(&[1, 1, 2, 5, 7]).unwrap().is_empty());
    }
    #[test]
    fn failed_transfer_or_unnecessary_edit_denies_credit() {
        for x in 0..8 {
            assert_eq!(certificate(x & 1, x >> 1 & 1, x >> 2), u32::from(x == 7))
        }
        assert_eq!(relation_valid(5, 0, 1, 1), 0);
        assert_eq!(relation_valid(5, 1, 0, 0), 0);
        assert_eq!(relation_valid(5, 0, 0, 1), 1);
        assert_eq!(cut_step(3, 2, 1, 0), -3);
    }
    #[test]
    fn remove_duplicate_only_after_its_projection_is_verified() {
        let input = [10, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
        assert_eq!(perturb(&input).unwrap(), vec![0, 1, 0, 1, 1, 0, 6, 1, 1]);
        assert!(perturb(&[5, 9, 3, 1, 1, 1]).is_none());
    }
    #[test]
    fn shortlist_selects_before_deduplication() {
        assert_eq!(
            shortlist(&[3, 0, 4, 2, 1, 0, 0, 5, 2, 2, 0, 0, 4, 1, 0, 1]).unwrap(),
            [1, 2]
        );
    }
}
