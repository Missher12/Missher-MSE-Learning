//! Closed vocabulary and reproducible input construction for earlier
//! experimental generations. No bank of assessment faults is available here.
use crate::{
    jobs::ask,
    wire::{self, V, record},
};
pub type Code = [u8; 9];
pub const ZERO: Code = [0; 9];
pub const WIDTH: Code = [3, 6, 6, 5, 6, 5, 7, 6, 7];
pub const COLUMNS: [&str; 9] = [
    "mode",
    "outcome",
    "observation identity",
    "objective mix",
    "feedback identity",
    "action mix",
    "result",
    "verified",
    "cost",
];
const IDS: [&[u8; 4]; 6] = [b"0123", b"0012", b"0112", b"0001", b"0101", b"0120"];
const SIDES: [&[u8; 4]; 5] = [b"0000", b"0101", b"0011", b"0110", b"1001"];
const REPLIES: [[u8; 4]; 7] = [
    [0, 1, 2, 0],
    [0, 0, 0, 0],
    [3, 0, 0, 1],
    [0, 3, 2, 1],
    [1, 2, 3, 3],
    [2, 2, 2, 2],
    [1, 1, 0, 0],
];
const CHECKS: [&[u8; 4]; 6] = [b"1111", b"0000", b"1010", b"0111", b"1101", b"1110"];
const PRICES: [[i32; 4]; 7] = [
    [10; 4],
    [0; 4],
    [40, 60, 80, 100],
    [300, -2, 400, 500],
    [15000, 18000, 14000, 16000],
    [-3, 0, -1, 15],
    [0, -2, 0, 0],
];
const OBS: [[u8; 4]; 6] = [
    [0, 0, 1, 1],
    [0, 0, 3, 2],
    [1, 1, 3, 2],
    [0, 0, 0, 0],
    [0, 1, 0, 1],
    [0, 3, 0, 3],
];
pub const MAX: usize = 1 << 17;
pub const PLAN: i32 = 21;
pub const TICK: i32 = 22;
const DRAW: i32 = 23;
pub fn code(v: &V) -> Option<Code> {
    if v.array()?.len() != 9 {
        return None;
    }
    let mut result = ZERO;
    for (i, &max) in WIDTH.iter().enumerate() {
        let n = v[i].id()?;
        if n >= max as usize {
            return None;
        }
        result[i] = n as u8;
    }
    Some(result)
}
pub fn print(c: &Code) -> V {
    V::Array(c.iter().map(|&n| V::from(n as usize)).collect())
}
pub fn suite(c: &[Code]) -> V {
    V::Array(c.iter().map(print).collect())
}
pub fn anchors() -> Vec<Code> {
    let mut list = vec![ZERO];
    for (j, n) in [
        (0, 1),
        (0, 2),
        (1, 1),
        (1, 2),
        (3, 1),
        (4, 1),
        (5, 1),
        (6, 1),
        (6, 2),
        (7, 1),
        (8, 1),
    ] {
        let mut c = ZERO;
        c[j] = n;
        list.push(c)
    }
    list
}
pub fn fixed() -> Vec<Code> {
    let mut codes = anchors();
    for level in 1..8 {
        for (col, &width) in WIDTH.iter().enumerate() {
            if level >= width {
                continue;
            }
            let mut c = ZERO;
            c[col] = level;
            if !codes.contains(&c) {
                codes.push(c)
            }
        }
    }
    for col in 1..WIDTH.len() {
        if codes.len() >= 48 {
            break;
        }
        let mut c = ZERO;
        c[col] = 1;
        c[0] = 1;
        if !codes.contains(&c) {
            codes.push(c)
        }
    }
    codes.truncate(48);
    codes
}
pub struct Draw(pub u32);
impl Draw {
    pub fn next(&mut self, n: usize) -> usize {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        ((self.0 as u64 * n as u64) >> 32) as usize
    }
    pub fn sample(&mut self) -> Option<Vec<Code>> {
        let mut result = anchors();
        for _ in 0..160 {
            let c = WIDTH.map(|n| self.next(n as usize) as u8);
            if !result.contains(&c) {
                result.push(c)
            }
            if result.len() == 48 {
                return Some(result);
            }
        }
        None
    }
}
pub async fn random() -> Option<V> {
    let mut result = anchors();
    for _ in 0..160 {
        let c = code(&ask(DRAW, print(&WIDTH)).await)?;
        if !result.contains(&c) {
            result.push(c)
        }
        if result.len() == 48 {
            return Some(suite(&result));
        }
    }
    None
}
pub fn instantiate(
    c: Code,
    g: usize,
    serial: i64,
    prices: Option<&[usize; 4]>,
    schema: &V,
) -> Option<V> {
    if g >= 5 || schema.items().len() != 10 {
        return None;
    }
    let [
        mode,
        out,
        oid,
        targets,
        fid,
        branches,
        results,
        verified,
        cost,
    ] = c.map(usize::from);
    let mut obs = vec![];
    let mut feedback = vec![];
    for i in 0..4 {
        let price = match PRICES[cost][i] {
            -2 => V::Missing,
            -3 => V::Null,
            n => n.into(),
        };
        let t = (g + usize::from(SIDES[targets][i] == b'1')) % 5;
        obs.push(
            record! {"id"=>format!("o{serial}-{}",IDS[oid][i]-48),"target"=>&schema[t*2]["target"],
            "outcome"=>crate::example::OUTCOMES[OBS[out][i] as usize],"cost"=>&price},
        );
        feedback.push(record!{"id"=>format!("f{serial}-{}",IDS[fid][i]-48),"target"=>&schema[g*2]["target"],
            "action"=>&schema[g*2+usize::from(SIDES[branches][i]==b'1')]["action"],
            "verified"=>CHECKS[verified][i]==b'1',"cost"=>prices.map(|p|V::from(p[i])).unwrap_or(price),
            "result"=>crate::example::RESULTS[REPLIES[results][i]as usize]});
    }
    Some(record! {"mode"=>crate::example::MODES[mode],"observations"=>obs,"feedback"=>feedback})
}
pub fn target(r: &V, schema: &V) -> Option<usize> {
    (0..5).find(|&i| schema[i * 2]["target"] == r["target"])
}
pub fn action(row: &V, schema: &V, g: usize) -> Option<usize> {
    (0..2).find(|&i| schema[g * 2 + i]["action"] == row["action"])
}
pub fn row_mut<'a>(x: &'a mut V, key: &str) -> Option<&'a mut Vec<V>> {
    let V::Object(items) = x else { return None };
    let V::Array(rows) = &mut items.iter_mut().find(|(k, _)| k == key)?.1 else {
        return None;
    };
    Some(rows)
}
pub fn materialize(item: &V, g: usize, serial: i64, schema: &V) -> Option<V> {
    let mut p = [0; 4];
    let price = if item["cost"].none()
        || item["cost"] == V::Bool(false)
        || item["cost"].num() == Some(0.)
        || item["cost"].is("")
    {
        None
    } else {
        let rows = item["cost"].array()?;
        if rows.len() != 4 {
            return None;
        }
        for (i, v) in rows.iter().enumerate() {
            let n = v.id()?;
            if n > MAX {
                return None;
            }
            p[i] = n;
        }
        Some(&p)
    };
    instantiate(code(&item["code"])?, g, serial, price, schema)
}
pub fn rotate(item: &V, g: usize, serial: i64, schema: &V) -> Option<V> {
    if g >= 5 || schema.items().len() != 10 {
        return None;
    }
    if !item["code"].none() {
        return materialize(item, g, serial, schema);
    }
    let mut out = item.clone();
    for (area, prefix) in [("feedback", "f"), ("observations", "o")] {
        let rows = row_mut(&mut out, area)?;
        if rows.len() != 4 {
            return None;
        }
        let mut ids = vec![];
        for r in rows {
            let i = target(r, schema)?;
            let j = (i + g) % 5;
            if !r["action"].none() && !r["action"].is("") {
                let a = action(r, schema, i)?;
                r.set("action", &schema[j * 2 + a]["action"])
            }
            r.set("target", &schema[j * 2]["target"]);
            let k = ids.iter().position(|v| v == &r["id"]).unwrap_or_else(|| {
                ids.push(r["id"].clone());
                ids.len() - 1
            });
            r.set("id", format!("{prefix}{serial}-{k}"));
        }
    }
    Some(out)
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let out = match x[0].id()? {
        0 => suite(&fixed()),
        1 => instantiate(code(&x[1])?, x[2].id()?, x[3].integer()?, None, &x[4])?,
        2 => materialize(&x[1], x[2].id()?, x[3].integer()?, &x[4])?,
        3 => rotate(&x[1], x[2].id()?, x[3].integer()?, &x[4])?,
        _ => return None,
    };
    wire::encode(&out)
}
pub fn strings(items: &[String]) -> V {
    V::Array(items.iter().map(|s| V::from(s.as_str())).collect())
}
pub fn text(v: &V) -> Option<String> {
    String::from_utf16(v.text()?).ok()
}
pub fn add(items: &mut Vec<String>, s: String) {
    if !items.contains(&s) {
        items.push(s)
    }
}
pub async fn checkpoint() {
    ask(TICK, V::Null).await;
    crate::study::guard().await;
}
pub async fn observe(input: &V) -> V {
    ask(PLAN, input.clone()).await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_anchors() {
        let suite = fixed();
        assert_eq!(suite.len(), 48);
        assert_eq!(suite[..12], anchors());
        let mut rng = Draw(123);
        for _ in 0..60 {
            let result = rng.sample().unwrap();
            assert_eq!(result[..12], anchors());
            for c in result {
                assert_eq!(code(&print(&c)), Some(c))
            }
        }
    }
}

