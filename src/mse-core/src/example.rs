//! Compact, typed experiment ledger. The selector and this interpreter
//! share the same Rust policy. Only closed synthetic edits can reach it.
//! Absolute identifiers, source paths and findings from the judge are absent.
use crate::{
    learning, programs,
    wire::{self, V, list, record},
};

pub const MODES: [&str; 3] = ["adaptive", "fixed", "paused"];
pub const RESULTS: [&str; 4] = ["improved", "unchanged", "unknown", "regressed"];
pub const OUTCOMES: [&str; 4] = ["gap", "ok", "counterexample", "unknown"];
const COSTS: [u32; 7] = [u32::MAX, 0, 10, 60, 512, 10000, 16384];
pub const STATUS: [&str; 4] = ["waiting", "proposed", "blocked", "paused"];
const WINNER: [&str; 3] = ["none", "local", "other"];
pub const COLS: [&str; 9] = [
    "target", "id", "outcome", "id", "action", "result", "verified", "cost", "mode",
];
pub const AREAS: [&str; 9] = ["o", "o", "o", "f", "f", "f", "f", "f", "m"];
pub const KEYS: [&str; 13] = [
    "mode",
    "status",
    "winner",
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
pub const BASE: Board = Board([
    0, 0, 0, 0, 0, 1, 2, 3, 0, 0, 1, 1, 0, 1, 2, 3, 0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 0, 0, 2, 2, 2, 2,
    0,
]);
fn pos(names: &[&str], x: &V) -> Option<u32> {
    names.iter().position(|name| x.is(name)).map(|i| i as u32)
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Edit(pub u32, pub u32);
impl Edit {
    pub fn col(self) -> &'static str {
        COLS[self.0 as usize / 4]
    }
    pub fn area(self) -> &'static str {
        AREAS[self.0 as usize / 4]
    }
    pub fn row(self) -> (&'static str, u32) {
        (self.area(), self.0 % 4)
    }
    pub fn value(self) -> V {
        let v = self.1 as usize;
        match self.0 / 4 {
            2 => OUTCOMES[v].into(),
            5 => RESULTS[v].into(),
            6 => (v == 0).into(),
            7 if v == 0 => V::Null,
            7 => COSTS[v].into(),
            8 => MODES[v].into(),
            _ => v.into(),
        }
    }
    pub fn write(self) -> V {
        list![self.area(), self.0 % 4, self.col(), self.value()]
    }
    pub fn checked(field: usize, row: usize, v: &V) -> Option<Edit> {
        if row >= 4 {
            return None;
        }
        let k = (field * 4 + row) as u32;
        let choice = match field {
            2 => pos(&OUTCOMES, v)?,
            5 => pos(&RESULTS, v)?,
            6 => match v {
                V::Bool(b) => u32::from(!b),
                _ => return None,
            },
            7 if *v == V::Null => 0,
            7 => {
                COSTS
                    .iter()
                    .enumerate()
                    .skip(1)
                    .find(|&(_, &x)| v.num() == Some(x as f64))?
                    .0 as u32
            }
            8 => pos(&MODES, v)?,
            _ => u32::try_from(v.id()?).ok()?,
        };
        programs::valid(k, choice).then_some(Edit(k, choice))
    }
    pub fn read(v: &V) -> Option<Edit> {
        if v.array()?.len() != 4 {
            return None;
        }
        let f = (0..9).find(|&n| v[0].is(AREAS[n]) && v[2].is(COLS[n]))?;
        Self::checked(f, v[1].id()?, &v[3])
    }
}
pub fn read_edits(v: &V) -> Option<Vec<Edit>> {
    let rows = v.array()?;
    if rows.len() > 16 {
        return None;
    }
    rows.iter().map(Edit::read).collect()
}
pub fn write_edits(v: &[Edit]) -> V {
    V::Array(v.iter().map(|e| e.write()).collect())
}
pub fn remove(v: &[Edit], i: usize) -> Vec<Edit> {
    v.iter()
        .enumerate()
        .filter_map(|(j, &e)| (i != j).then_some(e))
        .collect()
}
pub fn transcribe(x: &V, catalog: &V) -> Option<Vec<Edit>> {
    let mut out = vec![];
    let mut add = |field, row, value: &V| {
        let e = Edit::checked(field, row, value)?;
        if BASE.0[e.0 as usize] != e.1 {
            out.push(e)
        }
        Some(())
    };
    add(8, 0, &x["mode"])?;
    let target = &x["feedback"][0]["target"];
    let primary = if target.none() {
        &x["observations"][0]["target"]
    } else {
        target
    };
    for (key, fields) in [("observations", 0..3), ("feedback", 3..8)] {
        let rows = x[key].array()?;
        if rows.len() > 4 {
            return None;
        }
        for (i, row) in rows.iter().enumerate() {
            for f in fields.clone() {
                let val = match f {
                    0 => V::from(usize::from(&row["target"] != primary)),
                    1 | 3 => V::from(rows[..=i].iter().position(|a| a["id"] == row["id"])?),
                    4 => V::from(
                        catalog
                            .items()
                            .iter()
                            .filter(|a| a["target"] == row["target"])
                            .position(|a| a["action"] == row["action"])?,
                    ),
                    7 => row["cost"].maybe(),
                    _ => row[COLS[f]].clone(),
                };
                add(f, i, &val)?;
            }
        }
    }
    Some(out)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Board(pub [u32; 33]);
impl Board {
    pub fn apply(mut self, steps: &[Edit]) -> Self {
        for &Edit(k, v) in steps {
            self.0[k as usize] = v
        }
        self
    }
    pub fn available(self, used: &[Edit]) -> Option<Vec<Edit>> {
        Some(
            programs::primitives(&self.0)?
                .chunks_exact(2)
                .filter(|e| !used.iter().any(|s| s.0 == e[0]))
                .map(|e| Edit(e[0], e[1]))
                .collect(),
        )
    }
    pub fn normalized(mut self) -> Self {
        for start in [4, 12] {
            let mut ids = [u32::MAX; 4];
            let mut next = 0;
            for v in &mut self.0[start..start + 4] {
                let id = &mut ids[*v as usize];
                if *id == u32::MAX {
                    *id = next;
                    next += 1
                }
                *v = *id
            }
        }
        self
    }
    pub fn render(self, schema: &V) -> V {
        let x = self.0;
        let mut o = Vec::with_capacity(4);
        let mut f = Vec::with_capacity(4);
        for i in 0..4 {
            o.push(
                record! {"id"=>format!("o0-{}",x[i+4]),"target"=>&schema[2*x[i] as usize]["target"],
                "outcome"=>OUTCOMES[x[8+i] as usize],"cost"=>10},
            );
            f.push(
                record! {"id"=>format!("f0-{}",x[i+12]),"target"=>&schema[0]["target"],
                "action"=>&schema[x[16+i] as usize]["action"],"verified"=>x[i+24]==0,
                "cost"=>Edit(28,x[28+i]).value(),"result"=>RESULTS[x[20+i] as usize]},
            );
        }
        record! {"mode"=>MODES[x[32]as usize],"observations"=>o,"feedback"=>f}
    }
    // A legacy record may not be representable in the 33-coordinate dialect.
    // Only a lossless match may share memo entries or reserved positions.
    pub fn parse(x: &V, schema: &V) -> Option<Self> {
        let mut b = BASE;
        b.0[32] = pos(&MODES, &x["mode"])?;
        for i in 0..4 {
            let a = &x["observations"][i];
            let r = &x["feedback"][i];
            b.0[i] = u32::from(a["target"] != schema[0]["target"]);
            b.0[i + 4] = u32::from(*a["id"].text()?.last()?).checked_sub(48)?;
            b.0[i + 8] = pos(&OUTCOMES, &a["outcome"])?;
            b.0[i + 12] = u32::from(*r["id"].text()?.last()?).checked_sub(48)?;
            if b.0[i + 4] >= 4 || b.0[i + 12] >= 4 {
                return None;
            }
            b.0[i + 16] = u32::from(r["action"] != schema[0]["action"]);
            b.0[i + 20] = pos(&RESULTS, &r["result"])?;
            b.0[i + 24] = u32::from(!r["verified"].yes());
            b.0[i + 28] = Edit::checked(7, i, &r["cost"])?.1;
        }
        (b.render(schema) == *x).then_some(b)
    }
    pub fn evaluate(self) -> Option<Facts> {
        let x = self.0;
        let mut rows = [0; 59];
        rows[..3].copy_from_slice(&[x[32], 4, 4]);
        for i in 0..4 {
            let obs = 3 + i * 7;
            rows[obs..obs + 7].copy_from_slice(&[
                1 + x[4 + i],
                x[i],
                0,
                [0, 2, 1, 3][x[i + 8] as usize],
                0,
                10,
                0,
            ]);
            let fb = obs + 28;
            let cost = COSTS[x[28 + i] as usize];
            rows[fb..fb + 7].copy_from_slice(&[
                1 + x[i + 12],
                0,
                x[i + 16],
                [0, 1, 3, 2][x[i + 20] as usize],
                u32::from(x[24 + i] == 0),
                cost,
                if cost == u32::MAX { u32::MAX } else { 0 },
            ]);
        }
        let plan = learning::plan(&rows)?;
        let winner = match plan[6] {
            u32::MAX => 0,
            0 | 1 => 1,
            _ => 2,
        };
        let mut values = [
            x[32], plan[8], winner, 0, plan[3], plan[2], 0, plan[1], plan[0], 0, 0, 0, 0,
        ];
        for (i, group) in plan[10..].chunks_exact(25).enumerate() {
            let mut present = group[..4].iter().any(|&n| n > 0);
            for action in group[7..].chunks_exact(9) {
                present |= action[7] > 0 || action[..4].iter().any(|&n| n > 0);
                if i == 0 {
                    values[3] += action[7];
                    values[9] += action[3];
                    values[10] += action[2];
                    values[11] += action[6];
                    values[12] += u32::from(action[7] != 0 && action[2] == 0)
                }
            }
            values[6] += u32::from(present)
        }
        Some(Facts(values))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Facts(pub [u32; 13]);
impl Facts {
    pub fn read(x: &V) -> Option<Self> {
        let mut v = [0; 13];
        v[0] = pos(&MODES, &x["mode"])?;
        v[1] = pos(&STATUS, &x["status"])?;
        v[2] = pos(&WINNER, &x["winner"])?;
        for i in 3..13 {
            v[i] = u32::try_from(x[KEYS[i]].id()?).ok()?
        }
        Some(Facts(v))
    }
    pub fn at(self, i: usize) -> V {
        let n = self.0[i] as usize;
        match i {
            0 => MODES[n].into(),
            1 => STATUS[n].into(),
            2 => WINNER[n].into(),
            _ => n.into(),
        }
    }
    pub fn write(self) -> V {
        V::Object(
            KEYS.iter()
                .enumerate()
                .map(|(i, k)| (k.to_string(), self.at(i)))
                .collect(),
        )
    }
    pub fn changes(self, to: Self) -> Vec<V> {
        (0..13)
            .filter(|&i| self.0[i] != to.0[i])
            .map(|i| KEYS[i].into())
            .collect()
    }
}
fn project(mode: &V, out: &V, goal: &V) -> Option<V> {
    let proposal = &out["proposal"];
    let winner = if proposal.none() {
        "none"
    } else if &proposal["target"] == goal {
        "local"
    } else {
        "other"
    };
    let stats = &out["stats"];
    let (mut blocked, mut incomplete, mut unknown, mut losses, mut missing) = (0, 0, 0., 0., 0.);
    for row in out["policy"]["actions"]
        .array()?
        .iter()
        .filter(|r| &r["target"] == goal)
    {
        if row["blocked"].yes() {
            blocked += 1;
            if row["regressed"].num().unwrap_or(0.) == 0. {
                incomplete += 1
            }
        }
        unknown += row["unknown"].num().unwrap_or(f64::NAN);
        losses += row["regressed"].num().unwrap_or(f64::NAN);
        missing += row["unmeasured"].num().unwrap_or(f64::NAN)
    }
    Some(
        record! {"mode"=>mode,"status"=>&out["status"],"winner"=>winner,"blocked"=>blocked,
        "disagreement"=>&stats["conflicts"],"duplicates"=>&stats["duplicates"],
        "goals"=>out["failures"].array()?.len(),"evidence"=>&stats["feedback"],"observations"=>&stats["executions"],
        "unknown"=>unknown,"losses"=>losses,"missing"=>missing,"incomplete"=>incomplete},
    )
}
fn intern<'a>(bank: &mut Vec<&'a V>, key: &'a V) -> usize {
    if let Some(i) = bank.iter().position(|&v| v == key) {
        i
    } else {
        bank.push(key);
        bank.len() - 1
    }
}
pub fn pattern(x: &V, n: usize) -> Option<V> {
    if !(2..=4).contains(&n) {
        return None;
    }
    let mut ids = vec![];
    let mut actions = vec![];
    let mut rows = vec![];
    for row in x["feedback"].array()?.iter().take(n) {
        let id = intern(&mut ids, &row["id"]);
        let role = intern(&mut actions, &row["action"]);
        let kind = if row["verified"].yes() {
            row["result"].clone()
        } else {
            "unverified".into()
        };
        rows.push(list![id, role, kind]);
    }
    Some(rows.into())
}
pub fn matches(x: &V, lens: &V) -> Option<bool> {
    Some(lens["mode"] == x["mode"] && pattern(x, lens["rows"].array()?.len())? == lens["rows"])
}
pub fn holds(projected: &V, condition: &V) -> Option<bool> {
    Some(condition.array()?.iter().all(|pair| {
        KEYS.iter()
            .any(|k| pair[0].is(k) && projected[*k] == pair[1])
    }))
}
pub fn relation(x: &V, facts: &V, method: &V) -> Option<bool> {
    if method["lens"].none() {
        holds(facts, &method["target"])
    } else {
        matches(x, &method["lens"])
    }
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let args = wire::decode(words)?;
    let x = &args[1];
    let out = match args[0].id()? {
        0 => write_edits(&transcribe(x, &args[2])?),
        1 => project(x, &args[2], &args[3])?,
        2 => pattern(x, args[2].id()?)?,
        3 => holds(x, &args[2])?.into(),
        4 => relation(x, &args[2], &args[3])?.into(),
        5 => Board::parse(x, &args[2])?.evaluate()?.write(),
        6 => V::Array(KEYS.iter().map(|&k| V::from(k)).collect()),
        _ => return None,
    };
    wire::encode(&out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_legal_neighbours_roundtrip_and_rebind_only_the_identifiers() {
        let schema = list![
            record! {"target"=>"a","action"=>"one"},
            record! {"target"=>"a","action"=>"two"},
            record! {"target"=>"b"}
        ];
        let edits = BASE.available(&[]).unwrap();
        for &a in &edits {
            assert_eq!(Edit::read(&a.write()), Some(a));
            for &b in &edits {
                let board = BASE.apply(&[a, b]);
                let normal = board.normalized();
                assert_eq!(board.evaluate().unwrap(), normal.evaluate().unwrap());
                assert_eq!(normal.normalized(), normal);
                assert_eq!(Board::parse(&board.render(&schema), &schema), Some(board));
            }
        }
        let mut legacy = BASE.render(&schema);
        legacy.set("other", V::Null);
        assert!(Board::parse(&legacy, &schema).is_none());
    }
}
