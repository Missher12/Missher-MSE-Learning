//! Independent oracle for the opt-in experiment. Only categorical IDs and
//! numeric observations cross the boundary. Do not call the planner here.
use crate::{Input, number};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug)]
struct Vote {
    id: u32,
    group: u32,
    action: u32,
    result: u32,
    measured: Option<f64>,
    veto: bool,
}
#[derive(Default)]
struct Grouped {
    unique: Vec<Vote>,
    duplicates: u32,
    conflicts: u32,
    vetos: BTreeSet<(u32, u32)>,
}

fn read_votes(c: &mut Input, feedback: bool) -> Option<Grouped> {
    let mut ledger = Grouped::default();
    let mut by_id: BTreeMap<u32, Vec<Vote>> = BTreeMap::new();
    for _ in 0..c.next()? {
        let id = c.next()?;
        let group = c.next()?;
        let action = c.next()?;
        let reported = c.next()?;
        let verified = c.next()?;
        let cost = number(c.next()?, c.next()?);
        let v = Vote {
            id,
            group,
            action,
            result: if feedback && verified == 0 {
                2
            } else {
                reported
            },
            measured: (cost <= 9007199254740991).then_some(cost as f64),
            veto: feedback && verified == 1 && reported == 3,
        };
        if v.veto {
            ledger.vetos.insert((group, action));
        }
        by_id.entry(v.id).or_default().push(v)
    }
    for rows in by_id.into_values() {
        ledger.duplicates += (rows.len() - 1) as u32;
        let mut value = rows[0].clone();
        if rows
            .iter()
            .any(|x| (x.group, x.action, x.result) != (value.group, value.action, value.result))
        {
            ledger.conflicts += 1;
            continue;
        }
        if rows.iter().any(|x| x.measured != value.measured) {
            value.measured = None
        }
        ledger.unique.push(value)
    }
    Some(ledger)
}
fn real(c: &mut Input) -> Option<f64> {
    Some(f64::from_bits(number(c.next()?, c.next()?)))
}
fn round(x: f64) -> f64 {
    (x * 1_000_000.).round() / 1_000_000.
}
fn tally(v: &[Vote], g: u32, action: Option<u32>) -> [u32; 4] {
    let mut counts = [0; 4];
    for x in v
        .iter()
        .filter(|x| x.group == g && action.is_none_or(|a| a == x.action))
    {
        if let Some(n) = counts.get_mut(x.result as usize) {
            *n += 1
        }
    }
    counts
}
fn mark(out: &mut Vec<u32>, issue: u32) {
    if !out.contains(&issue) {
        out.push(issue)
    }
}

