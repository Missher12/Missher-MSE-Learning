//! Grammar for complete applicability and exclusion fields. Free prose must
//! never degrade to a substring match. A successful parse records polarity.
use crate::{Input, lexicon::GROUPS};
type Output = Option<Vec<u32>>;
fn take<'a>(s: &'a str, choices: &[&str]) -> Option<&'a str> {
    choices.iter().find_map(|&w| s.strip_prefix(w))
}
fn optional<'a>(s: &'a str, choices: &[&str]) -> &'a str {
    take(s.trim_start(), choices).unwrap_or(s)
}
fn universal(s: &str, ex: bool) -> bool {
    let Some(s) = take(s, &["任何", "所有", "全部"]) else {
        return false;
    };
    let types: &[&str] = if ex {
        &["情况", "场景", "任务"]
    } else {
        &["任务场景", "任务", "情况", "场景"]
    };
    let s = take(s, types).unwrap_or(s);
    let s = take(s, &["都", "均", "一律"]).unwrap_or(s);
    let s = s.strip_prefix("完全").unwrap_or(s);
    s == if ex { "不排除" } else { "适用" }
}
pub fn parse(input: &[u32]) -> Output {
    let (&field, units) = input.split_first()?;
    let raw = String::from_utf16_lossy(&units.iter().map(|&x| x as u16).collect::<Vec<_>>());
    let text = raw.trim();
    if text.is_empty() {
        return Some(vec![0]);
    }
    let text = text.strip_suffix(['。', '.', '!', '！']).unwrap_or(text);
    let ex = field != 0;
    if universal(text, ex) {
        return Some(vec![1]);
    }
    let fail = || Some(vec![4]);
    let deny = take(
        text,
        &[
            "并不适用于",
            "不适用于",
            "不用于",
            "不能用于",
            "不可用于",
            "排除掉",
            "排除",
        ],
    );
    let allow = take(
        text,
        &[
            "仅适用于",
            "只适用于",
            "适用于",
            "仅用于",
            "只用于",
            "用于",
            "仅",
            "只",
        ],
    );
    if ex && allow.is_some() {
        return fail();
    }
    let mut s = match deny.or(allow) {
        Some(rest) => optional(rest, &["所有", "任何", "全部"]).trim_start(),
        None => text,
    };
    let mut out = vec![if ex || deny.is_some() { 3 } else { 2 }];
    loop {
        let Some((len, index)) = GROUPS
            .iter()
            .enumerate()
            .filter(|(_, (_, flags, _))| flags & 1 != 0)
            .flat_map(|(i, (_, _, list))| list.iter().map(move |v| (v.len(), i, *v)))
            .filter(|(len, _, form)| s.get(..*len).is_some_and(|h| h.eq_ignore_ascii_case(form)))
            .map(|(len, i, _)| (len, i))
            .max()
        else {
            return fail();
        };
        if !out[1..].contains(&(index as u32)) {
            out.push(index as u32)
        }
        s = &s[len..];
        let Some(next) = take(
            s.trim_start(),
            &["、", ",", "，", "/", "和", "与", "或", "及", "以及"],
        ) else {
            break;
        };
        s = next.trim_start();
    }
    if ex && deny.is_none() && s.trim_start() == "除外" {
        return Some(out);
    }
    for items in [
        &["格式"][..],
        &["的"],
        &["报表", "数据", "文件", "内容", "文本"],
        &["导出", "导入", "转换", "处理"],
        &["任务", "场景", "情况"],
    ] {
        s = optional(s, items)
    }
    if s.is_empty() { Some(out) } else { fail() }
}

// The host interns immutable string identities only. Every left semantic
// position is counted, including a literal that matches an alias.
pub fn relevance(input: &[u32]) -> Output {
    let mut c = Input(input);
    let q = c.block()?;
    let qw = c.block()?;
    let l = c.block()?;
    let lw = c.block()?;
    let qp = c.block()?;
    let lp = c.block()?;
    let qf = c.block()?;
    let lf = c.block()?;
    if !c.0.is_empty() {
        return None;
    }
    let (mut total, mut strong, mut ignored, mut topics) = (0u32, 0u32, 0usize, 0u32);
    for id in q {
        let weak = qw.contains(id);
        topics += u32::from(!weak);
        if l.contains(id) {
            total += 1;
            strong += u32::from(!weak && !lw.contains(id))
        } else if weak {
            ignored += 1
        }
    }
    let pairs = qp.iter().filter(|v| lp.contains(v)).count() as u32;
    let mut out = vec![
        total,
        strong,
        total - strong,
        pairs,
        (q.len() - ignored) as u32,
        topics,
        l.len() as u32,
        total + strong + pairs,
        u32::from(l.iter().any(|id| !lw.contains(id))),
    ];
    out.extend(
        lf.iter()
            .enumerate()
            .filter(|(_, id)| qf.contains(id))
            .map(|(i, _)| i as u32),
    );
    Some(out)
}

