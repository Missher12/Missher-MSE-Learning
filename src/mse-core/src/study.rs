//! Proposal synthesis. Search, minimisation, evidence ownership and the
//! held-out judge are separate. Observations come only from a clean selector.
//! Ranking can see neither the probe labels nor any held-out result.
use crate::{
    example::*,
    hypotheses as h,
    jobs::*,
    pairs, programs, reviewer as r,
    wire::{V, list, record},
};
use std::collections::{BTreeMap, BTreeSet};
const SOURCES: [&str; 5] = ["history", "atom", "interaction", "refute", "joint"];
const END: u32 = u32::MAX;
pub async fn execute(kind: usize, input: V) -> Option<V> {
    match kind {
        0 => synthesize(&crate::curriculum::prepare(&input)?).await,
        1 => induce(&crate::curriculum::prepare(&input)?).await,
        2 => challenge(&input).await,
        3 => pairs::candidates(&input).await,
        4 => pairs::investigate(&input).await,
        5 => pairs::neutral(&input).await,
        6 => pairs::replicate(&input).await,
        _ => None,
    }
}
pub async fn guard() {
    ask(GUARD, V::Null).await;
}
async fn pause() {
    ask(PAUSE, V::Null).await;
}
/// Noncanonical historic witnesses are charged, even when their projection
/// is identical to a new observation. Memoisation is always per search.
struct Ledger<'a> {
    schema: &'a V,
    native: bool,
    normalized: bool,
    answers: BTreeMap<Board, Facts>,
    calls: u32,
}
impl<'a> Ledger<'a> {
    fn new(x: &'a V, normalized: bool) -> Self {
        Self {
            schema: &x["schema"],
            native: x["native"].yes(),
            normalized,
            answers: BTreeMap::new(),
            calls: 0,
        }
    }
    async fn debit(&mut self) -> Option<()> {
        if self.calls % 32 == 0 {
            guard().await
        }
        if self.calls >= 5600 {
            return None;
        }
        self.calls += 1;
        Some(())
    }
    async fn read(&mut self, b: Board) -> Option<Facts> {
        let key = if self.normalized { b.normalized() } else { b };
        if let Some(&f) = self.answers.get(&key) {
            return Some(f);
        }
        self.debit().await?;
        let value = if self.native {
            b.evaluate()?
        } else {
            Facts::read(&ask(MEASURE, b.render(self.schema)).await)?
        };
        self.answers.insert(key, value);
        Some(value)
    }
    async fn historic(&mut self, x: &V) -> Option<Facts> {
        if let Some(b) = Board::parse(x, self.schema) {
            self.read(b).await
        } else {
            self.debit().await?;
            Facts::read(&ask(MEASURE, x.clone()).await)
        }
    }
}
type Aim = [(usize, u32); 2];
fn holds(f: Facts, aim: Aim) -> bool {
    aim.iter().all(|&(k, v)| f.0[k] == v)
}
fn target(f: Facts, aim: Aim) -> V {
    V::Array(aim.iter().map(|&(k, _)| list![KEYS[k], f.at(k)]).collect())
}
#[derive(Default)]
struct Observations {
    atoms: BTreeSet<(usize, u32)>,
    pairs: BTreeSet<(usize, u32, usize, u32)>,
    novelty: BTreeMap<Facts, (u32, u32)>,
}
impl Observations {
    fn record(&mut self, f: Facts) {
        for (i, &x) in f.0.iter().enumerate() {
            self.atoms.insert((i, x));
            for j in i + 1..13 {
                self.pairs.insert((i, x, j, f.0[j]));
            }
        }
    }
    fn gain(&mut self, f: Facts) -> (u32, u32) {
        *self.novelty.entry(f).or_insert_with(|| {
            let (mut atoms, mut pairs) = (0, 0);
            for (i, &a) in f.0.iter().enumerate() {
                atoms += u32::from(!self.atoms.contains(&(i, a)));
                for j in i + 1..13 {
                    pairs += u32::from(!self.pairs.contains(&(i, a, j, f.0[j])));
                }
            }
            (h::novelty(atoms, pairs), atoms + pairs)
        })
    }
    fn contrasts(
        &self,
        base: Facts,
        w: Facts,
        without: Option<Facts>,
        history: bool,
    ) -> Option<Vec<Aim>> {
        let mut data = vec![history as u32, 13];
        for (i, &x) in w.0.iter().enumerate() {
            data.push(
                u32::from(!self.atoms.contains(&(i, x)))
                    | (u32::from(base.0[i] != x) << 1)
                    | (u32::from(without.is_none_or(|f| f.0[i] != x)) << 2),
            )
        }
        for i in 0..13 {
            for j in i + 1..13 {
                data.push(self.pairs.contains(&(i, w.0[i], j, w.0[j])) as u32);
            }
        }
        Some(
            h::contrasts(&data)?
                .chunks_exact(2)
                .map(|row| {
                    let (i, j) = (row[0] as usize, row[1] as usize);
                    [(i, w.0[i]), (j, w.0[j])]
                })
                .collect(),
        )
    }
}
struct Allocator {
    occupied: BTreeMap<Board, u32>,
    choices: Vec<u32>,
}
impl Allocator {
    fn new(x: &V) -> Option<Self> {
        let suite = x["suite"].array()?;
        if suite.len() != 48 {
            return None;
        }
        let occupied = suite
            .iter()
            .enumerate()
            .filter_map(|(i, s)| Some((Board::parse(s, &x["schema"])?, i as u32)))
            .collect();
        let pos = x["positions"].array()?;
        let mut choices = vec![pos.len() as u32];
        let slots = x["library"]
            .array()?
            .iter()
            .flat_map(|p| [&p["slot"], &p["control"]]);
        for p in pos.iter().chain(slots.filter(|v| !v.none())) {
            let id = p.id()?;
            if id >= 48 {
                return None;
            }
            choices.push(id as u32)
        }
        Some(Self { occupied, choices })
    }
    fn assign(&self, left: Board, right: Board, p: &mut V) -> Option<bool> {
        let mut data = vec![
            self.occupied.contains_key(&left.normalized()) as u32,
            self.occupied
                .get(&right.normalized())
                .copied()
                .unwrap_or(END),
        ];
        data.extend_from_slice(&self.choices);
        let slots = h::slots(&data)?;
        if slots.is_empty() {
            return Some(false);
        }
        p.set("slot", slots[0]);
        p.set(
            "control",
            slots.get(1).copied().map(V::from).unwrap_or(V::Null),
        );
        Some(true)
    }
}
fn excluded(x: &V) -> Option<BTreeSet<Vec<u16>>> {
    x["library"]
        .array()?
        .iter()
        .map(|m| &m["id"])
        .chain(x["denied"].array()?.iter())
        .map(|id| Some(id.text()?.to_vec()))
        .collect()
}
async fn candidate(parent: &V, edits: &[Edit], remove: usize, lens: &V) -> Option<V> {
    let value = write_edits(edits);
    let id = ask(HASH, list![parent, &value, remove, lens]).await;
    if !id.hex() {
        return None;
    }
    let mut result = record! {"parent"=>parent,"edits"=>value,"remove"=>remove};
    if !lens.none() {
        result.set("lens", lens)
    }
    result.set("id", id);
    Some(result)
}
async fn rank(pool: Vec<V>, dedup: bool) -> Option<V> {
    if pool.is_empty() {
        return Some(list![]);
    }
    let ids = V::Array(pool.iter().map(|m| m["id"].clone()).collect());
    let order = ask(COLLATE, ids).await;
    let mut groups = BTreeMap::new();
    let mut data = vec![if dedup { 80 } else { pool.len() as u32 }];
    for (i, item) in pool.iter().enumerate() {
        let n = groups.len();
        let (tag, cost) = if dedup {
            let key = (
                item["parent"].text(),
                Facts::read(&item["after"])?,
                Facts::read(&item["before"])?,
            );
            (
                *groups.entry(key).or_insert(n),
                item["edits"].array()?.len(),
            )
        } else {
            (i, 0)
        };
        data.extend([
            0,
            item["score"].integer()? as u32,
            cost as u32,
            order[i].id()? as u32,
            tag as u32,
        ]);
    }
    Some(V::Array(
        h::shortlist(&data)?
            .iter()
            .map(|&i| pool[i as usize].clone())
            .collect(),
    ))
}

