//! Background work is driven by observations, not by wall clock or IO inside
//! wasm. Returned codes select a transaction in the host's existing ledger.
#[unsafe(no_mangle)]
pub extern "C" fn work_gate(
    exists: u32,
    unknown: u32,
    manual: u32,
    automatic: u32,
    attempts: f64,
) -> u32 {
    if exists == 0 {
        0
    } else if unknown != 0 {
        3
    } else if manual != 0 {
        1
    } else if automatic != 0 {
        2
    } else if attempts >= 2.0 {
        4
    } else if attempts == 1.0 {
        5
    } else {
        6
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn manual_retry(exists: u32, known: u32, granted: u32) -> u32 {
    match (exists, known, granted) {
        (0, _, _) => 1,
        (_, 0, _) => 2,
        (_, _, 1) => 3,
        _ => 0,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn work_timeout(
    now: f64,
    created: f64,
    sent: u32,
    dispatch: f64,
    limit: f64,
) -> u32 {
    if sent == 0 {
        u32::from(now - created > limit)
    } else {
        2 * u32::from(now - dispatch > limit)
    }
}
// terminal 1 = length, 2 = output too large, 3 = compaction.
#[unsafe(no_mangle)]
pub extern "C" fn close_work(
    terminal: u32,
    known: u32,
    attempts: f64,
    split: u32,
    aborted: u32,
) -> u32 {
    if known == 0 {
        return 1;
    }
    let eligible = matches!(terminal, 1 | 2) || (terminal == 3 && aborted == 0);
    if eligible && attempts < 2.0 && split == 0 {
        2
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn reflect_gate(capable: u32, busy: u32, revision: f64, attempted: f64) -> u32 {
    if capable == 0 {
        1
    } else if busy != 0 {
        2
    } else if revision > attempted {
        0
    } else {
        3
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn reflect_repeat(
    grant: u32,
    unknown: u32,
    previous: u32,
    same_problem: u32,
    settled: u32,
    priced: u32,
    terminal: u32,
    waiting: u32,
    attached: u32,
    same_revision: u32,
) -> u32 {
    if same_problem == 0 || settled == 0 {
        return 1;
    }
    if grant != 0
        && unknown == 0
        && (1..=3).contains(&previous)
        && priced != 0
        && (1..=3).contains(&terminal)
        && waiting != 0
        && attached == 0
        && same_revision != 0
    {
        return 0;
    }
    match terminal {
        3 => 2,
        1 | 2 => 3,
        _ => 1,
    }
}
// Do not request a route or enumerate in-flight rows until the previous
// stage admits the request. Stages 0..2 collect facts, 3 authorizes write.
#[unsafe(no_mangle)]
pub extern "C" fn work_transition(stage: u32, positive: u32) -> u32 {
    match (stage, positive) {
        (0, 1) => 1,
        (1, 1) => 2,
        (2, 1) => 3,
        (0, _) => 4,
        (1, _) => 5,
        (2, _) => 6,
        _ => 7,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn work_enabled(paused: u32, enabled: u32) -> u32 {
    u32::from(paused == 0 && enabled == 1)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn abort_never_rearms_unpriced_or_split() {
        for terminal in 0..5 {
            for aborted in 0..=1 {
                for split in 0..=1 {
                    assert_eq!(close_work(terminal, 0, 1., split, aborted), 1);
                    assert_eq!(close_work(terminal, 1, 2., split, aborted), 0);
                    assert_eq!(close_work(terminal, 1, 1., 1, aborted), 0);
                    assert_eq!(work_gate(1, 1, split, aborted, 1.), 3);
                    assert_eq!(manual_retry(1, 0, split), 2)
                }
            }
        }
        assert_eq!(close_work(3, 1, 1., 0, 0), 2);
        assert_eq!(close_work(3, 1, 1., 0, 1), 0);
    }
    #[test]
    fn only_exact_priced_failures_can_retry() {
        for mask in 0..1024u32 {
            let bit = |n: u32| (mask >> n) & 1;
            let result = reflect_repeat(
                bit(0),
                1 - bit(1),
                bit(2),
                bit(3),
                bit(4),
                bit(5),
                bit(6),
                bit(7),
                1 - bit(8),
                bit(9),
            );
            assert_eq!(result == 0, mask == 1023)
        }
    }
    #[test]
    fn stale_only_after_limit() {
        assert_eq!(work_timeout(7., 1., 0, 0., 6.), 0);
        assert_eq!(work_timeout(8., 1., 0, 0., 6.), 1);
        assert_eq!(work_timeout(8., 1., 1, 3., 6.), 0);
        assert_eq!(work_timeout(10., 1., 1, 3., 6.), 2)
    }
}