// A feature belongs to one shard. Generate removals first and additions
// second, preserving insertion order on either side of the change.
pub fn indexdiff(input: &[u32]) -> Output {
    let mut c = Input(input);
    let old = c.block()?;
    let new = c.block()?;
    if !c.0.is_empty() {
        return None;
    }
    let mut out = vec![];
    if old == new {
        return Some(out);
    }
    // The host assigns dense, temporary ordinals across both editions.
    // Charge one byte per input position, never by the largest supplied
    // ordinal. Preserve order and even repeated occurrences in the input.
    let n = old.len() + new.len();
    if old.is_empty() || new.is_empty() {
        for &id in old {
            out.extend([0, id]);
        }
        for &id in new {
            out.extend([1, id]);
        }
    } else if old.iter().chain(new).all(|&k| (k as usize) < n) {
        let mut local = [0u8; 128];
        let mut extra;
        let presence = if n <= local.len() {
            &mut local[..n]
        } else {
            extra = vec![0u8; n];
            &mut extra[..]
        };
        for &id in old {
            presence[id as usize] |= 1;
        }
        for &id in new {
            presence[id as usize] |= 2;
        }
        for &id in old {
            if presence[id as usize] == 1 {
                out.extend([0, id]);
            }
        }
        for &id in new {
            if presence[id as usize] == 2 {
                out.extend([1, id]);
            }
        }
    } else {
        // Legacy callers can supply sparse IDs, including u32::MAX.
        for (mode, rows, others) in [(0, old, new), (1, new, old)] {
            let mut sorted = others.to_vec();
            sorted.sort_unstable();
            for &id in rows {
                if sorted.binary_search(&id).is_err() {
                    out.extend([mode, id]);
                }
            }
        }
    }
    Some(out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn complete_conditions() {
        for (s, ex, code) in [
            ("一律适用", 0, 4),
            ("所有任务都适用", 0, 1),
            ("仅用于 JSON 或 xlsx 数据", 0, 2),
            ("不适用于 JSON", 0, 3),
            ("JSON 除外", 1, 3),
            ("json除外", 0, 4),
            ("csv 数据和任务", 0, 4),
            ("不用csv", 1, 4),
            ("所有情况都不排除。", 1, 1),
        ] {
            let mut v = vec![ex];
            v.extend(s.encode_utf16().map(u32::from));
            assert_eq!(parse(&v).unwrap()[0], code, "{s}")
        }
    }
    #[test]
    fn posting_membership_preserves_sequence_and_duplicates() {
        for n in [0usize, 1, 2, 7, 63, 64, 65, 128, 300, 1024] {
            for spread in [1u32, 3, u32::MAX] {
                let old: Vec<u32> = (0..n)
                    .map(|i| ((3 * i % (n + 2)) as u32).wrapping_mul(spread))
                    .collect();
                let new: Vec<u32> = (0..n)
                    .map(|i| ((2 * i % (n + 2)) as u32).wrapping_mul(spread))
                    .collect();
                let mut input = vec![n as u32];
                input.extend_from_slice(&old);
                input.push(n as u32);
                input.extend_from_slice(&new);
                let mut expected = vec![];
                for &id in &old {
                    if !new.contains(&id) {
                        expected.extend([0, id])
                    }
                }
                for &id in &new {
                    if !old.contains(&id) {
                        expected.extend([1, id])
                    }
                }
                assert_eq!(indexdiff(&input), Some(expected));
            }
        }
        assert!(indexdiff(&[1, 1, 1]).is_none());
        assert!(indexdiff(&[0, 0, 4]).is_none());
    }
    #[test]
    fn posting_delta() {
        assert_eq!(
            indexdiff(&[3, 1, 2, 3, 2, 2, 4]).unwrap(),
            [0, 1, 0, 3, 1, 4]
        );
        assert_eq!(indexdiff(&[1, 4, 1, 4]).unwrap(), [])
    }
}
