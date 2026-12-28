//! Recall query planner. Term identity is provided by the host tokenizer.
//! Ties are compared as UTF-16 code units, including astral characters.
use super::{Input, number};
use std::cmp::Ordering;

#[derive(Debug, PartialEq)]
struct Hit<'a> {
    ordinal: u32,
    score: u32,
    applicable: bool,
    precision8: u32,
    rule: bool,
    at: f64,
    id: &'a [u32],
}
impl Hit<'_> {
    fn compare(&self, b: &Self) -> Ordering {
        (b.score, b.applicable, b.precision8, b.rule)
            .cmp(&(self.score, self.applicable, self.precision8, self.rule))
            .then_with(|| b.at.partial_cmp(&self.at).unwrap_or(Ordering::Equal))
            .then_with(|| self.id.cmp(b.id))
            .then_with(|| self.ordinal.cmp(&b.ordinal))
    }
}
fn admitted(strong: u32, bigrams: u32) -> bool {
    strong >= 2 || (strong == 1 && bigrams > 0)
}

pub fn rank(input: &[u32]) -> Option<Vec<u32>> {
    let mut cursor = Input(input);
    // Each view packs capped strong and bigram counts. Repeated semantic positions
    // count separately, while bigrams have already been de-duplicated.
    let mut hits = Vec::new();
    while !cursor.0.is_empty() {
        let ordinal = cursor.next()?;
        let flags = cursor.next()?;
        let body = cursor.next()?;
        let app = cursor.next()?;
        let at = f64::from_bits(number(cursor.next()?, cursor.next()?));
        let id = cursor.block()?;
        if visible(flags) == 0 {
            continue;
        }
        let b = (body >> 8).min(8);
        let s = (body & 255).min(5);
        let score = if flags & 16 != 0 {
            3
        } else if admitted(s, b) {
            2
        } else {
            continue;
        };
        let (a, c) = ((app & 255).min(5), (app >> 8).min(8));
        hits.push(Hit {
            ordinal,
            score,
            applicable: admitted(a, c),
            precision8: 8 * (a * 3 + s + b) + c,
            rule: flags & 32 != 0,
            at,
            id,
        });
    }
    hits.sort_unstable_by(Hit::compare);
    let mut out = Vec::with_capacity(hits.len() * 4);
    for h in hits {
        out.extend([h.ordinal, h.score, h.applicable as u32, h.precision8])
    }
    Some(out)
}

// Filter the states of one block in first-strong order.
pub fn postings(input: &[u32]) -> Option<Vec<u32>> {
    let mut out = Vec::new();
    for (i, &state) in input.iter().enumerate() {
        if state > 127 {
            return None;
        }
        if state & 64 != 0 {
            out.push(i as u32)
        }
    }
    Some(out)
}

// Partition in original rank order. Protected warnings never use method slots.
pub fn indexed_rows(input: &[u32]) -> Option<Vec<u32>> {
    let mut order = Vec::with_capacity(input.len());
    for tier in [1, 0, 2] {
        for (i, &kind) in input.iter().enumerate() {
            if kind == tier {
                order.push(i as u32)
            }
        }
    }
    Some(order)
}