pub fn oracle(words: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(words);
    let mode = c.next()?;
    let obs = read_votes(&mut c, false)?;
    let feedback = read_votes(&mut c, true)?;
    let mut issues = vec![];
    for expected in [
        obs.unique.len() as u32,
        feedback.unique.len() as u32,
        obs.duplicates + feedback.duplicates,
        obs.conflicts + feedback.conflicts,
    ] {
        if c.next()? != expected {
            mark(&mut issues, 0)
        }
    }
    let mut winner = None;
    let mut high = -1.;
    for g in 0..c.next()? {
        let numbers = tally(&obs.unique, g, None);
        let detail = [c.next()?, c.next()?, c.next()?, c.next()?];
        if obs.unique.iter().any(|v| v.group == g) && numbers != detail {
            mark(&mut issues, 1)
        }
        let [gaps, failed, ok, _] = numbers;
        for _ in 0..c.next()? {
            let a = c.next()?;
            if c.next()? == 0 {
                mark(&mut issues, 2);
                continue;
            }
            let veto = feedback.vetos.contains(&(g, a));
            if c.next()? != veto as u32 {
                mark(&mut issues, 3)
            }
            let counts = tally(&feedback.unique, g, Some(a));
            for expected in counts {
                if c.next()? != expected {
                    mark(&mut issues, 4)
                }
            }
            let (mut missing, mut measured, mut confirmed, mut priced, mut subtotal, mut total) =
                (0, 0, 0, 0, 0., 0.);
            for row in feedback
                .unique
                .iter()
                .filter(|v| v.group == g && v.action == a)
            {
                if row.result != 2 {
                    confirmed += 1
                }
                match row.measured {
                    None => missing += 1,
                    Some(v) => {
                        measured += 1;
                        total += v;
                        if row.result != 2 {
                            priced += 1;
                            subtotal += v
                        }
                    }
                }
            }
            let actual_missing = c.next()?;
            let actual_cost = real(&mut c)?;
            if missing != actual_missing || actual_cost != if measured == 0 { -1. } else { total } {
                mark(&mut issues, 5)
            }
            let discount = if confirmed > 0 && priced == confirmed {
                (subtotal / (50_000. * confirmed as f64)).min(0.2)
            } else {
                0.
            };
            let weight = if veto {
                0.
            } else if mode == 0 {
                round((1. + counts[0] as f64) / (1. + confirmed as f64 / 2.) * (1. - discount))
            } else {
                1.
            };
            if real(&mut c)? != weight {
                mark(&mut issues, 6)
            }
            if gaps != 0 && !veto && mode != 2 {
                let score = round(
                    (gaps as f64 * (1. + gaps as f64) / (gaps + failed + ok + 2) as f64) * weight,
                );
                if score > high {
                    winner = Some((g, a));
                    high = score
                }
            }
        }
    }
    let proposed = c.next()?;
    let coordinates = (c.next()?, c.next()?);
    let score = real(&mut c)?;
    let valid = match winner {
        None => proposed == 0,
        Some(id) => proposed == 1 && coordinates == id && high == score,
    };
    if !valid {
        issues.push(7)
    }
    c.0.is_empty().then_some(issues)
}

// Retain the first twelve anchors. Walk backwards and require the replacement
// to cover every feature without another witness. Ties keep the earlier row.
pub fn revise(words: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(words);
    let n = c.next()? as usize;
    let mut pool = vec![];
    let mut counts = BTreeMap::<u32, i32>::new();
    let mut seen = BTreeSet::new();
    for i in 0..c.next()? as usize {
        let id = c.next()?;
        let values = c.block()?;
        pool.push((id, values));
        if i < n {
            seen.insert(id);
            for x in values {
                *counts.entry(*x).or_default() += 1
            }
        }
    }
    if n > pool.len() || !c.0.is_empty() {
        return None;
    }
    let mut out = (0..n as u32).collect::<Vec<_>>();
    for i in (12..n).rev() {
        let old = pool[i].1;
        for x in old {
            *counts.get_mut(x)? -= 1
        }
        let uncovered = |x: &&u32| counts.get(*x).copied().unwrap_or(0) == 0;
        let needed = old.iter().filter(uncovered).collect::<Vec<_>>();
        let mut high = needed.len();
        for (j, (id, obs)) in pool.iter().enumerate().skip(n) {
            if seen.contains(id) || !needed.iter().all(|v| obs.contains(v)) {
                continue;
            }
            let gain = obs.iter().filter(uncovered).count();
            if gain > high {
                high = gain;
                out[i] = j as u32
            }
        }
        let (id, values) = pool[out[i] as usize];
        seen.insert(id);
        for x in values {
            *counts.entry(*x).or_default() += 1
        }
    }
    Some(out)
}
#[unsafe(no_mangle)]
pub extern "C" fn study_verdict(lost: u32, gained: u32, open: u32) -> u32 {
    if lost != 0 {
        0
    } else if gained == 0 {
        1
    } else if open != 0 {
        2
    } else {
        3
    }
}

