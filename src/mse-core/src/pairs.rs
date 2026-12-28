//! Generate disjoint two-coordinate interventions. The scheduler receives
//! only the descriptions of untried pairs, never uncharged outcomes.
use crate::{
    example::*,
    jobs::ask,
    reviewer as review,
    study::guard,
    wire::{V, list, record},
};
use std::collections::{BTreeMap, BTreeSet};
const PROBE: i32 = 6;
const TRIAL: i32 = 7;

fn names(a: &str, b: &str) -> String {
    if a < b {
        format!("{a}/{b}")
    } else {
        format!("{b}/{a}")
    }
}
fn value(e: Edit) -> String {
    match e.value() {
        V::Bool(x) => x.to_string(),
        V::Num(n) => n.to_string(),
        V::Text(s) => String::from_utf16_lossy(&s),
        _ => "null".to_string(),
    }
}
struct Pair {
    steps: [Edit; 2],
    features: [String; 5],
}
impl Pair {
    fn new(a: Edit, b: Edit, steps: &[Edit]) -> Self {
        let bound = |e: Edit| u32::from(steps.iter().any(|s| s.row() == e.row()));
        let link = |a: Edit, b: Edit| a.col() == "id" && a.1 == b.row().1;
        let wiring = if a.row() == b.row() {
            "same"
        } else if a.area() != b.area() {
            "cross"
        } else if link(a, b) || link(b, a) {
            "linked"
        } else {
            "apart"
        };
        Self {
            steps: [a, b],
            features: [
                format!("positions={wiring}"),
                format!("fields={}", names(a.col(), b.col())),
                format!("tables={}", names(a.area(), b.area())),
                format!("bound={}", bound(a) + bound(b)),
                format!("values={}", names(&value(a), &value(b))),
            ],
        }
    }
    fn render(&self, i: usize) -> V {
        record! {"index"=>i,"edits"=>write_edits(&self.steps),"features"=>V::Array(self.features.iter().map(|s|V::from(s.as_str())).collect())}
    }
}
async fn pool(x: &V, neutral: &[Edit]) -> Option<Vec<Pair>> {
    let steps = read_edits(&x["steps"])?;
    let t = Board::parse(&x["treatment"], &x["schema"])?;
    let c = Board::parse(&x["contrast"], &x["schema"])?;
    if neutral.len() > 128 {
        return None;
    }
    let mut taken = BTreeSet::from([t.normalized(), c.normalized()]);
    for op in BASE.available(&steps)? {
        taken.insert(t.apply(&[op]).normalized());
        taken.insert(c.apply(&[op]).normalized());
    }
    let mut items = vec![];
    for (i, &a) in neutral.iter().enumerate() {
        if i % 4 == 0 {
            guard().await
        }
        for &b in &neutral[i + 1..] {
            if a.0 == b.0 {
                continue;
            }
            let left = t.apply(&[a, b]).normalized();
            if taken.contains(&left) {
                continue;
            }
            let right = c.apply(&[a, b]).normalized();
            if left == right || taken.contains(&right) {
                continue;
            }
            taken.insert(left);
            taken.insert(right);
            items.push(Pair::new(a, b, &steps));
        }
    }
    Some(items)
}
fn singleton_ops(ops: &V) -> Option<Vec<Edit>> {
    ops.array()?.iter().map(Edit::read).collect()
}
pub async fn candidates(x: &V) -> Option<V> {
    let ops = singleton_ops(&x["singletons"])?;
    Some(V::Array(
        pool(x, &ops)
            .await?
            .iter()
            .enumerate()
            .map(|(i, p)| p.render(i))
            .collect(),
    ))
}
async fn test(steps: &[Edit], group: u32, calls: &mut u32) -> Option<bool> {
    let results = ask(PROBE, list![write_edits(steps), group]).await;
    if results.array()?.len() != 2 {
        return None;
    }
    *calls += 2;
    Some(review::paired_witness(results[0].yes() as u32, results[1].yes() as u32, 0) != 0)
}
async fn controls(x: &V, calls: &mut u32) -> Option<Vec<Edit>> {
    if !test(&[], 0, calls).await? {
        return None;
    }
    let mut ops = vec![];
    for op in BASE.available(&read_edits(&x["steps"])?)? {
        if test(&[op], 0, calls).await? {
            ops.push(op)
        }
    }
    Some(ops)
}
async fn transfer(steps: &[Edit], calls: &mut u32) -> Option<bool> {
    let &[a, b] = steps else { return None };
    for g in 1..5 {
        if !test(&[], g, calls).await?
            || !test(&[a], g, calls).await?
            || !test(&[b], g, calls).await?
            || test(steps, g, calls).await?
        {
            return Some(false);
        }
    }
    Some(true)
}
pub async fn neutral(x: &V) -> Option<V> {
    Some(write_edits(&controls(x, &mut 0).await?))
}
pub async fn replicate(x: &V) -> Option<V> {
    Some(transfer(&read_edits(&x["edits"])?, &mut 0).await?.into())
}
fn label<T: Ord>(labels: &mut BTreeMap<T, u32>, v: T) -> u32 {
    let n = labels.len() as u32;
    *labels.entry(v).or_insert(n)
}
fn infer(samples: &[(&Pair, bool)], logs: &V) -> Option<Vec<V>> {
    let mut words = vec![samples.len() as u32];
    for i in 0..=samples.len() {
        words.extend(crate::pair(logs[i].num()?.to_bits()))
    }
    let mut labels = BTreeMap::new();
    let mut names = vec![];
    for &(item, hit) in samples {
        words.push(hit as u32);
        for term in &item.features {
            let tag = label(&mut labels, term);
            if tag as usize == names.len() {
                names.push(term.as_str())
            }
            words.push(tag)
        }
    }
    let mut rules = vec![];
    for info in review::infer_pairs(&words)?.chunks_exact(6) {
        let a = *names.get(info[0] as usize)?;
        let b = *names.get(info[1] as usize)?;
        let when = if a == b { list![a] } else { list![a, b] };
        rules.push(record! {"when"=>when,"hits"=>info[2],"tried"=>info[3],
        "merit"=>f64::from_bits(crate::number(info[4],info[5]))})
    }
    Some(rules)
}
struct Table {
    labels: BTreeMap<Vec<u16>, u32>,
    rows: Vec<u32>,
}
impl Table {
    fn new(pool: &[Pair]) -> Self {
        let mut labels = BTreeMap::new();
        let mut shapes = BTreeMap::new();
        let mut rows = Vec::with_capacity(7 * pool.len());
        for p in pool {
            let f = &p.features;
            rows.push(label(&mut shapes, (&f[0], &f[1])));
            rows.push(matches!(f[0].as_str(), "positions=same" | "positions=linked") as u32);
            for k in f {
                rows.push(label(&mut labels, k.encode_utf16().collect()))
            }
        }
        Self { labels, rows }
    }
    fn select(&mut self, ids: &[u32], prior: &[V], learned: &[V]) -> Option<(u32, u32)> {
        let mut words = Vec::with_capacity(self.rows.len() + 256);
        words.push(ids.len() as u32);
        for rules in [prior, learned] {
            words.push(rules.len() as u32);
            for r in rules {
                words.extend(crate::pair(r["merit"].num()?.to_bits()));
                let terms = r["when"].array()?;
                words.push(terms.len() as u32);
                for term in terms {
                    words.push(label(&mut self.labels, term.text()?.to_vec()))
                }
            }
        }
        words.push(ids.len() as u32);
        words.extend_from_slice(ids);
        words.extend_from_slice(&self.rows);
        let result = review::select_pair(&words)?;
        Some((result[0], result[1]))
    }
}
pub async fn investigate(x: &V) -> Option<V> {
    let mut calls = 0;
    let ops = if x["singletons"].none() {
        controls(x, &mut calls).await?
    } else {
        singleton_ops(&x["singletons"])?
    };
    investigate_with(x, &ops, calls).await
}
pub async fn investigate_with(x: &V, ops: &[Edit], mut calls: u32) -> Option<V> {
    let items = pool(x, ops).await?;
    let mut table = Table::new(&items);
    let mut ids = vec![];
    let mut samples = vec![];
    let mut learned = vec![];
    let mut examples = vec![];
    let mut reused = 0;
    let mut unconfirmed = 0;
    let prior = if x["noReuse"].yes() {
        &[][..]
    } else {
        x["prior"].items()
    };
    let schedule = &x["schedule"];
    for n in 0..review::pair_count(items.len() as u32) as usize {
        guard().await;
        let (index, reuse) = if schedule.none() {
            table.select(&ids, prior, &learned)?
        } else {
            let i = schedule[n].id()?;
            let item = items.get(i)?;
            let mut merit = 0.;
            for rule in prior {
                if rule["when"]
                    .array()?
                    .iter()
                    .all(|k| item.features.iter().any(|t| k.is(t)))
                {
                    merit += rule["merit"].num()?;
                }
            }
            (i as u32, u32::from(merit > 0.))
        };
        if ids.contains(&index) {
            return None;
        }
        ids.push(index);
        reused += reuse;
        let item = items.get(index as usize)?;
        let violated = !test(&item.steps, 0, &mut calls).await?;
        let hit = violated && transfer(&item.steps, &mut calls).await?;
        if violated && !hit {
            unconfirmed += 1
        }
        if hit {
            examples.push(write_edits(&item.steps))
        }
        if x["notify"].yes() {
            ask(TRIAL,record!{"index"=>index,"hit"=>hit,"violated"=>violated,"edits"=>write_edits(&item.steps)}).await;
        }
        samples.push((item, hit));
        if !examples.is_empty() {
            learned = infer(&samples, &x["logs"])?
        }
    }
    Some(
        record! {"available"=>items.len(),"trials"=>ids.len(),"ids"=>V::Array(ids.into_iter().map(V::from).collect()),
        "examples"=>examples,"rules"=>learned,"unconfirmed"=>unconfirmed,"reused"=>reused,"calls"=>calls,"singletonOps"=>ops.len()},
    )
}