#[unsafe(no_mangle)]
pub extern "C" fn estimate_tokens(cjk: u32, other: u32) -> u32 {
    ((cjk as u64 * 10 + other as u64 * 3).div_ceil(10)).min(u32::MAX as u64) as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn recall_budget(bytes: i32, tokens: i32) -> i32 {
    if (128..=16384).contains(&tokens) {
        tokens
    } else if (128..768).contains(&bytes) {
        -bytes
    } else {
        512
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn next_offer(used: f64, cost: f64, limit: f64, taken: u32, slots: f64) -> u32 {
    if taken as f64 >= slots {
        2
    } else if used + cost > limit {
        0
    } else {
        1
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn protect_rules(additions: u32, unsafe_additions: u32, lost: u32) -> u32 {
    (additions > 0 && unsafe_additions == 0 && lost == 0) as u32
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tiered_admission() {
        for s in 0..=9 {
            for b in 0..=10 {
                assert_eq!(admitted(s, b), s >= 1 && s + b >= 2);
            }
        }
    }
    #[test]
    fn alias_literal_preserves_order() {
        assert_eq!(
            postings(&[posting_step(33, 1), posting_step(0, 4), posting_step(33, 2)]).unwrap(),
            [1, 2]
        );
        assert_eq!(postings(&[128]), None)
    }
    #[test]
    fn strict_refusals() {
        for f in [0, 1, 1 | 2, 4 | 8, 16 | 1 | 4, 16 | 8 | 2] {
            assert!(rank(&[0, f, 5, 3, 0, 0, 1, 42]).unwrap().is_empty())
        }
    }
}

// Bounded work for posting lists, including a broad query with millions
// of feature matches. No previous query state persists in the module.
#[unsafe(no_mangle)]
pub extern "C" fn posting_step(state: u32, kind: u32) -> u32 {
    let prior = state & 15;
    let next = match kind {
        1 => prior | 8,
        2 => prior | 4,
        3 | 4 => (prior & !3) | ((prior & 3) + (kind - 2)).min(2),
        _ => return prior,
    };
    let direct = kind == 1 && prior & 8 == 0;
    let first = next & 3 != 0 && prior & 3 == 0;
    let include = next & 8 == 0 && ((next & 3) >= 2 || ((next & 3) != 0 && next & 4 != 0));
    next | ((direct as u32) << 4) | ((first as u32) << 5) | ((include as u32) << 6)
}
#[unsafe(no_mangle)]
pub extern "C" fn visible(flags: u32) -> u32 {
    u32::from(flags & 1 == 0 && flags & 6 != 0 && flags & 8 == 0)
}
#[unsafe(no_mangle)]
pub extern "C" fn merge_left(
    score_a: u32,
    app_a: u32,
    precision_a: u32,
    rule_a: u32,
    time_a: f64,
    score_b: u32,
    app_b: u32,
    precision_b: u32,
    rule_b: u32,
    time_b: f64,
    id_cmp: i32,
) -> u32 {
    let order = (score_b, app_b, precision_b, rule_b)
        .cmp(&(score_a, app_a, precision_a, rule_a))
        .then_with(|| time_b.partial_cmp(&time_a).unwrap_or(Ordering::Equal))
        .then_with(|| id_cmp.cmp(&0));
    u32::from(order != Ordering::Greater)
}
#[cfg(test)]
mod chunk_tests {
    use super::*;
    #[test]
    fn only_first_strong_is_queued() {
        assert_eq!(posting_step(0, 3), 33);
        assert_eq!(posting_step(33, 3), 66);
        assert_eq!(posting_step(33, 2), 69);
        assert_eq!(posting_step(66, 1), 26);
        assert_eq!(posting_step(26, 1), 10);
        assert_eq!(posting_step(0, 4), 98);
    }
    #[test]
    fn stable_merge_prefers_left() {
        assert_eq!(merge_left(3, 1, 5, 1, 2., 3, 1, 5, 1, 2., 0), 1);
        assert_eq!(merge_left(3, 1, 5, 1, 2., 3, 1, 5, 1, 2., 1), 0);
        assert_eq!(merge_left(3, 1, 5, 1, 2., 3, 1, 5, 0, 4., 1), 1);
    }
}

// The host supplies strings and UTF-16 offsets. No UTF-8 round trip can
// replace a lone surrogate before the final DSH encoding boundary.
fn literal(out: &mut Vec<u32>, v: &str) {
    out.extend(v.encode_utf16().map(u32::from))
}
pub fn render(v: &[u32]) -> Option<Vec<u32>> {
    render_with_header(v, vec![])
}
pub fn render_with_header(v: &[u32], mut out: Vec<u32>) -> Option<Vec<u32>> {
    let mut c = Input(v);
    let flags = c.next()?;
    let guard = flags & 1 != 0;
    literal(
        &mut out,
        if guard {
            "\n- 风险警示："
        } else if flags & 2 != 0 {
            "\n- 经验："
        } else {
            "\n- 项目规则："
        },
    );
    out.extend(c.block()?);
    if !guard && flags & 4 != 0 {
        literal(&mut out, "（验收：");
        out.extend(c.block()?);
        literal(&mut out, "→");
        out.extend(c.block()?);
        literal(&mut out, "）");
    }
    if !c.0.is_empty() {
        return None;
    }
    Some(out)
}
pub fn warning(v: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(v);
    let known = c.next()? != 0;
    let repeated = c.block()?;
    let fails = c.block()?;
    let passes = c.block()?;
    let all = c.block()?;
    let check = c.block()?;
    let pattern = c.block()?;
    if !c.0.is_empty() {
        return None;
    }
    let mut parts = Vec::<Vec<u32>>::new();
    let count = |label: &str, value: &[u32], end: &str| {
        let mut s = vec![];
        literal(&mut s, label);
        s.extend(value);
        literal(&mut s, end);
        s
    };
    if known {
        if !repeated.is_empty() {
            parts.push(count("同类复发 ", repeated, " 次"))
        }
        if !fails.is_empty() {
            let mut line = count("检查", &[], "");
            if !check.is_empty() {
                line.extend(count("「", check, "」"))
            }
            line.extend(count("失败 ", fails, " 次"));
            parts.push(line)
        }
        if !passes.is_empty() {
            parts.push(count("该检查此前通过 ", passes, " 次"))
        }
        if parts.is_empty() {
            parts.push(count("本版失败次数未记录", &[], ""))
        }
    } else if !all.is_empty() {
        parts.push(count("家族累计复发 ", all, " 次（版本归属未知）"))
    } else {
        parts.push(count("失败次数未记录", &[], ""))
    }
    if !pattern.is_empty() {
        parts.push(count("具体失败模式：", pattern, ""))
    }
    let mut out = vec![];
    literal(&mut out, "该旧办法此前已被判定待修订（");
    for (i, part) in parts.iter().enumerate() {
        if i != 0 {
            literal(&mut out, "，")
        }
        out.extend(part)
    }
    literal(&mut out, "）；旧修复步骤不再推荐，请先重新诊断同一机制。");
    Some(out)
}

/// Tuples are (interned version and mode, guard, first-row-is-rule,
/// matches a saved user method). Preserve the asymmetric baseline gate.
pub fn priority(v: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(v);
    let a = c.block()?;
    let b = c.block()?;
    if a.len() % 4 != 0 || b.len() % 4 != 0 || !c.0.is_empty() {
        return None;
    }
    let absent = |k: u32, other: &[u32]| !other.chunks_exact(4).any(|r| r[0] == k);
    let mut added = 0;
    let mut invalid = 0;
    for r in b.chunks_exact(4) {
        if absent(r[0], a) {
            added += 1;
            if r[3] == 0 {
                invalid += 1
            }
        }
    }
    let lost = a
        .chunks_exact(4)
        .any(|r| (r[1] != 0 || r[2] == 0) && absent(r[0], b));
    Some(vec![protect_rules(added, invalid, lost as u32)])
}
#[unsafe(no_mangle)]
pub extern "C" fn token_ceiling(limit: f64) -> u32 {
    if limit.abs() > 9007199254740991. || limit.trunc() != limit {
        512
    } else {
        limit.clamp(0., 16384.) as u32
    }
}
#[cfg(test)]
mod render_tests {
    use super::*;
    #[test]
    fn exact_utf16() {
        let h = |s: &str| s.encode_utf16().map(u32::from).collect::<Vec<_>>();
        assert_eq!(
            render(&[6, 1, 97, 1, 98, 1, 99]).unwrap(),
            h("\n- 经验：a（验收：b→c）")
        );
        assert_eq!(
            warning(&[1, 0, 1, 50, 0, 0, 1, 97, 0]).unwrap(),
            h(
                "该旧办法此前已被判定待修订（检查「a」失败 2 次）；旧修复步骤不再推荐，请先重新诊断同一机制。"
            )
        );
        assert_eq!(render(&[0, 1, 0xd800]).unwrap().last(), Some(&0xd800));
    }
    #[test]
    fn protects_prior_warnings() {
        assert_eq!(priority(&[4, 1, 1, 1, 0, 4, 2, 0, 1, 1]).unwrap(), [0]);
        assert_eq!(priority(&[4, 1, 0, 1, 0, 4, 2, 0, 1, 1]).unwrap(), [1]);
    }
}