// Only I/O, worker launch and progress callbacks happen outside this
// driver. Search must never resume unverified prior work.
#[repr(i32)]
enum Job {
    Status = 1,
    Verify,
    Undo,
    Redo,
    Replay,
    Search,
    Finish,
    Preflight,
}
#[unsafe(no_mangle)]
pub extern "C" fn schedule(
    command: u32,
    stage: u32,
    changed: u32,
    active: u32,
    suspended: u32,
    remaining: u32,
    stopped: u32,
    completed: u32,
) -> i32 {
    use Job::*;
    if command > 5 {
        return -1;
    }
    if command == 0 {
        return Status as i32;
    }
    if changed != 0 {
        return -2;
    }
    if stage == 0 {
        return Preflight as i32;
    }
    let job = match command {
        3 => Verify,
        4 if active == 0 => return -3,
        4 => Undo,
        5 if suspended == 0 => return -3,
        5 if remaining < active.saturating_add(2) => return -4,
        5 => Redo,
        _ if stopped != 0 => Finish,
        _ if stage == Preflight as u32 && active != 0 => Replay,
        _ if completed < if command == 1 { 8 } else { 1 } => Search,
        _ => Finish,
    };
    job as i32
}
#[unsafe(no_mangle)]
pub extern "C" fn research_cycle(stage: u32, eligible: u32, approved: u32) -> u32 {
    match stage {
        0 => 1,
        1 | 2 if eligible > 0 => 3,
        1 => 2,
        2 => 4,
        3 if approved != 0 => 5,
        _ => 6,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn assess_candidate(duplicate: u32, gain: u32, relation: u32) -> u32 {
    if duplicate != 0 {
        0
    } else if gain == 0 {
        1
    } else if relation == 0 {
        2
    } else {
        3
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn search_delta(source: u32, len: u32, same_op: u32) -> u32 {
    u32::from(len > 0 && (source != 2 || len == 2) && (source != 3 || same_op != 0))
}
#[unsafe(no_mangle)]
pub extern "C" fn search_budget(used: u32) -> u32 {
    u32::from(used <= 5520)
}
#[unsafe(no_mangle)]
pub extern "C" fn paired_witness(treatment: u32, control: u32, base: u32) -> u32 {
    u32::from(treatment != 0 && control == 0 && base == 0)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_replacement_for_unique_witness() {
        let mut v = vec![13, 15];
        for i in 0..13 {
            v.extend([i, 1, i])
        }
        v.extend([13, 3, 2, 32, 33, 14, 2, 12, 32]);
        assert_eq!(revise(&v).unwrap()[12], 14);
    }
    #[test]
    fn verify_before_resume() {
        assert_eq!(schedule(1, 0, 0, 1, 0, 1, 0, 0), 8);
        assert_eq!(schedule(1, 8, 0, 1, 0, 1, 0, 0), 5);
        assert_eq!(schedule(1, 5, 0, 1, 0, 1, 0, 0), 6);
        assert_eq!(schedule(1, 6, 0, 1, 0, 1, 0, 8), 7);
        assert_eq!(schedule(2, 6, 0, 1, 0, 1, 0, 1), 7);
        assert_eq!(schedule(5, 8, 0, 4, 1, 5, 0, 0), -4);
        assert_eq!(schedule(5, 8, 0, 4, 1, 6, 0, 0), 4);
        assert_eq!(schedule(2, 8, 1, 4, 1, 6, 0, 0), -2);
    }
    #[test]
    fn contradictory_evidence_is_not_a_vote() {
        let data = [2, 0, 1, 1, 0, 1, 4, 0, 0, 1, 1, 3, 1, 4, 0];
        let v = read_votes(&mut Input(&data), true).unwrap();
        assert_eq!(v.conflicts, 1);
        assert_eq!(v.duplicates, 1);
        assert!(v.unique.is_empty());
        assert!(v.vetos.contains(&(1, 1)));
    }
    #[test]
    fn no_rewrite_after_holdout() {
        assert_eq!(research_cycle(1, 0, 0), 2);
        assert_eq!(research_cycle(2, 0, 0), 4);
        assert_eq!(research_cycle(3, 1, 0), 6);
        assert_eq!(study_verdict(1, 100, 0), 0);
    }
}

// Replay ties must keep their historical JS order. The host supplies the
// exact platform log2 table (indices 0..24). All selection, matching and
// priorities, including the exploration schedule, are local to this kernel.
const PAIRS: usize = 24;
#[unsafe(no_mangle)]
pub extern "C" fn pair_count(available: u32) -> u32 {
    available.min(PAIRS as u32)
}
#[unsafe(no_mangle)]
pub extern "C" fn can_manage(active: u32, suspended: u32, remaining: u32) -> u32 {
    u32::from(schedule(4, 8, 0, active, suspended, remaining, 0, 0) > 0)
        | (u32::from(schedule(5, 8, 0, active, suspended, remaining, 0, 0) > 0) << 1)
}
#[unsafe(no_mangle)]
pub extern "C" fn journal_proof(
    approved: u32,
    ok: u32,
    passes: u32,
    parent: u32,
    ablated: u32,
    cuts: u32,
    edits: u32,
    redundant: u32,
) -> u32 {
    u32::from(
        approved != 0
            && ok != 0
            && passes == 5
            && (parent == 0 || ablated == 0)
            && cuts == 5 * edits
            && redundant == 0,
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn search_effect(
    parent_alone: u32,
    substantive: u32,
    excluded: u32,
    seen: u32,
) -> u32 {
    u32::from(parent_alone == 0 && substantive != 0 && excluded == 0 && seen == 0)
}
#[unsafe(no_mangle)]
pub extern "C" fn intervention_effect(
    trigger: u32,
    control: u32,
    duplicate: u32,
    additional: u32,
    missing: u32,
) -> u32 {
    let stable = trigger != 0 && control == 0;
    u32::from(stable)
        | (u32::from(duplicate == 0) << 1)
        | (u32::from(!stable || additional > 0 || missing > 0) << 2)
}
pub fn infer_pairs(words: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(words);
    let n = c.next()? as usize;
    if n > PAIRS {
        return None;
    }
    let log = (0..=n).map(|_| real(&mut c)).collect::<Option<Vec<_>>>()?;
    if c.0.len() != n * 6 {
        return None;
    }
    let rows: Vec<_> = c.0.chunks_exact(6).collect();
    let mut seen = BTreeSet::new();
    let mut rules = vec![];
    for row in rows.iter().filter(|r| r[0] != 0) {
        for i in 1..=5 {
            for j in i..=5 {
                let (a, b) = (row[i], row[j]);
                if !seen.insert((a, b)) {
                    continue;
                }
                let mut neighbors = 0usize;
                let mut mask = 0u32;
                for (k, r) in rows.iter().enumerate() {
                    if r[1..].contains(&a) && r[1..].contains(&b) {
                        neighbors += 1;
                        if r[0] != 0 {
                            mask |= 1 << k
                        }
                    }
                }
                let hits = mask.count_ones() as usize;
                if hits * 2 <= neighbors || neighbors == n {
                    continue;
                }
                let merit = (hits + 1) as f64 / (neighbors + 2) as f64 * log[hits]
                    / if i == j {
                        1.0
                    } else {
                        std::f64::consts::SQRT_2
                    };
                if !merit.is_finite() {
                    return None;
                }
                rules.push((a, b, hits, neighbors, mask, merit));
            }
        }
    }
    rules.sort_by(|a, b| b.5.total_cmp(&a.5));
    let mut out = vec![];
    let mut covered = 0;
    for (a, b, hits, tried, mask, merit) in rules {
        if mask & !covered == 0 {
            continue;
        }
        covered |= mask;
        out.extend([a, b, hits as u32, tried as u32]);
        out.extend(crate::pair(merit.to_bits()));
        if out.len() == 6 * 6 {
            break;
        }
    }
    Some(out)
}
// Each candidate carries a shape ordinal and five term ordinals. Reuse
// and freshly inferred selectors are applied independently, in input order.
pub fn select_pair(words: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(words);
    let trial = c.next()?;
    if trial >= PAIRS as u32 {
        return None;
    }
    let mut read_rules = || {
        let mut rules = vec![];
        for _ in 0..c.next()? {
            let x = real(&mut c)?;
            if !x.is_finite() {
                return None;
            }
            rules.push((x, c.block()?))
        }
        Some(rules)
    };
    let prior = read_rules()?;
    let learned = read_rules()?;
    let used = c.block()?;
    if used.len() != trial as usize || c.0.len() % 7 != 0 {
        return None;
    }
    let mut shapes = BTreeMap::new();
    for &i in used {
        let shape = *c.0.get(i as usize * 7)?;
        *shapes.entry(shape).or_insert(0u32) += 1;
    }
    let mut best = f64::NEG_INFINITY;
    let mut rank = u32::MAX;
    let mut choice = None;
    for (i, item) in c.0.chunks_exact(7).enumerate() {
        let id = i as u32;
        if used.contains(&id) {
            continue;
        }
        let attempts = shapes.get(&item[0]).copied().unwrap_or(0);
        let sum = |rules: &[(f64, &[u32])]| {
            rules
                .iter()
                .filter(|r| r.1.iter().all(|k| item[2..].contains(k)))
                .fold(0.0, |s, r| s + r.0)
        };
        let inherited = sum(&prior);
        let predict = if trial % 4 == 0 {
            0.0
        } else {
            2.0 * sum(&learned) + inherited.min(3.0)
        };
        let score = ((if item[1] != 0 { 1.8 } else { 1.0 }) + predict) / (attempts + 1) as f64;
        let r = (id + 1).wrapping_mul(0x9e3779b1);
        if score > best || (score == best && r < rank) {
            best = score;
            rank = r;
            choice = Some(vec![id, u32::from(inherited > 0.0)])
        }
    }
    choice
}
#[cfg(test)]
mod pair_tests {
    use super::*;
    #[test]
    fn budget_and_no_duplicate_draw() {
        assert_eq!(pair_count(25), 24);
        assert_eq!(
            select_pair(&[0, 0, 0, 0, 2, 0, 1, 2, 3, 4, 5, 4, 1, 6, 7, 8, 9, 10]),
            Some(vec![1, 0])
        );
        assert_eq!(
            select_pair(&[1, 0, 0, 1, 1, 2, 0, 1, 2, 3, 4, 5, 4, 1, 6, 7, 8, 9, 10]),
            Some(vec![0, 0])
        );
        assert_eq!(select_pair(&[1, 0, 0, 0]), None);
        assert_eq!(can_manage(2, 1, 3), 1);
        assert_eq!(can_manage(2, 1, 4), 3);
    }
}

// Non-interactive verification must not advance a manual run. Two independent
// cursors (plain and cold) are bound to the journal head of the active worker.
#[unsafe(no_mangle)]
pub extern "C" fn budget_command(action: i32, same_head: u32) -> u32 {
    let cold = matches!(action, 2 | 3);
    let advance = matches!(action, 0 | 2);
    u32::from(cold) | (u32::from(advance) << 1) | (u32::from(advance && same_head != 0) << 2)
}
#[unsafe(no_mangle)]
pub extern "C" fn budget_receipt(
    flags: u32,
    methods: u32,
    spent: u32,
    observed: u32,
    reviews: u32,
    diagnostics: u32,
    index: u32,
    example: u32,
    warm: u32,
    confirmed: u32,
    first: u32,
) -> u32 {
    let cold = flags & 1 != 0;
    let extra = if cold { diagnostics } else { 0 };
    if spent != 48
        || observed > 48
        || reviews > 48
        || extra > 48
        || observed + reviews + extra != 48
        || !(1..=methods.max(1)).contains(&index)
        || example != u32::from(methods == 0)
        || warm != u32::from(!cold)
    {
        return 0;
    }
    let start = if cold { 40 } else { 34 };
    match confirmed {
        0 if first == 0 => (),
        1 if (start..=48).contains(&first) && first % 2 == 0 => (),
        _ => return 0,
    }
    if flags & 2 != 0 && example == 0 { 2 } else { 1 }
}
#[cfg(test)]
mod receipts {
    use super::*;
    #[test]
    fn every_screen_and_review_counts() {
        for mode in 0..4 {
            let flags = budget_command(mode, 1);
            let cold = flags & 1 == 1;
            let begin = if cold { 40 } else { 34 };
            assert_eq!(flags & 4 != 0, mode % 2 == 0);
            for cost in 0..=49 {
                let valid =
                    budget_receipt(flags, 1, 48, 10, cost, 0, 1, 0, (!cold) as u32, 1, begin);
                assert_eq!(valid > 0, cost == 38);
                assert_eq!(valid == 2, cost == 38 && mode % 2 == 0);
            }
            assert_eq!(
                budget_receipt(flags, 1, 48, 10, 38, 0, 1, 0, (!cold) as u32, 1, begin - 2),
                0
            );
            assert_eq!(
                budget_receipt(flags, 0, 48, 10, 38, 0, 1, 1, (!cold) as u32, 0, 0),
                1
            );
        }
    }
}
