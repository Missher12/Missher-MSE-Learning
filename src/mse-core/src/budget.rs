//! The two original 48-call schedules. Every paid comparison crosses
//! the public subject adapter twice. A result is unusable until the host
//! confirms the second debit, including when only a diagnostic was ordered.
use crate::{
    example::{self, Board, Edit},
    jobs::ask,
    research as r,
    study::guard,
    wire::{self, V, list, record},
};
use std::collections::{BTreeMap, BTreeSet};
const OP_PAIR: i32 = 47;
const OP_CALL: i32 = 48;
const OP_REPORT: i32 = 49;
const ARMS: [&str; 4] = ["original", "A", "B", "AB"];
const LIMIT: u32 = 48;
type Pair = (Board, Board);
type Key = (u32, Pair);
struct Forms {
    edits: [Vec<Edit>; 4],
    keys: [Pair; 4],
}
async fn arms(index: usize) -> Option<[Vec<Edit>; 4]> {
    let value = ask(OP_PAIR, index.into()).await;
    let edits = example::read_edits(&value)?;
    let [a, b] = edits.as_slice() else {
        return None;
    };
    Some([vec![], vec![*a], vec![*b], edits])
}
impl Forms {
    async fn new(index: usize, base: Pair) -> Option<Self> {
        let edits = arms(index).await?;
        let keys = edits.each_ref().map(|ops| {
            (
                base.0.apply(ops).normalized(),
                base.1.apply(ops).normalized(),
            )
        });
        Some(Self { edits, keys })
    }
    fn key(&self, g: u32, k: u32) -> Key {
        (g, self.keys[k as usize])
    }
}
fn checkpoints(x: &V) -> Option<Vec<u32>> {
    let order = if x["reference"].yes() {
        (0..16).collect()
    } else {
        x["checks"]
            .array()?
            .iter()
            .map(|v| u32::try_from(v.id()?).ok())
            .collect::<Option<Vec<_>>>()?
    };
    if order.len() != 16
        || order
            .iter()
            .copied()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .ne(0..16)
    {
        return None;
    }
    Some(order)
}
#[derive(Default)]
struct Ledger {
    spent: u32,
    screen: u32,
    diagnostics: u32,
    reviews: u32,
    reused: u32,
    paid: BTreeMap<Key, (u32, bool)>,
}
impl Ledger {
    async fn pay(&mut self, meta: &V, edits: &[Edit], group: u32) -> Option<bool> {
        if self.spent + 2 > LIMIT {
            return None;
        }
        let ticket = ask(OP_CALL, list![meta, example::write_edits(edits), group]).await;
        if ticket[1].id()? != (self.spent + 2) as usize {
            return None;
        }
        self.spent += 2;
        if meta["role"].any(&["screen", "observe"]) {
            self.screen += 2
        } else if meta["role"].is("audit") {
            self.diagnostics += 2
        } else {
            self.reviews += 2
        }
        match ticket[0] {
            V::Bool(v) => Some(v),
            _ => None,
        }
    }
    async fn check(
        &mut self,
        index: usize,
        forms: &Forms,
        k: u32,
        g: u32,
        role: &str,
    ) -> Option<(u32, bool)> {
        let key = forms.key(g, k);
        if let Some(&result) = self.paid.get(&key) {
            self.reused += 1;
            return Some(result);
        }
        let mut meta = record! {"index"=>index,"g"=>g,"k"=>k,"role"=>role};
        let ok = self.pay(&meta, &forms.edits[k as usize], g).await?;
        let result = (self.spent, ok);
        self.paid.insert(key, result);
        meta.set("at", self.spent);
        meta.set("ok", ok);
        ask(OP_REPORT, meta).await;
        Some(result)
    }
    fn valid(&self) -> bool {
        self.spent == LIMIT && self.screen + self.reviews + self.diagnostics == LIMIT
    }
}
pub async fn cold(x: V) -> Option<V> {
    let base = (
        Board::parse(&x["treatment"], &x["schema"])?,
        Board::parse(&x["contrast"], &x["schema"])?,
    );
    let order = x["order"].array()?;
    let size = x["size"].id()?;
    let mut seen = BTreeSet::new();
    if order.len() < 24 || order.len() > size {
        return None;
    }
    for row in order {
        let id = row[0].id()?;
        if id >= size || !seen.insert(id) {
            return None;
        }
    }
    let checks = checkpoints(&x)?;
    let mut ledger = Ledger::default();
    let (mut skipped, mut refuted, mut disproved) = (0, 0, false);
    let (mut receipts, mut pending, mut early) = (Vec::<V>::new(), vec![], vec![]);
    for row in order {
        if ledger.spent == LIMIT || disproved {
            break;
        }
        guard().await;
        let index = row[0].id()?;
        let risk = if row[1].missing() {
            1
        } else {
            u32::try_from(row[1].id()?).ok()?
        };
        let forms = Forms::new(index, base).await?;
        let mut sequence = vec![risk];
        sequence.extend_from_slice(&checks);
        let sequence = r::check_order(&sequence)?;
        let mut evidence = vec![ledger.spent, receipts.len() as u32];
        for &id in &sequence {
            let k = id & 3;
            let paid = ledger.paid.get(&forms.key(id >> 2, k));
            evidence.extend([k, paid.map_or(0, |&(at, ok)| at + if ok { 0 } else { 64 })]);
        }
        let plan = r::review(&evidence)?;
        match plan[0] {
            0 => {
                skipped += 1;
                early.push(record! {"index"=>index,"by"=>plan[1]});
                continue;
            }
            1 => {
                if !ledger.paid.contains_key(&forms.key(0, 3))
                    && !ledger.check(index, &forms, 3, 0, "screen").await?.1
                {
                    pending.push(V::from(index));
                }
                continue;
            }
            2 => {}
            _ => return None,
        }
        let mut proof = vec![];
        let mut votes = BTreeSet::new();
        for id in sequence {
            let (g, k) = (id >> 2, id & 3);
            let role = if id == 3 { "screen" } else { "review" };
            let (at, ok) = ledger.check(index, &forms, k, g, role).await?;
            let verdict = r::outcome(k, ok as u32);
            if verdict != 1 {
                if !proof.is_empty() {
                    refuted += 1
                }
                if verdict == 2 {
                    disproved = true
                }
                break;
            }
            proof.push(list![g, k, at]);
            votes.insert(at);
        }
        if proof.len() == 20 {
            if votes.len() != 20 {
                return None;
            }
            receipts.push(record! {"index"=>index,"at"=>ledger.spent,"proof"=>proof});
        }
    }
    if ledger.spent < LIMIT {
        'finish: for row in order {
            let index = row[0].id()?;
            let forms = Forms::new(index, base).await?;
            for k in 0..4 {
                for g in 0..5 {
                    if !ledger.paid.contains_key(&forms.key(g, k)) {
                        ledger.check(index, &forms, k, g, "audit").await?;
                        if ledger.spent == LIMIT {
                            break 'finish;
                        }
                    }
                }
            }
        }
    }
    if !ledger.valid() || ledger.paid.len() != 24 || receipts.len() > 1 {
        return None;
    }
    let first = receipts
        .first()
        .map_or(0, |v| v["at"].id().unwrap_or_default());
    Some(
        record! {"spent"=>ledger.spent,"screen"=>ledger.screen,"reviews"=>ledger.reviews,"diagnostics"=>ledger.diagnostics,
        "reused"=>ledger.reused,"skipped"=>skipped,"refuted"=>refuted,"disproved"=>disproved,"early"=>early,
        "pool"=>size,"original"=>&x["original"],"identical"=>&x["identical"],"pending"=>pending,"receipts"=>receipts,"first"=>first},
    )
}
pub async fn warm(x: V) -> Option<V> {
    let size = x["size"].id()?;
    let order = x["order"].array()?;
    if order.len() != 24 {
        return None;
    }
    let mut seen = BTreeSet::new();
    for row in order {
        let i = row.id()?;
        if i >= size || !seen.insert(i) {
            return None;
        }
    }
    let sequence = checkpoints(&x)?;
    let mut ledger = Ledger::default();
    let (mut first, mut refuted, mut pending, mut tried) = (0, 0, 0, 0);
    let mut accepted = vec![];
    for row in order {
        if ledger.spent == LIMIT {
            break;
        }
        let index = row.id()?;
        let forms = arms(index).await?;
        let start = ledger.spent;
        let meta = |role: &str, g: u32| record! {"index"=>index,"role"=>role,"group"=>g};
        let violated = !ledger.pay(&meta("observe", 0), &forms[3], 0).await?;
        tried += 1;
        let mut hit = false;
        match r::reserve_pair(ledger.spent, violated as u32) {
            2 => {
                hit = true;
                for &n in &sequence {
                    let (g, k) = (1 + n / 4, n % 4);
                    let ok = ledger
                        .pay(&meta(ARMS[k as usize], g), &forms[k as usize], g)
                        .await?;
                    if r::outcome(k, ok as u32) != 1 {
                        hit = false;
                        break;
                    }
                }
                if hit {
                    if ledger.spent - start != 34 || first != 0 {
                        return None;
                    }
                    first = ledger.spent;
                    accepted.push(record! {"index"=>index,"at"=>first});
                } else {
                    refuted += 1
                }
            }
            1 => pending += 1,
            _ => {}
        }
        ask(OP_REPORT,record!{"index"=>index,"hit"=>hit,"violated"=>violated,"spent"=>ledger.spent,"reviewed"=>ledger.spent-start-2}).await;
    }
    if !ledger.valid() || ledger.screen != tried * 2 {
        return None;
    }
    Some(
        record! {"spent"=>ledger.spent,"first"=>first,"refuted"=>refuted,"pending"=>pending,"tried"=>tried,
        "reviews"=>ledger.reviews,"observed"=>ledger.screen,"accepted"=>accepted,"available"=>size,"cold"=>false},
    )
}

