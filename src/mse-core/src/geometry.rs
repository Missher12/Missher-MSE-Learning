//! Geometry of a proposed two-edit intervention. This is an input-only
//! feature encoder. Neither a planner nor an outcome is available to it.
//! The first 186 bytes are shared by the legacy ranking model. Cold trials
//! append the two original graphs and single/joint change contrasts.
use crate::{
    example::{Edit, read_edits},
    wire::{self, V},
};
const KEYS: [&str; 13] = [
    "mode",
    "winner",
    "status",
    "blocked",
    "disagreement",
    "duplicates",
    "goals",
    "evidence",
    "observations",
    "unknown",
    "losses",
    "missing",
    "incomplete",
];
const TAGS: [&str; 9] = [
    "none", "other", "local", "proposed", "blocked", "waiting", "paused", "fixed", "adaptive",
];
const VOTES: [&str; 8] = [
    "gap",
    "ok",
    "unknown",
    "counterexample",
    "improved",
    "unchanged",
    "regressed",
    "?",
];
const GATES: [&str; 6] = ["regressed", "gap", "improved", "unknown", "unchanged", "?"];
const GAP: usize = 0;
const LOSS: usize = 6;
const NO_VOTE: usize = 7;
const UNKNOWN: usize = 2;
const SHORT: usize = 186;
const FULL: usize = 510;
fn signature(e: Edit) -> u32 {
    match e.0 / 4 {
        0 => 1,
        1 => 0,
        n => n,
    }
}
fn ordinal(tags: &mut Vec<V>, v: &V) -> usize {
    if let Some(i) = tags.iter().position(|a| a == v) {
        return i;
    }
    let i = tags.len();
    tags.push(v.clone());
    i
}
#[derive(Default, Clone, Copy)]
struct Row {
    id: usize,
    role: usize,
    result: usize,
    cost: usize,
    verified: u8,
    feedback: bool,
}
impl Row {
    fn vote(self) -> usize {
        if self.feedback && self.verified != 1 {
            NO_VOTE
        } else {
            self.result
        }
    }
    fn marked(self) -> bool {
        self.vote() == if self.feedback { LOSS } else { GAP }
    }
    fn cat(self) -> usize {
        match self.cost {
            0 | 1 => 0,
            2 => 1,
            _ => 2,
        }
    }
}
type Rows = [Row; 4];
#[derive(Clone)]
struct Frame {
    tables: [Rows; 2],
    ids: [[usize; 4]; 2],
    roles: [[usize; 2]; 2],
    prices: [usize; 7],
}
impl Frame {
    fn read(seed: &V, origin: &V) -> Option<Self> {
        let mut ids = vec![];
        let mut roles = vec![];
        let mut costs = vec![V::Missing, V::Null, V::from(0)];
        let mut votes = VOTES.map(V::from).to_vec();
        let mut result = Self {
            tables: [[Row::default(); 4]; 2],
            ids: [[0; 4]; 2],
            roles: [[0; 2]; 2],
            prices: [0; 7],
        };
        for (area, name) in ["observations", "feedback"].iter().enumerate() {
            if seed[*name].array()?.len() != 4 {
                return None;
            }
            let table = if area == 0 { "o" } else { "f" };
            let role = if area == 0 { "target" } else { "action" };
            for j in 0..2 {
                result.roles[area][j] = ordinal(&mut roles, &origin[role][j])
            }
            for i in 0..4 {
                result.ids[area][i] = ordinal(&mut ids, &origin[table][i]);
                let r = &seed[*name][i];
                result.tables[area][i] = Row {
                    id: ordinal(&mut ids, &r["id"]),
                    role: ordinal(&mut roles, &r[role]),
                    result: ordinal(&mut votes, &r[if area == 0 { "outcome" } else { "result" }]),
                    cost: ordinal(&mut costs, &r["cost"]),
                    verified: match &r["verified"] {
                        V::Bool(v) => *v as u8,
                        _ => 2,
                    },
                    feedback: area == 1,
                }
            }
        }
        for n in 0..7 {
            result.prices[n] = ordinal(&mut costs, &Edit(28, n as u32).value())
        }
        Some(result)
    }
    fn apply(&self, edits: &[Edit]) -> [Rows; 2] {
        let mut tables = self.tables;
        for &e in edits {
            let col = e.0 / 4;
            if col == 8 {
                continue;
            }
            let k = usize::from(col >= 3);
            let row = &mut tables[k][(e.0 % 4) as usize];
            let v = e.1 as usize;
            match col {
                0 | 4 => row.role = self.roles[k][v],
                1 | 3 => row.id = self.ids[k][v],
                2 => row.result = [0, 1, 3, 2][v],
                5 => row.result = [4, 5, 2, 6][v],
                6 => row.verified = (v == 0) as u8,
                7 => row.cost = self.prices[v],
                _ => unreachable!(),
            }
        }
        tables
    }
    fn side(&self, out: &mut Vec<u32>, a: Edit, b: Edit) {
        let before = &self.tables;
        let after = self.apply(&[a, b]);
        let together = a.area() == b.area() && a.area() != "m";
        let row =
            |tables: &[Rows; 2], e: Edit| tables[usize::from(e.area() == "f")][(e.0 % 4) as usize];
        for tables in [before, &after] {
            let (l, r) = (row(tables, a), row(tables, b));
            let role = together && l.role == r.role;
            let vote = together && l.vote() == r.vote();
            out.extend([
                (together && l.id == r.id) as u32,
                role as u32,
                vote as u32,
                (vote && role) as u32,
            ])
        }
        for e in [a, b] {
            if e.area() == "m" {
                out.extend([0; 15]);
                continue;
            }
            let now = row(&after, e);
            let old = row(before, e);
            let mut counts = [0; 7];
            for (j, r) in self.tables[usize::from(e.area() == "f")].iter().enumerate() {
                if [a, b].iter().any(|t| t.row() == (e.area(), j as u32)) {
                    continue;
                }
                let peer = r.id == now.id;
                let role = r.role == now.role;
                counts[0] += (r.id == old.id) as u32;
                counts[1] += peer as u32;
                counts[2] += (peer && r.vote() != now.vote()) as u32;
                counts[3] += (peer && !role) as u32;
                counts[4] += role as u32;
                counts[5] += (role && r.vote() == LOSS) as u32;
                counts[6] += (role && r.vote() == GAP) as u32;
            }
            out.extend(counts);
            out.extend(
                [
                    old.id != now.id,
                    old.role != now.role,
                    old.vote() != now.vote(),
                    now.vote() == LOSS,
                    old.vote() == LOSS,
                    now.vote() == GAP,
                    old.vote() == GAP,
                    matches!(now.vote(), NO_VOTE | UNKNOWN),
                ]
                .map(u32::from),
            )
        }
        for (k, t) in after.iter().enumerate() {
            let (mut agree, mut disagree, mut complex) = (0, 0, 0);
            for (i, p) in t.iter().enumerate() {
                for q in &t[..i] {
                    if p.id != q.id {
                        continue;
                    }
                    if p.role == q.role && p.vote() == q.vote() {
                        agree += 1
                    } else {
                        disagree += 1;
                        complex += (p.marked() || q.marked()) as u32
                    }
                }
            }
            out.extend([
                marks(&before[k]),
                marks(t),
                unique(t, |r| r.marked().then_some(r.role)),
                unique(t, |r| Some(r.role)),
                unique(t, |r| Some(r.id)),
                agree,
                disagree,
                complex,
            ])
        }
    }
}
fn marks(t: &Rows) -> u32 {
    t.iter().filter(|r| r.marked()).count() as u32
}
fn unique(t: &Rows, f: impl Fn(Row) -> Option<usize>) -> u32 {
    let mut count = 0;
    for (i, &r) in t.iter().enumerate() {
        let v = f(r);
        if v.is_some() && !t[..i].iter().any(|&k| f(k) == v) {
            count += 1
        }
    }
    count
}
fn graph(t: &Rows) -> [u32; 30] {
    let mut v = [0; 30];
    v[0] = unique(t, |r| Some(r.id));
    v[1] = unique(t, |r| Some(r.role));
    v[2] = marks(t);
    v[3] = unique(t, |r| r.marked().then_some(r.role));
    v[4] = unique(t, |r| r.marked().then_some(r.id));
    v[5] = unique(t, |r| Some(r.vote()));
    v[6] = unique(t, |r| Some(r.cat()));
    for r in t {
        v[7] += (r.cat() == 0) as u32;
        if r.vote() < 8 {
            v[8 + r.vote()] += 1
        }
    }
    let links = &mut v[16..];
    for (j, b) in t.iter().enumerate() {
        for (i, a) in t[..j].iter().enumerate() {
            let same = a.role == b.role;
            let agree = a.vote() == b.vote();
            let flag = a.marked() || b.marked();
            if a.id == b.id {
                let metric = 2 * same as usize + agree as usize;
                links[metric] += 1;
                links[metric + 4] += flag as u32;
                links[8] += (a.cost != b.cost) as u32;
                links[9] += (a.verified != b.verified) as u32;
                links[10] += (a.vote() == UNKNOWN
                    || b.vote() == UNKNOWN
                    || a.verified != 1
                    || b.verified != 1) as u32;
                links[11] +=
                    t.iter()
                        .enumerate()
                        .any(|(k, r)| k != i && k != j && r.id == a.id) as u32
            }
            links[12] += (same && flag) as u32;
            links[13] += (!same && flag && agree) as u32;
        }
    }
    v
}
type Snapshot = [[u32; 30]; 2];
fn snapshot(t: &[Rows; 2]) -> Snapshot {
    [graph(&t[0]), graph(&t[1])]
}
fn contrasts(start: &Snapshot, a: &Snapshot, b: &Snapshot, end: &Snapshot) -> [u32; 68] {
    let mut out = [0; 68];
    for i in 0..2 {
        let offset = i * 34;
        for j in 0..30 {
            let (p, u, v, w) = (start[i][j], a[i][j], b[i][j], end[i][j]);
            let du = u != p;
            let dv = v != p;
            out[offset + j] =
                du as u32 + dv as u32 + 4 * (w != p) as u32 + 8 * (w + p != u + v) as u32;
            out[offset + 30] += (du && dv) as u32;
            out[offset + 31] += (du != dv) as u32;
            out[offset + 32] += (w != p && !du && !dv) as u32;
            out[offset + 33] += (w == p && (du || dv)) as u32;
        }
        for n in &mut out[offset + 30..offset + 34] {
            *n = (*n).min(15)
        }
    }
    out
}
fn header(method: &V, chosen: Edit) -> Option<Vec<u32>> {
    let rows = method["target"].array()?;
    let selected = KEYS.map(|k| rows.iter().rev().find(|r| r[0].is(k)));
    let mut out = vec![];
    out.extend(selected.map(|s| s.is_some() as u32));
    out.extend(selected.map(|s| {
        s.and_then(|v| v[1].integer())
            .map_or(0, |x| ((x + 1) & 255) as u32)
    }));
    out.extend(TAGS.map(|k| rows.iter().any(|p| p[1].is(k)) as u32));
    out.push((!method["lens"].none() && method["lens"] != V::Bool(false)) as u32);
    out.extend((0..9).map(|n| (signature(chosen) == n) as u32));
    Some(out)
}
fn encode(out: &mut Vec<u32>, a: Edit, b: Edit, chosen: Edit, steps: &[Edit], frames: &[Frame; 2]) {
    let (a, b) = if signature(a) > signature(b) {
        (b, a)
    } else {
        (a, b)
    };
    out.extend((0..9).map(|n| (signature(a) == n) as u32 + (signature(b) == n) as u32));
    out.extend(
        [
            a.area() == b.area(),
            a.row() == b.row(),
            a.col() == b.col(),
            a.value() == b.value(),
        ]
        .map(u32::from),
    );
    for e in [a, b] {
        let v = e.value();
        out.extend(GATES.map(|k| v.is(k) as u32));
        out.extend([
            (v == V::Bool(false)) as u32,
            (v == V::Null) as u32,
            (e.row() == chosen.row()) as u32,
            steps.iter().filter(|s| s.row() == e.row()).count() as u32,
        ]);
    }
    for f in frames {
        f.side(out, a, b)
    }
}
pub fn dispatch(data: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(data)?;
    let m = &x[0];
    let chosen = Edit::read(&m["edits"][m["remove"].id()?])?;
    let common = header(m, chosen)?;
    let steps = read_edits(&x[1])?;
    let frames = [Frame::read(&x[2], &x[4])?, Frame::read(&x[3], &x[4])?];
    let full = x[5].yes();
    let rows = x[6].array()?;
    if rows.len() > 256 {
        return None;
    }
    let width = if full { FULL } else { SHORT };
    let mut out = Vec::with_capacity(width * rows.len());
    let initial = frames.each_ref().map(|f| snapshot(&f.tables));
    for pair in rows {
        let [a, b] = pair.array()? else { return None };
        let a = Edit::read(a)?;
        let b = Edit::read(b)?;
        out.extend_from_slice(&common);
        encode(&mut out, a, b, chosen, &steps, &frames);
        if full {
            for snap in &initial {
                out.extend(snap.iter().flatten())
            }
            let delta = [0, 1].map(|i| {
                let sample = |ops: &[Edit]| snapshot(&frames[i].apply(ops));
                contrasts(&initial[i], &sample(&[a]), &sample(&[b]), &sample(&[a, b]))
            });
            out.extend(delta.iter().flatten());
            out.extend((0..68).map(|i| (delta[0][i] != delta[1][i]) as u32))
        }
    }
    (out.len() == width * rows.len()).then_some(out)
}

