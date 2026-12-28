//! Fixed-budget paired experiments. The judge and the generator remain
//! independent. This module only accepts observations already paid for.
use super::Input;

// Serialized binary forest. Each node has a tag, feature index or positive
// count, threshold or sample count, and explicit child indices.
pub fn score(input: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(input);
    let width = c.next()? as usize;
    let roots = c.block()?;
    let tree = c.block()?;
    if tree.len() % 5 != 0 || roots.is_empty() || width == 0 || c.0.len() % width != 0 {
        return None;
    }
    let mut scores = Vec::new();
    for vec in c.0.chunks_exact(width) {
        let mut total = 0.;
        for root in roots {
            let mut i = *root as usize;
            loop {
                let p = i.checked_mul(5)?;
                let node = tree.get(p..p.checked_add(5)?)?;
                if node[0] == 0 {
                    total += node[1] as f64 / (node[2] as f64 + 2.);
                    break;
                }
                let next = if *vec.get(node[1] as usize)? <= node[2] {
                    node[3]
                } else {
                    node[4]
                };
                if next as usize <= i {
                    return None;
                }
                i = next as usize;
            }
        }
        scores.extend(super::pair((total / roots.len() as f64).to_bits()));
    }
    Some(scores)
}

// Stable set differences of fully confirmed cases, preserving first-seen order.
pub fn compare(input: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(input);
    let before = c.block()?;
    let after = c.0;
    let mut flags = vec![0u8; input.len()];
    let mut old = Vec::new();
    let mut new = Vec::new();
    for &i in before {
        let bit = flags.get_mut(i as usize)?;
        if *bit == 0 {
            old.push(i);
            *bit = 1
        }
    }
    for &i in after {
        let bit = flags.get_mut(i as usize)?;
        if *bit & 2 == 0 {
            new.push(i);
            *bit |= 2
        }
    }
    let mut out = vec![old.len() as u32, new.len() as u32, 0, 0];
    out.extend(new.iter().filter(|i| flags[**i as usize] == 2));
    out[2] = (out.len() - 4) as u32;
    out.extend(old.iter().filter(|i| flags[**i as usize] == 1));
    out[3] = (out.len() == 4 + out[2] as usize && out[2] != 0) as u32;
    Some(out)
}