// Native projection of the *same* clean selector used by the public entry.
// Historical experiments inspect only these quantities. Labels for synthetic
// actions come from the supplied public schema. User observations never enter.
pub fn evaluate(x: &V, schema: &V) -> Option<Vec<u32>> {
    let m = crate::example::MODES
        .iter()
        .position(|s| x["mode"].is(s))
        .unwrap_or(2);
    let mut data = vec![
        m as u32,
        x["observations"].array()?.len() as u32,
        x["feedback"].array()?.len() as u32,
    ];
    for (name, labels) in [
        ("observations", &crate::example::OUTCOMES),
        ("feedback", &crate::example::RESULTS),
    ] {
        let is_vote = name == "feedback";
        let mut ids = vec![];
        for r in x[name].array()? {
            let g = target(r, schema)?;
            let a = if is_vote { action(r, schema, g)? } else { 0 };
            let id = ids.iter().position(|&v| v == &r["id"]).unwrap_or_else(|| {
                ids.push(&r["id"]);
                ids.len() - 1
            });
            let kind = &r[if is_vote { "result" } else { "outcome" }];
            let k = labels.iter().position(|s| kind.is(s))?;
            let n = if is_vote {
                [0, 1, 3, 2][k]
            } else {
                [0, 2, 1, 3][k]
            };
            let price = r["cost"]
                .integer()
                .filter(|&n| n >= 0)
                .map_or(u64::MAX, |v| v as u64);
            data.extend([
                1 + id as u32,
                g as u32,
                a as u32,
                n,
                r["verified"].yes() as u32,
            ]);
            data.extend(crate::pair(price))
        }
    }
    crate::learning::plan(&data)
}
fn amount(a: &[u32]) -> V {
    let n = crate::number(a[4], a[5]);
    if n == u64::MAX {
        V::Null
    } else {
        V::from(n as f64)
    }
}
pub async fn read(x: &V, config: &V) -> Option<V> {
    if !config["native"].yes() {
        return Some(observe(x).await);
    }
    let schema = &config["schema"];
    let plan = evaluate(x, schema)?;
    let stats = record! {"executions"=>plan[0],"feedback"=>plan[1],"duplicates"=>plan[2],"conflicts"=>plan[3],
    "invalid"=>plan[4],"trimmed"=>plan[5]};
    let mut actions = vec![];
    let mut failures = vec![];
    let mut proposal = V::Null;
    for (i, g) in plan[10..].chunks_exact(25).enumerate() {
        let name = &schema[2 * i]["target"];
        let mut present = g[..4].iter().any(|&n| n != 0);
        let mut blocked = vec![];
        for (j, a) in g[7..].chunks_exact(9).enumerate() {
            let label = &schema[2 * i + j]["action"];
            if plan[6] as usize == actions.len() {
                proposal = record! {"target"=>name,"action"=>label,"gaps"=>g[0],"counterexamples"=>g[1],"score"=>plan[7]as f64/1e6};
            }
            present |= a[..4].iter().any(|&n| n != 0) || a[7] != 0;
            if a[7] != 0 {
                blocked.push(label.clone())
            }
            actions.push(record!{"target"=>name,"action"=>label,"improved"=>a[0],"unchanged"=>a[1],
              "regressed"=>a[2],"unknown"=>a[3],"cost"=>amount(a),"unmeasured"=>a[6],"blocked"=>a[7]!=0,"weight"=>a[8]as f64/1e6})
        }
        if present {
            failures.push(
                record! {"target"=>name,"gaps"=>g[0],"counterexamples"=>g[1],"ok"=>g[2],
                "unknown"=>g[3],"cost"=>amount(g),"unmeasured"=>g[6],"blockedActions"=>blocked},
            )
        }
    }
    Some(
        record! {"stats"=>stats,"proposal"=>proposal,"status"=>crate::example::STATUS[plan[8]as usize],
        "failures"=>failures,"policy"=>record!{"actions"=>actions}},
    )
}