// A and B can be individually distinct despite an identical joint input.
// Deduplicate only identical four-arm comparisons and keep the historical
// disjoint prefix intact. Intern the normalized 33 fields by exact equality.
pub async fn proposals(x: V) -> Option<V> {
    let steps = read_edits(&x["steps"])?;
    let t = Board::parse(&x["treatment"], &x["schema"])?;
    let c = Board::parse(&x["contrast"], &x["schema"])?;
    let ops = BASE.available(&steps)?;
    let mut boards = BTreeMap::new();
    let mut key = |edits: &[Edit]| {
        [t, c].map(|s| {
            let n = boards.len();
            *boards.entry(s.apply(edits).normalized()).or_insert(n)
        })
    };
    let mut reserved = BTreeSet::from(key(&[]));
    let singles = ops
        .iter()
        .map(|op| {
            let pair = key(&[*op]);
            reserved.extend(pair);
            pair
        })
        .collect::<Vec<_>>();
    let mut occupied = reserved.clone();
    let mut pairs = BTreeSet::new();
    let mut seen = BTreeSet::new();
    let mut rows = vec![];
    let mut aliases = vec![];
    let mut same = 0;
    for (i, &a) in ops.iter().enumerate() {
        if i % 4 == 0 {
            guard().await
        }
        for (j, &b) in ops.iter().enumerate().skip(i + 1) {
            if a.0 == b.0 {
                continue;
            }
            let pair = key(&[a, b]);
            let [l, r] = pair;
            if reserved.contains(&l) || reserved.contains(&r) || l == r {
                continue;
            }
            let sig = (pair, singles[i].min(singles[j]), singles[i].max(singles[j]));
            if seen.contains(&sig) {
                same += 1;
                continue;
            }
            let dest = if occupied.contains(&l) || occupied.contains(&r) {
                if !pairs.contains(&pair) {
                    continue;
                }
                &mut aliases
            } else {
                occupied.extend(pair);
                pairs.insert(pair);
                &mut rows
            };
            let f = Pair::new(a, b, &steps).features;
            dest.push(list![i, j, V::Array(f.into_iter().map(V::from).collect())]);
            seen.insert(sig);
        }
    }
    let original = rows.len();
    rows.append(&mut aliases);
    Some(record! {"rows"=>rows,"ops"=>write_edits(&ops),"original"=>original,"identical"=>same})
}