fn pick(kind: usize, mut rows: Vec<V>) -> V {
    match kind {
        1 => {
            let open = |a: &V| a["open"].yes() && a["score"].num().is_some_and(|n| n > 0.);
            rows.sort_by(|a, b| {
                open(b)
                    .cmp(&open(a))
                    .then_with(|| {
                        b["score"]
                            .num()
                            .partial_cmp(&a["score"].num())
                            .unwrap_or(std::cmp::Ordering::Equal)
                    })
                    .then_with(|| a["i"].id().cmp(&b["i"].id()))
            });
            rows.first().map_or(V::Missing, |r| r["i"].clone())
        }
        2 => {
            rows.sort_by(|a, b| {
                b["pins"]
                    .id()
                    .cmp(&a["pins"].id())
                    .then_with(|| a["index"].id().cmp(&b["index"].id()))
            });
            rows.first().cloned().unwrap_or(V::Missing)
        }

        _ => V::Missing,
    }
}
/// Only screened, unresolved method identities can generate a new request.
/// Ranking may observe the static pool and policy, never call the subject.
pub async fn schedule(input: V) -> Option<V> {
    let cold = input[0].yes();
    let mut rows = Vec::new();
    let finished = input[2].array()?;
    for (i, id) in input[1].array()?.iter().enumerate() {
        if !cold {
            guard().await
        }
        if finished.iter().any(|done| done == id) {
            continue;
        }
        let facts = ask(50, V::from(i)).await;
        if cold {
            rows.push(record! {"index"=>i,"pins"=>facts.id()?});
        } else if facts.array().is_some() {
            rows.push(record! {"i"=>i,"score"=>&facts[0],"open"=>facts[1].id()==Some(0)});
        }
    }
    Some(pick(if cold { 2 } else { 1 }, rows))
}

pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    if x[0].id() == Some(5) {
        return wire::encode(&crate::geometry::families(&x[1], &x[2])?);
    }
    let mut rows = x[1].items().to_vec();
    let value = match x[0].id()? {
        0 => {
            rows.sort_by(|a, b| {
                b["score"]
                    .num()
                    .partial_cmp(&a["score"].num())
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a["index"].id().cmp(&b["index"].id()))
            });
            rows.truncate(24);
            V::Array(rows)
        }
        k @ (1 | 2) => pick(k, rows),
        6 => {
            let example = x[1].id()? == 0;
            record! {"example"=>example,"default"=>example&&!x[2].yes(),"ignore"=>example&&x[2].yes()}
        }
        7 => V::from(if x[1].yes() || x[2].yes() {
            "checked"
        } else {
            "missing-screen"
        }),
        8 => V::from(
            checkpoints(&x[1]).is_some()
                && (x[2].missing()
                    || x[2].id() == Some(1)
                        && x[3].num().is_some_and(|d| d >= 0. && d.is_finite())),
        ),
        3 => {
            let expected = if x[1].is("paused") {
                "paused"
            } else if x[3].yes() {
                "proposed"
            } else if x[4].items().iter().any(|a| a.num().is_some_and(|v| v > 0.)) {
                "blocked"
            } else {
                "waiting"
            };
            V::Bool(x[1] == x[2] && x[4].array().is_some() && x[5].is(expected))
        }
        4 => V::Bool(x[1] == x[2] && x[3].text().is_some() && x[3] == x[4]),
        _ => return None,
    };
    wire::encode(&value)
}
