//! Numerical experiments. A plateau is accepted only after observing both
//! edges and checking monotonicity. The planner's thresholds are not inputs.
use crate::{
    jobs::ask,
    laboratory::*,
    study::guard,
    wire::{self, V, list, record},
};
use std::collections::{BTreeMap, BTreeSet};
const SAMPLE: i32 = 24;
const STRINGIFY: i32 = 25;
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct Recipe(Code, Option<[usize; 4]>);
impl Recipe {
    fn edit(self, joint: bool, n: usize) -> Self {
        Self(self.0, Some(if joint { [n; 4] } else { [n, 0, 0, 0] }))
    }
    fn render(self) -> V {
        let mut result = record! {"code"=>print(&self.0)};
        if let Some(c) = self.1 {
            result.set("cost", V::Array(c.map(V::from).to_vec()))
        }
        result
    }
}
fn recipes(items: &[Recipe]) -> V {
    V::Array(items.iter().map(|i| i.render()).collect())
}
#[derive(Clone)]
struct Point {
    weights: Vec<V>,
    choice: V,
}
struct Reading {
    facts: [usize; 4],
    features: Vec<String>,
    signature: Option<V>,
    point: Point,
}
#[derive(Default)]
struct Bank {
    facts: BTreeMap<Vec<u32>, usize>,
    cache: BTreeMap<Recipe, Reading>,
}
fn counted(a: &V, k: &str) -> bool {
    a[k].num().is_some_and(|n| n != 0.)
}
fn interactions(input: &V, out: &V) -> Option<Vec<String>> {
    let mut result = vec![];
    for (prefix, name) in [("o", "observations"), ("f", "feedback")] {
        let rows = input[name].array()?;
        for (i, b) in rows.iter().enumerate() {
            for a in &rows[..i] {
                if a["id"] != b["id"] {
                    continue;
                }
                let V::Object(fields) = a else { return None };
                for (k, v) in fields {
                    if *v != b[k.as_str()] {
                        add(&mut result, format!("{prefix} conflict {k}"))
                    }
                }
                if prefix == "f" {
                    add(
                        &mut result,
                        format!("f {}/{}", text(&a["result"])?, text(&b["result"])?),
                    )
                }
            }
        }
    }
    for action in out["policy"]["actions"].array()? {
        if action["blocked"].yes() {
            add(
                &mut result,
                format!("blocked {}", action["regressed"].num()?),
            )
        }
        if ["improved", "unchanged", "regressed"]
            .iter()
            .any(|k| counted(action, k))
            && counted(action, "unknown")
        {
            add(&mut result, "mixed votes".into())
        }
        if counted(action, "unmeasured") && action["cost"] != V::Null {
            add(&mut result, "mixed charges".into())
        }
    }
    for (term, label) in [("regressed", "loss"), ("improved", "gain")] {
        if input["feedback"]
            .items()
            .iter()
            .any(|a| !a["verified"].yes() && a["result"].is(term))
        {
            add(&mut result, format!("untrusted {label}"))
        }
    }
    Some(result)
}
impl Bank {
    fn intern(&mut self, v: V) -> Option<usize> {
        let key = wire::encode(&v)?;
        let n = self.facts.len();
        Some(*self.facts.entry(key).or_insert(n))
    }
    async fn inspect(&mut self, t: Recipe, x: &V) -> Option<&Reading> {
        if !self.cache.contains_key(&t) {
            guard().await;
            if self.cache.len() >= 4096 {
                return None;
            }
            let input = instantiate(t.0, 0, 0, t.1.as_ref(), &x["schema"])?;
            let out = read(&input, x).await?;
            let actions = out["policy"]["actions"].array()?;
            let p = &out["proposal"];
            let mut obs = out["failures"].array()?.to_vec();
            for row in &mut obs {
                if let V::Object(fields) = row {
                    fields.retain(|(k, _)| k != "blockedActions")
                }
            }
            let used = actions
                .iter()
                .filter(|r| {
                    r["blocked"].yes()
                        || ["improved", "unchanged", "unknown", "regressed"]
                            .iter()
                            .any(|k| counted(r, k))
                })
                .cloned()
                .collect();
            let facts = [
                self.intern(list!["accounting", &out["stats"]])?,
                self.intern(list!["observations", obs])?,
                self.intern(list!["feedback", V::Array(used)])?,
                self.intern(list![
                    "decision",
                    &input["mode"],
                    &out["status"],
                    p["target"].maybe(),
                    p["action"].maybe(),
                    p["score"].maybe()
                ])?,
            ];
            let signature = (input["mode"].is("adaptive")
                && !p.none()
                && !counted(&out["stats"], "duplicates")
                && actions.iter().any(|a| {
                    !a["blocked"].yes() && (counted(a, "improved") || counted(a, "unchanged"))
                }))
            .then(|| {
                V::Array(
                    actions
                        .iter()
                        .map(|r| {
                            list![
                                &r["improved"],
                                &r["unchanged"],
                                &r["unknown"],
                                &r["blocked"]
                            ]
                        })
                        .collect(),
                )
            });
            let point = Point {
                weights: actions.iter().map(|r| r["weight"].clone()).collect(),
                choice: list![p["target"].maybe(), p["action"].maybe()],
            };
            self.cache.insert(
                t,
                Reading {
                    facts,
                    features: interactions(&input, &out)?,
                    signature,
                    point,
                },
            );
        }
        self.cache.get(&t)
    }
    fn union(&self, items: &[Recipe]) -> BTreeSet<usize> {
        items.iter().flat_map(|t| self.cache[t].facts).collect()
    }
    async fn compress(&mut self, basis: &[Recipe], x: &V) -> Option<Vec<Recipe>> {
        let mut pending = basis[12..].to_vec();
        let mut merged = BTreeSet::new();
        for (i, a) in basis.iter().enumerate() {
            if i % 5 == 0 {
                checkpoint().await
            }
            for b in &basis[i + 1..] {
                if (0..9).any(|k| a.0[k] != 0 && b.0[k] != 0) {
                    continue;
                }
                let t = Recipe(std::array::from_fn(|k| a.0[k] | b.0[k]), None);
                if merged.insert(t) {
                    pending.push(t)
                }
                self.inspect(t, x).await?;
            }
        }
        for &t in basis {
            self.inspect(t, x).await?;
        }
        let mut wanted = self.union(basis);
        let mut kept = basis[..12].to_vec();
        for f in self.union(&kept) {
            wanted.remove(&f);
        }
        while !wanted.is_empty() {
            let (mut best, mut count) = (None, 0);
            for (i, t) in pending.iter().enumerate() {
                let n = self.cache[t]
                    .facts
                    .iter()
                    .filter(|v| wanted.contains(*v))
                    .count();
                if n > count {
                    count = n;
                    best = Some(i)
                }
            }
            let t = pending.remove(best?);
            for f in self.cache[&t].facts {
                wanted.remove(&f);
            }
            kept.push(t);
        }
        Some(kept)
    }
}
struct Event {
    field: Option<usize>,
    x: usize,
}
impl Event {
    fn name(&self) -> &'static str {
        if self.field.is_some() {
            "weight"
        } else {
            "choice"
        }
    }
    fn append(&self, row: &mut V) {
        row.set("field", self.name());
        if let Some(i) = self.field {
            row.set("i", i)
        }
        row.set("x", self.x);
    }
}
struct Scan<'a> {
    source: Option<(&'a mut Bank, Recipe, bool, &'a V)>,
    limit: usize,
    seen: BTreeMap<usize, Point>,
}
impl Scan<'_> {
    async fn sample(&mut self, n: usize) -> Option<Point> {
        if n > self.limit {
            return None;
        }
        if let Some(p) = self.seen.get(&n) {
            return Some(p.clone());
        }
        let point = if let Some((bank, recipe, both, x)) = &mut self.source {
            bank.inspect(recipe.edit(*both, n), x).await?.point.clone()
        } else {
            let y = ask(SAMPLE, n.into()).await;
            Point {
                weights: y["weights"].array()?.to_vec(),
                choice: y["choice"].clone(),
            }
        };
        self.seen.insert(n, point.clone());
        Some(point)
    }
    async fn first(
        &mut self,
        mut lo: usize,
        mut hi: usize,
        changed: impl Fn(&Point) -> bool,
    ) -> Option<usize> {
        if changed(&self.sample(lo).await?) || !changed(&self.sample(hi).await?) {
            return None;
        }
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            if changed(&self.sample(mid).await?) {
                hi = mid
            } else {
                lo = mid
            }
        }
        Some(hi)
    }
    async fn events(&mut self) -> Option<Vec<Event>> {
        let n = self.limit;
        let mut points = vec![0];
        let mut k = 1;
        while k < n {
            points.push(k);
            k = k.checked_mul(2)?
        }
        points.push(n);
        let mut events = vec![];
        let end = self.sample(n).await?;
        for (i, tail) in end.weights.iter().enumerate() {
            let same = |p: &Point| p.weights.get(i) == Some(tail);
            let start = self.sample(0).await?;
            if same(&start) || n == 0 || !same(&self.sample(n - 1).await?) {
                continue;
            }
            let mut values = Vec::with_capacity(points.len());
            for &k in &points {
                values.push(self.sample(k).await?.weights.get(i)?.num()?)
            }
            let sign = tail.num()? - values[0];
            if values.windows(2).any(|w| sign * (w[1] - w[0]) < 0.) {
                continue;
            }
            let x = self.first(0, n, same).await?;
            if x > 1
                && x < n - 1
                && same(&self.sample(x + 1).await?)
                && !same(&self.sample(x - 1).await?)
            {
                events.push(Event { field: Some(i), x })
            }
        }
        for interval in points.windows(2) {
            let lo = interval[0];
            let hi = interval[1];
            let start = self.sample(lo).await?.choice;
            if start == self.sample(hi).await?.choice {
                continue;
            }
            let x = self.first(lo, hi, |p| p.choice != start).await?;
            if x > 0 && x < n && self.sample(x).await?.choice == self.sample(x + 1).await?.choice {
                events.push(Event { field: None, x })
            }
        }
        Some(events)
    }
}
pub async fn scan(x: V) -> Option<V> {
    let mut scan = Scan {
        source: None,
        limit: x.id()?,
        seen: BTreeMap::new(),
    };
    let events = V::Array(
        scan.events()
            .await?
            .iter()
            .map(|e| {
                let mut row = record! {};
                e.append(&mut row);
                row
            })
            .collect(),
    );
    Some(record! {"events"=>events,"samples"=>scan.seen.len()})
}
struct Candidate {
    t: Recipe,
    numeric: bool,
    features: Vec<String>,
}
#[derive(Default)]
struct Pool {
    items: Vec<Candidate>,
    positions: BTreeMap<Recipe, usize>,
}
impl Pool {
    async fn insert(
        &mut self,
        t: Recipe,
        numeric: bool,
        kept: &[Recipe],
        bank: &mut Bank,
        x: &V,
    ) -> Option<()> {
        if !kept.contains(&t) && !self.positions.contains_key(&t) {
            let features = bank.inspect(t, x).await?.features.clone();
            self.positions.insert(t, self.items.len());
            self.items.push(Candidate {
                t,
                numeric,
                features,
            })
        }
        Some(())
    }
    fn assemble(&self, compact: &[Recipe], bank: &Bank, numeric: bool) -> Option<Vec<Recipe>> {
        let mut selected = compact.to_vec();
        let mut covered: BTreeSet<&str> = compact
            .iter()
            .flat_map(|t| bank.cache[t].features.iter().map(String::as_str))
            .collect();
        let mut available = self
            .items
            .iter()
            .filter(|c| numeric || !c.numeric)
            .collect::<Vec<_>>();
        while selected.len() < 48 {
            let (mut best, mut score) = (None, -1);
            for (i, candidate) in available.iter().enumerate() {
                let mut value = 0;
                for f in &candidate.features {
                    if !covered.contains(f.as_str()) {
                        value += if f.starts_with("global ") {
                            20
                        } else if f.starts_with("local ") {
                            2
                        } else {
                            1
                        }
                    }
                }
                if value > score {
                    score = value;
                    best = Some(i)
                }
            }
            let chosen = available.remove(best?);
            selected.push(chosen.t);
            covered.extend(chosen.features.iter().map(String::as_str));
        }
        Some(selected)
    }
}
pub async fn discover(x: V) -> Option<V> {
    let base = fixed()
        .into_iter()
        .map(|c| Recipe(c, None))
        .collect::<Vec<_>>();
    let mut bank = Bank::default();
    let compact = bank.compress(&base, &x).await?;
    let mut draw = Draw(0x5eed);
    let mut candidates = vec![];
    for _ in 0..8 {
        checkpoint().await;
        candidates.extend(draw.sample()?.into_iter().skip(12).map(|c| Recipe(c, None)))
    }
    let mut pool = Pool::default();
    for t in candidates {
        pool.insert(t, false, &compact, &mut bank, &x).await?;
    }
    let previous = bank.cache.len();
    let mut discoveries = vec![];
    let mut contexts = vec![];
    for &t in &base {
        let Some(signature) = bank.cache[&t].signature.clone() else {
            continue;
        };
        if contexts.contains(&signature) {
            continue;
        }
        contexts.push(signature);
        if contexts.len() > 6 {
            break;
        }
        for (axis, joint) in [("joint", true), ("single", false)] {
            checkpoint().await;
            let (events, samples) = {
                let mut s = Scan {
                    source: Some((&mut bank, t, joint, &x)),
                    limit: MAX,
                    seen: BTreeMap::new(),
                };
                (s.events().await?, s.seen.len())
            };
            for e in events {
                let n = e.x;
                let mut details = vec![];
                for v in [n - 1, n, n + 1] {
                    let p = &bank.inspect(t.edit(joint, v), &x).await?.point;
                    details.push(if let Some(i) = e.field {
                        p.weights[i].clone()
                    } else {
                        ask(STRINGIFY, p.choice.clone()).await
                    });
                }
                if details[0] == details[1] || details[1] != details[2] {
                    return None;
                }
                let mut row = record! {"axis"=>axis,"code"=>print(&t.0)};
                e.append(&mut row);
                row.set("details", details);
                row.set("samples", samples);
                discoveries.push(row);
                for (pos, price) in [("before", n - 1), ("at", n), ("after", n + 1), ("far", MAX)] {
                    let item = t.edit(joint, price);
                    pool.insert(item, true, &compact, &mut bank, &x).await?;
                    if let Some(&i) = pool.positions.get(&item) {
                        let features = &mut pool.items[i].features;
                        add(features, format!("local {axis} {} {pos}", e.name()));
                        add(features, format!("global {} {pos}", e.name()));
                    }
                }
            }
        }
    }
    let suite = pool.assemble(&compact, &bank, true)?;
    let plain = pool.assemble(&compact, &bank, false)?;
    let facts = bank.union(&base);
    if !facts.is_subset(&bank.union(&suite)) {
        return None;
    }
    for s in [&suite, &plain] {
        if s[..12] != base[..12] || s.iter().collect::<BTreeSet<_>>().len() != 48 {
            return None;
        }
    }
    guard().await;
    let all = V::Array(pool.items.iter().map(|c| c.t.render()).collect());
    Some(
        record! {"schema"=>2,"checks"=>bank.cache.len(),"priorChecks"=>previous,"compact"=>recipes(&compact),
        "plain"=>recipes(&plain),"suite"=>recipes(&suite),"pool"=>all,"discoveries"=>discoveries,"preserved"=>facts.len()},
    )
}
