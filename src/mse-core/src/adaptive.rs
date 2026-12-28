//! Replay does not consult the live engine. A repeat may veto a change but
//! can never supply its independent supporting evidence.
use super::number;
use std::collections::BTreeSet as Set;
#[unsafe(no_mangle)]
pub extern "C" fn budget_valid(unit: u32, limit: f64, ab: f64, bb: f64, at: f64, bt: f64) -> u32 {
    let ok = match unit {
        0 => ab <= 768. && bb <= 768. && at.is_nan() && bt.is_nan(),
        1 => {
            (128.0..768.).contains(&limit)
                && ab <= limit
                && bb <= limit
                && at.is_nan()
                && bt.is_nan()
        }
        2 => {
            (128.0..=16384.).contains(&limit)
                && ab <= 15360.
                && bb <= 15360.
                && at >= 0.
                && bt >= 0.
                && at <= limit
                && bt <= limit
        }
        _ => false,
    };
    ok as u32
}
pub fn replay(data: &[u32]) -> Option<Vec<u32>> {
    let (&generation, raw) = data.split_first()?;
    if !matches!(generation, 1 | 2) || raw.len() % 5 != 0 {
        return None;
    }
    let modern = generation == 2;
    let mut sessions = Set::from([0]);
    let mut queries = Set::from([0]);
    let mut checked = Set::new();
    let mut controls = Set::new();
    let mut result = vec![0u32; 13];
    let mut accepted = Vec::new();
    for (i, item) in raw.chunks_exact(5).enumerate() {
        let kind = item[0]; // hit, miss, checked control or negative
        if kind == 0 || kind > 4 || !modern && kind == 2 {
            continue;
        }
        let flag = |bit: u32| item[1] & (1 << bit) != 0;
        let positive = matches!(kind, 1 | 2);
        let control = kind == 3;
        let old = flag(1);
        let can = flag(2);
        let matched = flag(3);
        let next = if modern {
            flag(5)
        } else {
            old || can && matched
        };
        let previous = flag(6);
        let objective = flag(7);
        let same = flag(8);
        let equal = flag(9) && flag(10);
        let native = flag(11);
        let target = flag(12);
        let valid = flag(0)
            && positive == flag(4)
            && (!modern
                || (flag(13)
                    && flag(14)
                    && old == flag(15)
                    && (kind != 2 || (!matched && can && !old && same && target))
                    && (!native
                        || (control
                            && flag(16)
                            && flag(17)
                            && can
                            && !matched
                            && !old
                            && previous
                            && same
                            && equal))));
        if !valid {
            result[5] += 1;
            continue;
        }
        accepted.push(i as u32);
        let worse = if modern {
            previous && !objective
                || !matched && (!same || !equal)
                || kind == 2 && (matched || old || next)
                || kind == 1 && (!matched || !can || old || !next || !objective || !target)
                || !positive && matched && next
        } else {
            !old && next && !positive
        };
        result[3] += worse as u32;
        let id = item[4];
        let repeated =
            modern && control && (checked.contains(&id) || native && controls.contains(&id));
        if control {
            controls.insert(id);
        }
        if native {
            checked.insert(id);
        }
        let fresh = sessions.insert(item[2]) & queries.insert(item[3]);
        if !fresh || repeated {
            result[4] += 1;
            continue;
        }
        result[0] += 1;
        if positive {
            result[if old { 6 } else { 7 }] += 1;
            result[if next { 9 } else { 10 }] += 1;
            result[1] += u32::from(!old && next)
        } else {
            result[8] += old as u32;
            result[11] += next as u32;
            result[2] += u32::from(
                (!modern || control && (!previous || objective))
                    && !matched
                    && !old
                    && can
                    && !next,
            )
        }
    }
    result[12] = if result[3] != 0 {
        1
    } else if result[5] != 0 {
        2
    } else if result[1] == 0 {
        3
    } else if result[2] == 0 {
        4
    } else {
        0
    };
    result.extend(accepted);
    Some(result)
}
// Choose one from a shared evidence set. The host emits a stable locale
// ordinal for the final tie, and packs f64 counters without truncation.
pub fn select(data: &[u32]) -> Option<Vec<u32>> {
    let (&current, raw) = data.split_first()?;
    if raw.len() % 7 != 0 {
        return None;
    }
    let rows: Vec<_> = raw.chunks_exact(7).collect();
    let score = |r: &&[u32]| {
        (
            number(r[0], r[1]),
            std::cmp::Reverse(number(r[2], r[3])),
            r[4],
            std::cmp::Reverse(r[5]),
        )
    };
    let mut best = None;
    for (i, r) in rows.iter().enumerate() {
        if r[6] == 0 || r[6] == 2 {
            continue;
        }
        if best.is_none_or(|x: usize| score(r) > score(&rows[x])) {
            best = Some(i);
        }
    }
    if current != 0 {
        let incumbent = rows.get(current as usize - 1)?;
        if let Some(i) = best {
            let a = rows[i];
            if incumbent[6] != 0
                && super::research::beats(
                    number(a[0], a[1]) as f64,
                    number(a[2], a[3]) as f64,
                    number(incumbent[0], incumbent[1]) as f64,
                    number(incumbent[2], incumbent[3]) as f64,
                ) != 0
            {
                return Some(vec![i as u32 + 1, 1]);
            }
        }
        return Some(vec![current, 2]);
    }
    Some(best.map_or_else(|| vec![0, 0], |i| vec![i as u32 + 1, 1]))
}

#[unsafe(no_mangle)]
pub extern "C" fn matches(required: u32, present: u32, excluded: u32) -> u32 {
    (required > 0 && required == present && excluded == 0) as u32
}
#[unsafe(no_mangle)]
pub extern "C" fn can_narrow(
    known: u32,
    operation: u32,
    generic: u32,
    used: u32,
    depth: u32,
) -> u32 {
    (known == 1 && operation == 0 && generic == 0 && used == 0 && depth < 2) as u32
}
pub fn condition(input: &[u32]) -> Option<Vec<u32>> {
    let mut topics = Vec::new();
    let mut operation = None;
    for (i, &kind) in input.iter().enumerate() {
        if kind == 1 && topics.len() < 3 {
            topics.push(i as u32)
        }
        if kind == 2 && operation.is_none() {
            operation = Some(i as u32)
        }
    }
    if let Some(id) = operation.filter(|_| !topics.is_empty()) {
        topics.push(id);
        Some(topics)
    } else {
        Some(vec![])
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeat_can_only_veto() {
        let mut x = vec![1];
        x.extend([1, 29, 1, 1, 0]);
        x.extend([4, 13, 1, 2, 0]);
        let out = replay(&x).unwrap();
        assert_eq!(&out[..6], &[1, 1, 0, 1, 1, 0]);
    }
    #[test]
    fn constrained_topics() {
        assert_eq!(condition(&[0, 2, 1, 2, 1, 1, 1]).unwrap(), [2, 4, 5, 1]);
        assert!(condition(&[1]).unwrap().is_empty());
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn offer_limits(a: u32, ma: u32, b: u32, mb: u32) -> u32 {
    let test = |size: u32, m: u32| m <= 2 && size >= m && size - m <= 1;
    (test(a, ma) && test(b, mb)) as u32
}