// Alpha-renaming for the observed event graph. Identities are local to the
// current experiment and action bindings use an independent namespace.
pub fn relation(input: &[u32]) -> Option<Vec<u32>> {
    if input.len() % 2 != 0 || input.len() > 8 {
        return None;
    }
    let mut ids = Vec::new();
    let mut roles = Vec::new();
    let mut result = Vec::new();
    for pair in input.chunks_exact(2) {
        for (namespace, id) in [(&mut ids, pair[0]), (&mut roles, pair[1])] {
            let index = namespace.iter().position(|k| *k == id).unwrap_or_else(|| {
                namespace.push(id);
                namespace.len() - 1
            });
            result.push(index as u32)
        }
    }
    Some(result)
}
#[unsafe(no_mangle)]
pub extern "C" fn review_budget(
    spent: u32,
    missing: u32,
    accepted: u32,
    contradiction: u32,
) -> u32 {
    if contradiction != 0 {
        0
    } else if accepted > 0 || spent.saturating_add(missing) > 48 {
        1
    } else {
        2
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn reserve_pair(spent: u32, violated: u32) -> u32 {
    if violated == 0 {
        0
    } else if spent <= 16 {
        2
    } else {
        1
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn spend(spent: u32) -> u32 {
    if spent < 48 { spent + 1 } else { 0 }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_credit_on_loss() {
        assert_eq!(compare(&[2, 0, 1, 2, 3, 4]).unwrap()[3], 0);
        assert_eq!(compare(&[2, 0, 1, 1, 0, 3]).unwrap()[3], 1)
    }
    #[test]
    fn bounded_reviews() {
        for n in 0..=48 {
            for m in 0..=48 {
                assert_eq!(review_budget(n, m, 0, 0) == 2, n + m <= 48);
                assert_ne!(review_budget(n, m, 1, 0), 2);
                assert_eq!(review_budget(n, m, 0, 1), 0)
            }
        }
        assert_eq!(spend(48), 0);
        assert_eq!(reserve_pair(16, 1), 2);
        assert_eq!(reserve_pair(18, 1), 1);
    }
    #[test]
    fn binding_ignores_spelling() {
        assert_eq!(relation(&[0, 1, 0, 7, 8, 7]), relation(&[5, 9, 5, 8, 3, 8]))
    }
}

// The acceptance rule is adapted from MSE adaptive-selection.mjs, derived
// from Google Research rrsi (Apache-2.0, see THIRD_PARTY_NOTICES.md).
#[unsafe(no_mangle)]
pub extern "C" fn judge_adaptive(
    complete: u32,
    comparable: u32,
    regressions: f64,
    incomplete: f64,
    incumbent: u32,
    gains: f64,
    controls: f64,
) -> u32 {
    if complete == 0 {
        1
    } else if comparable == 0 {
        2
    } else if regressions > 0. {
        3
    } else if incomplete > 0. {
        1
    } else if incumbent != 0 {
        4
    } else if gains < 2. {
        5
    } else if controls < 2. {
        6
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn beats(hits: f64, errors: f64, prior_hits: f64, prior_errors: f64) -> u32 {
    (hits > prior_hits || (hits == prior_hits && errors < prior_errors)) as u32
}

// A batch of four arms and sixteen independent controls. The host serializes
// only receipts whose full binding and objective match the current attempt.
// 0 = unpaid, 1..48 = passed, +64 = failed. Return the first contradiction
// (negative), or the number of additional calls required.
pub fn review(input: &[u32]) -> Option<Vec<u32>> {
    if input.len() != 42 {
        return None;
    }
    let mut missing = 0;
    for x in input[2..].chunks_exact(2) {
        let (arm, e) = (x[0], x[1]);
        if arm > 3 {
            return None;
        }
        if e == 0 {
            missing += 2;
            continue;
        }
        let at = e & 63;
        if at == 0 || at > input[0] || e > 112 {
            return None;
        }
        if (e < 64) != (arm != 3) {
            return Some(vec![0, at]);
        }
    }
    Some(vec![review_budget(input[0], missing, input[1], 0), 0])
}
#[cfg(test)]
mod adaptive_tests {
    use super::*;
    #[test]
    fn every_regression_is_fatal() {
        for g in 0..256 {
            assert_eq!(judge_adaptive(1, 1, 1., 0., 0, g as f64, 99.), 3);
            assert_eq!(beats(g as f64, 0., g as f64, 0.), 0)
        }
    }
    #[test]
    fn no_charge_for_a_shared_proof() {
        let mut a = [0; 42];
        a[0] = 10;
        assert_eq!(review(&a).unwrap(), [1, 0]);
        a[3] = 2;
        assert_eq!(review(&a).unwrap(), [2, 0]);
        a[3] = 66;
        assert_eq!(review(&a).unwrap(), [0, 2])
    }
}

// The fit and scheduler use only previous, synthetic verification rows.
// Do not call the learner or award credit here. For reproducibility across
// platforms Math.log and Math.pow tables are supplied by the same host that
// generated the original model. All branching and random draws occur in Rust.
struct Fit<'a> {
    features: &'a [u32],
    width: usize,
    truth: Vec<u32>,
    log_mass: Vec<f64>,
    rng: u32,
    nodes: Vec<u32>,
}
impl Fit<'_> {
    fn value(&self, i: usize, j: usize) -> usize {
        let off = i * self.width + j;
        ((self.features[off / 4] >> ((off % 4) * 8)) & 255) as usize
    }
    fn loss(&self, k: usize, h: usize) -> f64 {
        self.log_mass[k] - self.log_mass[h] - self.log_mass[k - h]
    }
    fn next(&mut self) -> f64 {
        self.rng = self.rng.wrapping_mul(1664525).wrapping_add(1013904223);
        self.rng as f64 / 4294967296.
    }
    fn grow(&mut self, ids: &mut [usize], depth: u32, fraction: f64) -> Option<()> {
        if self.nodes.len() > super::MAX_WORDS - 3 {
            return None;
        }
        let n = ids.len();
        let pos = ids.iter().map(|i| self.truth[*i] as usize).sum::<usize>();
        let mut best = self.loss(n, pos);
        let mut split = None;
        if pos > 0 && pos < n && depth > 0 {
            // The first tree still consumes every draw. Left partitioning
            // mutates the index vector used by the remaining trees.
            for col in 0..self.width {
                if self.next() >= fraction {
                    continue;
                }
                let mut bins = [[0usize; 2]; 16];
                for &id in ids.iter() {
                    let bin = bins.get_mut(self.value(id, col))?;
                    bin[0] += 1;
                    bin[1] += self.truth[id] as usize;
                }
                let (mut left, mut yes) = (0, 0);
                for (j, [count, h]) in bins.into_iter().take(15).enumerate() {
                    left += count;
                    yes += h;
                    if left == n {
                        break;
                    }
                    if count == 0 {
                        continue;
                    }
                    let score = self.loss(left, yes) + self.loss(n - left, pos - yes);
                    if score < best - 1e-7 {
                        best = score;
                        split = Some((col, j));
                    }
                }
            }
        }
        if let Some((col, at)) = split {
            let mut mid = 0;
            for i in 0..n {
                if self.value(ids[i], col) <= at {
                    ids.swap(mid, i);
                    mid += 1;
                }
            }
            if mid == 0 || mid == n {
                return None;
            }
            self.nodes.extend([1, col as u32, at as u32]);
            let (a, b) = ids.split_at_mut(mid);
            self.grow(a, depth - 1, fraction)?;
            self.grow(b, depth - 1, fraction)?;
        } else {
            self.nodes.extend([0, pos as u32, n as u32]);
        }
        Some(())
    }
}
pub fn fit(input: &[u32]) -> Option<Vec<u32>> {
    let mut c = Input(input);
    let width = c.next()? as usize;
    let n = c.next()? as usize;
    let trees = c.next()?;
    let depth = c.next()?;
    let fold = c.next()?;
    if width == 0 || trees > 4096 || depth > 256 || n > super::MAX_WORDS / 2 {
        return None;
    }
    let features = c.block()?;
    if features.len() != n.checked_mul(width)?.div_ceil(4) {
        return None;
    }
    let log = c.block()?;
    if log.len() != 2 * (n + 1) {
        return None;
    }
    let mut fit = Fit {
        features,
        width,
        truth: vec![0; n],
        log_mass: log
            .chunks_exact(2)
            .enumerate()
            .map(|(i, w)| i as f64 * f64::from_bits(super::number(w[0], w[1])))
            .collect(),
        rng: 0x56bc6ad9,
        nodes: Vec::new(),
    };
    let mut samples = Vec::with_capacity(n);
    let mut tests = vec![[0u32; 3]; 16];
    for (i, t) in tests.iter_mut().enumerate() {
        t[0] = i as u32;
    }
    let mut index = 0;
    while !c.0.is_empty() {
        let start = c.next()? as usize;
        let end = start.checked_add(c.next()? as usize)?;
        let positives = c.block()?;
        let rejected = c.block()?;
        index += 1;
        if (index - 1) % 5 == fold {
            continue;
        }
        if end > n || samples.len() + end - start > n {
            return None;
        }
        for &id in positives {
            if id as usize >= end - start {
                return None;
            }
            fit.truth[start + id as usize] = 1;
        }
        samples.extend(start..end);
        for t in &mut tests {
            t[1] += positives.len() as u32;
        }
        // After a rejection, all later comparisons are unobserved.
        for &cost in rejected {
            if !(4..=34).contains(&cost) || cost % 2 != 0 {
                return None;
            }
            let stop = (cost / 2 - 2) as usize;
            for t in &mut tests[..=stop] {
                t[1] += 1;
            }
            tests[stop][2] += 1;
        }
    }
    let hazard = |t: &[u32; 3]| (t[2] + 1) as f64 / (t[1] + 2) as f64;
    tests.sort_by(|a, b| hazard(b).total_cmp(&hazard(a)).then(a[0].cmp(&b[0])));
    fit.nodes.extend(tests.into_iter().flatten());
    for t in 0..trees {
        fit.grow(
            &mut samples,
            depth,
            if t == 0 {
                1.
            } else if t % 2 == 1 {
                0.32
            } else {
                0.63
            },
        )?;
    }
    Some(fit.nodes)
}

// Fuse independent transfer and direct predictions before diversity
// discounting. Protected examples always outrank speculative edits.
pub fn recommend(input: &[u32]) -> Option<Vec<u32>> {
    struct Proposal {
        id: u32,
        family: usize,
        priority: u32,
        risk: u32,
        score: f64,
        merit: f64,
    }
    let mut c = Input(input);
    let mut float = || Some(f64::from_bits(super::number(c.next()?, c.next()?)));
    let mix = float()?;
    let discounts = c.block()?;
    if c.0.len() % 16 != 0 || discounts.len() != 2 * (c.0.len() / 16) || !(0.0..=1.0).contains(&mix)
    {
        return None;
    }
    let mut order = Vec::new();
    for row in c.0.chunks_exact(16) {
        let value = |i: usize| f64::from_bits(super::number(row[4 + 2 * i], row[5 + 2 * i]));
        let (a, b) = (value(0), value(1));
        let raw = value(2) * a * b;
        let joint = (1. - value(3)) * value(4) * value(5);
        let score = if row[3] == 0 {
            raw
        } else {
            raw * (1. - mix) + joint * mix
        };
        if !score.is_finite() {
            return None;
        }
        order.push(Proposal {
            id: row[0],
            family: row[1] as usize,
            priority: row[2],
            risk: if a <= b { 1 } else { 2 },
            score,
            merit: score,
        });
    }
    let sort = |rows: &mut Vec<Proposal>| {
        rows.sort_by(|a, b| {
            b.priority
                .cmp(&a.priority)
                .then_with(|| b.merit.total_cmp(&a.merit))
                .then(a.id.cmp(&b.id))
        })
    };
    sort(&mut order);
    let mut count = vec![0usize; order.len()];
    for p in &mut order {
        let freq = count.get_mut(p.family)?;
        let i = *freq * 2;
        let denom = f64::from_bits(super::number(discounts[i], discounts[i + 1]));
        if !denom.is_finite() || denom < 1. {
            return None;
        }
        p.merit = p.score / denom;
        *freq += 1;
    }
    sort(&mut order);
    let mut out = Vec::with_capacity(order.len() * 7);
    for p in order {
        out.extend([p.id, p.risk, p.priority]);
        out.extend(super::pair(p.score.to_bits()));
        out.extend(super::pair(p.merit.to_bits()));
    }
    Some(out)
}

pub fn check_order(input: &[u32]) -> Option<Vec<u32>> {
    let (&risk, rest) = input.split_first()?;
    if !(1..=2).contains(&risk) || rest.len() != 16 {
        return None;
    }
    let mut out = vec![3, risk, 3 - risk, 0];
    let mut seen = [false; 16];
    for &x in rest {
        let flag = seen.get_mut(x as usize)?;
        if *flag {
            return None;
        }
        *flag = true;
        out.push(x + 4);
    }
    Some(out)
}
#[unsafe(no_mangle)]
pub extern "C" fn outcome(group: u32, pass: u32) -> u32 {
    match (group, pass) {
        (3, 0) | (0..=2, 1) => 1, // expected sign
        (0, 0) => 2,              // the original premise itself failed
        _ => 0,
    }
}

#[cfg(test)]
mod pairing {
    use super::*;
    #[test]
    fn reviews_require_all_arms_exactly_once() {
        for r in 1..=2 {
            let mut path = vec![r];
            path.extend((0..16).rev());
            let mut checks = check_order(&path).unwrap();
            assert_eq!(&checks[..4], &[3, r, 3 - r, 0]);
            checks.sort();
            assert_eq!(checks, (0..20).collect::<Vec<_>>());
            path[1] = 0;
            assert!(check_order(&path).is_none());
        }
        assert_eq!(outcome(0, 0), 2);
        assert_eq!(outcome(3, 1), 0);
        assert_eq!(outcome(3, 0), 1)
    }
    #[test]
    fn bad_features_rejected_before_fitting() {
        assert!(fit(&[1, 1, 1, 4, 0, 0, 0]).is_none());
        assert!(fit(&[1, 0, 1, 1, 5, 0, 2, 0, 0, 0, 0, 0, 1, 5]).is_none());
        assert!(recommend(&[0, 0, 0, 0]).is_none());
    }
}