// Rows, not outcomes. The host supplies checked forest topology and a
// single full-width feature matrix. Project every view and combine all
// estimates without speculative probes or intermediate JS feature copies.
pub fn forecast(words: &[u32]) -> Option<Vec<u32>> {
    let mut input = crate::Input(words);
    let n = input.next()? as usize;
    let direct = input.next()? as usize;
    let transfer = input.next()? as usize;
    if n > 256 || direct == 0 || direct > 32 || transfer > 13 {
        return None;
    }
    let (features, tail) = input.0.split_at_checked(n * FULL)?;
    input.0 = tail;
    let mut totals = vec![[0., 1.]; n];
    let mut data = vec![];
    for i in 0..direct + transfer {
        let tag = input.next()?;
        let template = input.block()?;
        let width = match tag {
            1 => 510,
            2 => 259,
            3 => 186,
            4 => 465,
            _ => return None,
        };
        if (tag == 4) != (i >= direct) || *template.first()? != width {
            return None;
        }
        data.clear();
        data.extend_from_slice(template);
        for row in features.chunks_exact(FULL) {
            match tag {
                1 => data.extend_from_slice(row),
                2 => {
                    data.extend_from_slice(&row[..55]);
                    data.extend_from_slice(&row[306..])
                }
                3 => data.extend_from_slice(&row[..SHORT]),
                _ => data.extend_from_slice(&row[45..]),
            }
        }
        let predictions = crate::research::score(&data)?;
        if predictions.len() != 2 * n {
            return None;
        }
        for (values, p) in totals.iter_mut().zip(predictions.chunks_exact(2)) {
            let score = f64::from_bits(crate::number(p[0], p[1]));
            if i < direct {
                values[0] += score
            } else {
                values[1] *= 1. - score
            }
        }
    }
    if !input.0.is_empty() {
        return None;
    }
    let mut output = Vec::with_capacity(n * 4);
    for [raw, other] in totals {
        output.extend(crate::pair((raw / direct as f64).to_bits()));
        output.extend(crate::pair(other.to_bits()));
    }
    Some(output)
}
pub fn families(pairs: &V, priority: &V) -> Option<V> {
    let retained = priority.array()?;
    let mut names = std::collections::BTreeMap::new();
    let mut tags = vec![];
    for pair in pairs.array()? {
        let edits = read_edits(pair)?;
        let [a, b] = edits[..] else { return None };
        let mut name = [a.0 / 4, b.0 / 4];
        name.sort();
        let size = names.len();
        let number = *names.entry(name).or_insert(size);
        let pin = retained
            .iter()
            .position(|p| p == pair)
            .map_or(0, |n| retained.len() - n);
        tags.push(V::from(number));
        tags.push(V::from(pin))
    }
    Some(tags.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn model_inputs_are_exact_width_and_never_mix_outcomes() {
        let mut rows = vec![1, 1, 1];
        rows.extend([0; 510]);
        // Template roots and two independent constant leaves.
        rows.extend([
            2, 9, 259, 1, 0, 5, 0, 2, 2, 0, 0, 4, 9, 465, 1, 0, 5, 0, 3, 2, 0, 0,
        ]);
        let scores = forecast(&rows).unwrap();
        assert_eq!(f64::from_bits(crate::number(scores[0], scores[1])), 0.5);
        assert_eq!(f64::from_bits(crate::number(scores[2], scores[3])), 0.25);
        rows[513] = 1;
        assert!(forecast(&rows).is_none());
        rows[513] = 4;
        assert!(forecast(&rows).is_none());
    }
}
