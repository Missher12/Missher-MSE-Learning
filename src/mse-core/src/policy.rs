//! Eligibility and evidence checks. The host classifies textual features and
//! normalizes Unicode. Independent identifiers are not model-visible.
use super::Input;
use std::collections::BTreeSet;
pub fn grounded(data: &[u32]) -> Option<Vec<u32>> {
    let mut input = Input(data);
    let instruction = input.block()?;
    let fix = input.block()?;
    let observed = input.block()?;
    let generic = input.block()?;
    if !input.0.is_empty() {
        return None;
    }
    let observed: BTreeSet<_> = observed.iter().copied().collect();
    let generic: BTreeSet<_> = generic.iter().copied().collect();
    let repair: BTreeSet<_> = fix.iter().copied().collect();
    let concrete = instruction
        .iter()
        .any(|x| observed.contains(x) && !generic.contains(x));
    let shared = instruction.iter().any(|x| repair.contains(x));
    let evidence = !repair.is_disjoint(&observed);
    Some(vec![(concrete && shared && evidence) as u32])
}
#[unsafe(no_mangle)]
pub extern "C" fn lesson_bound(valid: u32, chars: f64, bytes: f64, json: f64) -> u32 {
    if valid != 1 || chars < 8. {
        1
    } else if chars > 240. || bytes > 480. {
        2
    } else if json > 4096. {
        3
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn offer_slot(is_guard: u32, used: u32, total: u32, max: f64) -> u32 {
    if total >= 3 {
        return 0;
    }
    if is_guard == 1 {
        return (max > 0. && used == 0) as u32;
    }
    (used < 2 && !(used as f64 >= max)) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn entry_counters(
    version: f64,
    injected: f64,
    recurrences: f64,
    created: f64,
    updated: f64,
    last: f64,
) -> u32 {
    let valid = |x: f64| x >= 0. && x.trunc() == x && x <= 9007199254740991.;
    (valid(version)
        && version != 0.
        && valid(injected)
        && valid(recurrences)
        && created.is_finite()
        && updated.is_finite()
        && last.is_finite()) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn ready_target(
    exists: u32,
    retired: u32,
    lesson: u32,
    edition: u32,
    objective: u32,
    revision: u32,
) -> u32 {
    if exists == 0 {
        1
    } else if retired != 0 {
        2
    } else if lesson == 0 || edition == 0 || objective == 0 {
        4
    } else if revision != 0 {
        8
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn ready_evidence(
    v2: u32,
    denied: u32,
    regressions: f64,
    missing: f64,
    gains: f64,
    controls: f64,
) -> u32 {
    let mut code = if denied == 1 { 16 } else { 0 };
    if v2 == 0 {
        return code | 512;
    }
    if regressions > 0. {
        code |= 32
    }
    if missing > 0. {
        code |= 64
    }
    if gains < 2. {
        code |= 128
    }
    if controls < 2. {
        code |= 256
    }
    code
}
// Each row represents a policy on the same budget. A new family may
// shorten one topic list once, but must not reintroduce an isolated rule.
pub fn discovery(input: &[u32]) -> Option<Vec<u32>> {
    let (n, raw) = input.split_first()?;
    if raw.len() % 4 != 0 {
        return None;
    }
    let mut siblings = 0;
    for row in raw.chunks_exact(4) {
        let flags = row[1];
        if row[0] == 1 && flags & 1 == 0 && !(flags & 2 != 0 && flags & 4 == 0) {
            return Some(vec![0]);
        }
        if row[0] != 2 {
            continue;
        }
        siblings += 1;
        if siblings > 1
            || flags & 1 == 0
            || flags & 8 == 0
            || flags & 16 == 0
            || n.abs_diff(row[2]) != 1
            || row[3] != (*n).min(row[2])
        {
            return Some(vec![0]);
        }
    }
    Some(vec![1])
}
#[unsafe(no_mangle)]
pub extern "C" fn signal_append(duplicate: u32, count: u32) -> u32 {
    if duplicate == 1 {
        1
    } else if count >= 8 {
        0
    } else {
        2
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn usage_complete(
    input: f64,
    output: f64,
    cached: f64,
    write: f64,
    reasoning: f64,
    total: f64,
    present: u32,
) -> u32 {
    let mut mask = present;
    for v in [input, output, cached, write, reasoning, total] {
        if mask & 1 == 1 && (!(0.0..=9007199254740991.0).contains(&v) || v.trunc() != v) {
            return 0;
        }
        mask >>= 1;
    }
    1
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cannot_learn_without_corresponding_evidence() {
        assert_eq!(grounded(&[1, 9, 1, 9, 1, 9, 0]).unwrap(), [1]);
        assert_eq!(grounded(&[1, 9, 1, 9, 1, 9, 1, 9]).unwrap(), [0]);
        assert_eq!(grounded(&[1, 9, 1, 8, 2, 8, 9, 0]).unwrap(), [0]);
        assert_eq!(grounded(&[1, 9, 1, 9, 1, 8, 0]).unwrap(), [0]);
    }
    #[test]
    fn single_ablation() {
        assert_eq!(discovery(&[2, 2, 25, 3, 2]).unwrap(), [1]);
        assert_eq!(discovery(&[2, 2, 25, 3, 1]).unwrap(), [0]);
        assert_eq!(discovery(&[2, 2, 25, 3, 2, 2, 25, 3, 2]).unwrap(), [0]);
    }
    #[test]
    fn numeric_edges() {
        for bad in [f64::NAN, f64::INFINITY, -1., 0.1, 9007199254740992.] {
            assert_eq!(entry_counters(1., bad, 0., 0., 0., 0.), 0);
            assert_eq!(usage_complete(1., 0., 0., 0., 0., bad, 63), 0)
        }
    }
}
