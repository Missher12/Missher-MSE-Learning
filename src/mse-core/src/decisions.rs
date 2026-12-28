//! Transition rules shared by the two generations of manifest checks,
//! method history and recoverable problem queues.
use super::number;
use std::cmp::Ordering;
#[unsafe(no_mangle)]
pub extern "C" fn manifest_action(
    applied: u32,
    authorized: u32,
    failure: u32,
    enabled: u32,
    trials: u32,
    passes: u32,
    independent: u32,
    state: u32,
    invalid: u32,
    after: u32,
    eligible: u32,
    gain: u32,
    pass: u32,
    count: u32,
) -> u32 {
    if applied != 0 {
        if authorized == 0 {
            return 0;
        }
        if failure != 0 {
            return 2;
        }
        if enabled != 0 {
            return 1;
        }
        if passes == 2 {
            return 3;
        }
        return if trials < 4 { 4 } else { 5 };
    }
    if independent == 0 {
        return 1;
    }
    match state {
        0 if invalid != 0 => 6,
        1 if invalid != 0 && after != 0 => 7,
        2 if eligible != 0 && count < 2 && (gain != 0 || pass != 0) => 8,
        _ => 1,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn manifest_plan(object: u32, version: u32, same: u32, privacy: u32) -> u32 {
    (object == 1 && version == 1 && same == 0 && privacy == 1) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn manifest_result(verified: u32, parsed: u32, equal: u32, repair: u32) -> u32 {
    match (verified, parsed, equal, repair) {
        (0, _, _, _) => 0,
        (_, 0, _, 1) => 1,
        (_, 0, _, _) => 2,
        (_, _, 1, _) => 3,
        _ => 4,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn manifest_approved(
    retired: u32,
    n: u32,
    current: u32,
    enabled: u32,
    opportunity: u32,
    independent: u32,
) -> u32 {
    (retired == 0
        && n == 4
        && current == 1
        && (enabled == 1 || opportunity == 0 || independent == 1)) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn method_guard(lesson: u32, revision: u32) -> u32 {
    (lesson == 1 && revision == 1) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn history_reason(legacy: u32, recurrence: f64, failed: f64, passed: f64) -> u32 {
    if legacy == 1 {
        0
    } else if recurrence > 0. {
        1
    } else if failed > 0. {
        2
    } else if passed > 0. {
        3
    } else {
        4
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn archive_admission(material: u32, sources: u32) -> u32 {
    if material == 0 {
        1
    } else if sources == 0 {
        2
    } else {
        0
    }
}
pub fn history(input: &[u32]) -> Option<Vec<u32>> {
    if input.len() % 3 != 0 {
        return None;
    }
    let mut items = Vec::new();
    for (i, row) in input.chunks_exact(3).enumerate() {
        let flags = row[0];
        if flags & 7 != 7 {
            continue;
        }
        let priority = 4 * u8::from(flags & (8 | 16 | 32) != 0)
            + 2 * u8::from(flags & 64 != 0)
            + u8::from(flags & 128 != 0);
        items.push((i as u32, priority, f64::from_bits(number(row[1], row[2]))));
    }
    items.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.partial_cmp(&a.2).unwrap_or(Ordering::Equal))
    });
    Some(items.iter().take(6).map(|v| v.0).collect())
}
pub fn problems(input: &[u32]) -> Option<Vec<u32>> {
    if input.len() % 5 != 0 {
        return None;
    }
    let mut items = Vec::new();
    for (i, r) in input.chunks_exact(5).enumerate() {
        let time = |j: usize| f64::from_bits(number(r[j], r[j + 1]));
        items.push((i as u32, time(0), time(2), r[4]))
    }
    items.sort_by(|a, b| {
        a.1.partial_cmp(&b.1)
            .unwrap_or(Ordering::Equal)
            .then_with(|| a.2.partial_cmp(&b.2).unwrap_or(Ordering::Equal))
            .then_with(|| a.3.cmp(&b.3))
    });
    Some(items.iter().map(|v| v.0).collect())
}
#[unsafe(no_mangle)]
pub extern "C" fn evidence_identity(
    exact: u32,
    signature: u32,
    has_id: u32,
    has_signature: u32,
) -> u32 {
    (exact == 1 && signature == 1 && has_id == 1 && has_signature == 1) as u32
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trial_failure_dominates_enablement() {
        for n in 0..=4 {
            assert_eq!(manifest_action(1, 1, 1, 1, n, 2, 1, 0, 0, 0, 0, 0, 0, 0), 2);
            assert_eq!(manifest_action(1, 0, 1, 1, n, 2, 1, 0, 0, 0, 0, 0, 0, 0), 0)
        }
    }
    #[test]
    fn failed_history_wins() {
        assert_eq!(
            history(&[7 | 128 | 64, 0, 0, 7 | 8, 0, 0, 3 | 8, 0, 0]).unwrap(),
            [1, 0]
        )
    }
}