// Fast host projection. Re-use the exact domains used for native search;
// the adapter supplies only ordinals and emits the requested property shape.
pub fn render(words: &[u32]) -> Option<Vec<u32>> {
    let (&[kind, g], data) = words.split_at_checked(2)? else {
        return None;
    };
    if g >= 5 {
        return None;
    }
    if kind == 0 {
        if !matches!(data.len(), 9 | 13)
            || data[..9].iter().zip(WIDTH).any(|(&n, k)| n >= k as u32)
            || data[9..].iter().any(|&n| n > MAX as u32)
        {
            return None;
        }
        let [m, o, a, t, f, s, r, v, c] =
            <[u32; 9]>::try_from(&data[..9]).ok()?.map(|n| n as usize);
        let mut out = vec![m as u32];
        for i in 0..4 {
            let cost = PRICES[c][i] as u32;
            out.extend([
                (IDS[a][i] - 48) as u32,
                (g + (SIDES[t][i] - 48) as u32) % 5,
                OBS[o][i] as u32,
                cost,
                (IDS[f][i] - 48) as u32,
                (SIDES[s][i] - 48) as u32,
                (CHECKS[v][i] - 48) as u32,
                data.get(9 + i).copied().unwrap_or(cost),
                REPLIES[r][i] as u32,
            ]);
        }
        return Some(out);
    }
    if kind != 1 || data.len() != 24 {
        return None;
    }
    let mut out = Vec::with_capacity(24);
    for table in data.chunks_exact(12) {
        let mut seen = vec![];
        for row in table.chunks_exact(3) {
            if row[1] >= 5 || row[2] > 2 {
                return None;
            }
            if !seen.contains(&row[0]) {
                seen.push(row[0])
            }
            out.extend([
                seen.iter().position(|&x| x == row[0])? as u32,
                (row[1] + g) % 5,
                row[2],
            ])
        }
    }
    Some(out)
}