enum Test<'a> {
    Effect(Aim),
    Lens(&'a V),
}
async fn minimize(
    steps: &[Edit],
    base: Board,
    test: Test<'_>,
    log: &mut Ledger<'_>,
) -> Option<Vec<Edit>> {
    let relational = matches!(test, Test::Lens(_));
    let mut reduced = steps.to_vec();
    let mut state = h::cut_step(reduced.len() as i32, 0, 0, relational as u32);
    let mut changed = false;
    while state != 0 {
        let rest = remove(&reduced, state.unsigned_abs() as usize - 1);
        let board = base.apply(&rest);
        let cut = match test {
            Test::Effect(aim) => holds(log.read(board).await?, aim),
            Test::Lens(lens) => matches(&board.render(log.schema), lens)?,
        };
        if cut {
            reduced = rest;
            changed = true
        }
        let restart = if relational { changed } else { cut };
        if state == -1 {
            changed = false
        }
        state = h::cut_step(
            reduced.len() as i32,
            state,
            restart as u32,
            relational as u32,
        )
    }
    Some(reduced)
}
fn seed_edits(x: &V) -> Option<Vec<Vec<Edit>>> {
    x["seeds"]
        .array()?
        .iter()
        .map(|s| transcribe(s, &x["schema"]))
        .collect()
}
fn coords(data: &mut Vec<u32>, edits: &[Edit]) {
    data.push(edits.len() as u32);
    data.extend(edits.iter().map(|e| e.0));
}
pub(crate) async fn synthesize(x: &V) -> Option<V> {
    let mut log = Ledger::new(x, false);
    let mut known = Observations::default();
    let slots = Allocator::new(x)?;
    for row in x["suite"].array()? {
        known.record(log.historic(row).await?)
    }
    let mut seen = excluded(x)?;
    let mut pool = vec![];
    let library = x["library"].array()?;
    if library.len() > 6 {
        return None;
    }
    let skip = if x["noReuse"].yes() {
        library.len()
    } else {
        library.len().saturating_sub(3)
    };
    let mut attempts = 0;
    for precursor in std::iter::once(&V::Null).chain(&library[skip..]) {
        pause().await;
        let inherited = !precursor.none();
        let parent = precursor["id"].maybe();
        let prior = if inherited {
            read_edits(&precursor["steps"])?
        } else {
            vec![]
        };
        let base = BASE.apply(&prior);
        let old = log.read(base).await?;
        let room = programs::proposal_room(
            prior.len() as u32,
            precursor["depth"].id().unwrap_or(0) as u32,
        );
        if room == 0 {
            continue;
        }
        let edits = base.available(&prior)?;
        let history = if inherited { vec![] } else { seed_edits(x)? };
        let interactions = precursor["examples"].items();
        let learned = precursor["operators"]
            .items()
            .iter()
            .map(|r| Edit::read(&r["op"]))
            .collect::<Option<Vec<_>>>()?;
        let mut data = vec![
            inherited as u32,
            room,
            history.len() as u32,
            interactions.len() as u32,
        ];
        for bank in [&prior, &edits, &learned] {
            coords(&mut data, bank)
        }
        if inherited && room >= 2 {
            let mut outcomes = BTreeMap::new();
            for (i, &e) in edits.iter().enumerate() {
                let f = log.read(base.apply(&[e])).await?;
                if f != old {
                    let n = outcomes.len() as u32;
                    data.extend([i as u32, known.gain(f).0, *outcomes.entry(f).or_insert(n)]);
                }
            }
        }
        let plan = programs::expand(&data)?;
        for (i, entry) in plan.chunks_exact(3).enumerate() {
            if i % 60 == 0 {
                pause().await
            }
            if r::search_budget(log.calls) == 0 {
                break;
            }
            attempts += 1;
            let source = entry[0];
            let a = entry[1] as usize;
            let mut steps = match source {
                0 => history.get(a)?.clone(),
                2 => read_edits(interactions.get(a)?)?,
                3 => vec![*learned.get(a)?],
                1 | 4 => vec![*edits.get(a)?],
                _ => return None,
            };
            if entry[2] != END {
                steps.push(*edits.get(entry[2] as usize)?)
            }
            if steps.len() > 16 {
                return None;
            }
            let witness = log.read(base.apply(&steps)).await?;
            if known.gain(witness).0 == 0 {
                continue;
            }
            let stripped = if inherited {
                Some(log.read(BASE.apply(&steps)).await?)
            } else {
                None
            };
            for aim in known.contrasts(old, witness, stripped, source == 0)? {
                let delta = minimize(&steps, base, Test::Effect(aim), &mut log).await?;
                if r::search_delta(
                    source,
                    delta.len() as u32,
                    (delta.first() == steps.first()) as u32,
                ) == 0
                {
                    continue;
                }
                let treatment = base.apply(&delta);
                let after = log.read(treatment).await?;
                let alone = inherited && holds(log.read(BASE.apply(&delta)).await?, aim);
                if r::search_effect(alone as u32, (old.0[1..] != after.0[1..]) as u32, 0, 0) == 0 {
                    continue;
                }
                let mut pivots = vec![];
                for pivot in 0..delta.len() {
                    let control = base.apply(&remove(&delta, pivot));
                    let before = log.read(control).await?;
                    let effect = before.changes(after);
                    pivots.push((pivot, control, before, effect))
                }
                pivots.sort_by_key(|p| std::cmp::Reverse(p.3.len()));
                for (pivot, control, before, effect) in pivots {
                    let mut item = candidate(&parent, &delta, pivot, &V::Null).await?;
                    let id = item["id"].text()?.to_vec();
                    if seen.contains(&id) || !slots.assign(treatment, control, &mut item)? {
                        continue;
                    }
                    seen.insert(id);
                    let (gain, novel) = known.gain(after);
                    let bonus = match source {
                        0 => 1,
                        3 => 2,
                        _ => 0,
                    };
                    let score = h::proposal_score(
                        gain,
                        effect.len() as u32,
                        inherited as u32,
                        bonus,
                        delta.len() as i32,
                    );
                    item.set("target", target(after, aim));
                    item.set("changed", effect);
                    item.set("before", before.write());
                    item.set("after", after.write());
                    item.set("novel", novel);
                    item.set("source", SOURCES[source as usize]);
                    item.set("score", score);
                    pool.push(item);
                }
            }
        }
    }
    guard().await;
    let ranked = rank(pool, true).await?;
    Some(
        record! {"best"=>ranked[0].maybe(),"pool"=>ranked,"calls"=>log.calls,"attempts"=>attempts,
        "covered"=>known.atoms.len()+known.pairs.len()},
    )
}

pub(crate) async fn induce(x: &V) -> Option<V> {
    let mut log = Ledger::new(x, false);
    let slots = Allocator::new(x)?;
    let mut seen = excluded(x)?;
    let mut pool = vec![];
    let mut by_pair = vec![];
    let seed = BASE.render(log.schema);
    for witness in x["seeds"].array()? {
        for reverse in [false, true] {
            let mut sample = witness.clone();
            let mut feedback = witness["feedback"].array()?.to_vec();
            if reverse {
                feedback.reverse();
                sample.set("feedback", feedback)
            }
            let lens = record! {"mode"=>&sample["mode"],"rows"=>pattern(&sample,sample["feedback"].items().len())?};
            let mut covered = matches(&seed, &lens)?;
            for row in x["suite"].array()? {
                if covered {
                    break;
                }
                covered = matches(row, &lens)?;
            }
            if covered {
                continue;
            }
            let full = transcribe(&sample, log.schema)?;
            if !matches(&BASE.apply(&full).render(log.schema), &lens)? {
                continue;
            }
            let edits = minimize(&full, BASE, Test::Lens(&lens), &mut log).await?;
            let treatment = BASE.apply(&edits);
            let after = log.read(treatment).await?;
            for pivot in 0..edits.len() {
                let contrast = BASE.apply(&remove(&edits, pivot));
                if matches(&contrast.render(log.schema), &lens)? {
                    continue;
                }
                let before = log.read(contrast).await?;
                let mut item = candidate(&V::Null, &edits, pivot, &lens).await?;
                if !seen.insert(item["id"].text()?.to_vec())
                    || !slots.assign(treatment, contrast, &mut item)?
                {
                    continue;
                }
                let changes = before.changes(after);
                if changes.is_empty() {
                    continue;
                }
                let label = list![&lens, changes.clone()];
                if by_pair.contains(&label) {
                    continue;
                }
                by_pair.push(label);
                let score = h::proposal_score(0, changes.len() as u32, 0, 3, edits.len() as i32);
                item.set("changed", changes);
                item.set("before", before.write());
                item.set("after", after.write());
                item.set("novel", 1);
                item.set("source", "predicate");
                item.set("target", list![]);
                item.set("score", score);
                pool.push(item);
            }
        }
    }
    let ranked = rank(pool, false).await?;
    let best = ranked[0].maybe();
    Some(record! {"pool"=>ranked,"best"=>best,"calls"=>log.calls,"attempts"=>seen.len()})
}

fn positive(b: Board, f: Facts, method: &V, schema: &V) -> Option<bool> {
    if method["lens"].none() {
        crate::example::holds(&f.write(), &method["target"])
    } else {
        matches(&b.render(schema), &method["lens"])
    }
}
async fn challenge(x: &V) -> Option<V> {
    let mut log = Ledger::new(x, true);
    let method = &x["method"];
    let steps = read_edits(&x["steps"])?;
    let t = Board::parse(&x["treatment"], log.schema)?;
    let c = Board::parse(&x["contrast"], log.schema)?;
    if !positive(t, log.read(t).await?, method, log.schema)?
        || positive(c, log.read(c).await?, method, log.schema)?
    {
        return None;
    }
    if !method["parent"].none() {
        let b = Board::parse(&x["withoutParent"], log.schema)?;
        if positive(b, log.read(b).await?, method, log.schema)? {
            return None;
        }
    }
    let original = (t.normalized(), c.normalized());
    let mut distinct = BTreeSet::new();
    let mut used = vec![];
    let mut operators = vec![];
    let mut singletons = vec![];
    let mut stable = 0;
    for op in BASE.available(&steps)? {
        let left = t.apply(&[op]);
        let right = c.apply(&[op]);
        let a = log.read(left).await?;
        let b = log.read(right).await?;
        let trigger = positive(left, a, method, log.schema)? as u32;
        let control = positive(right, b, method, log.schema)? as u32;
        let id = (left.normalized(), right.normalized());
        let flags = r::intervention_effect(
            trigger,
            control,
            (id == original || distinct.contains(&id)) as u32,
            0,
            0,
        );
        if flags & 1 != 0 {
            singletons.push(op)
        }
        if flags & 2 == 0 {
            continue;
        }
        distinct.insert(id);
        stable += flags & 1;
        let effect = a.changes(b);
        let exception = flags & 1 == 0;
        let old = method["changed"].array()?;
        let added = effect
            .iter()
            .filter(|v| !old.contains(v))
            .cloned()
            .collect::<Vec<_>>();
        let removed = old
            .iter()
            .filter(|v| !effect.contains(v))
            .cloned()
            .collect::<Vec<_>>();
        if r::intervention_effect(
            trigger,
            control,
            0,
            added.len() as u32,
            removed.len() as u32,
        ) & 4
            == 0
        {
            continue;
        }
        let tag = list![
            op.area(),
            op.col(),
            exception,
            added.clone(),
            removed.clone(),
            a.at(1),
            a.at(2)
        ];
        if used.contains(&tag) {
            continue;
        }
        used.push(tag);
        if operators.len() < 32 {
            operators.push(
                record! {"op"=>op.write(),"exception"=>exception,"added"=>added,"removed"=>removed},
            )
        }
    }
    let paired = pairs::investigate_with(x, &singletons, 0).await?;
    let calls = log.calls as usize + paired["calls"].id()?;
    Some(
        record! {"calls"=>calls,"stable"=>stable,"tested"=>distinct.len(),"operators"=>operators,"paired"=>paired},
    )
}
