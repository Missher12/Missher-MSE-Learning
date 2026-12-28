//! One bounded proposal, then a single independent transfer gate. Validation
//! can inspect the released subject and historical test doubles through the
//! host, but only a scalar practice gain reaches the choice of candidate.
//! A negative result ends the cycle, without another opportunity to search.
use crate::{
    curriculum as lang,
    example::{self, Board},
    hypotheses as h,
    jobs::*,
    laboratory as lab, reviewer as r, study,
    wire::{V, list, record},
};
use std::collections::BTreeSet;
const START: i32 = 30;
const PROGRESS: i32 = 31;
const ASSESS: i32 = 32;
const RELATION: i32 = 33;
const CHALLENGE: i32 = 34;
const CAPTURE: i32 = 35;
const CHECKS: i32 = 36;
const VERIFY: i32 = 37;
const INTEGRITY: i32 = 38;
const SCORE: i32 = 39;
const CLEAN: i32 = 40;
const SUBJECT: i32 = 41;
const PRACTICE: [i32; 1] = [0];
const TRANSFER: [i32; 4] = [1, 2, 3, 4];
fn groups(g: &[i32]) -> V {
    V::Array(g.iter().copied().map(V::from).collect())
}

#[derive(Default)]
struct Totals {
    search: usize,
    assessed: usize,
    proposed: usize,
    relations: usize,
}
impl Totals {
    async fn collect(self) -> Option<V> {
        let checks = ask(CHECKS, V::Null).await.id()?;
        Some(
            record! {"search"=>self.search,"assessed"=>self.assessed,"proposed"=>self.proposed,"relations"=>self.relations,"checks"=>checks},
        )
    }
}
async fn winner(eligible: &[(&V, usize)]) -> Option<V> {
    let ids = V::Array(eligible.iter().map(|(p, _)| p["id"].clone()).collect());
    let ranks = ask(COLLATE, ids).await;
    let mut data = vec![1];
    for (index, (item, gain)) in eligible.iter().enumerate() {
        data.extend([
            *gain as u32,
            item["score"].integer()? as u32,
            0,
            ranks[index].id()? as u32,
            index as u32,
        ]);
    }
    let index = *h::shortlist(&data)?.first()? as usize;
    Some(eligible.get(index)?.0.clone())
}
pub async fn execute(x: V) -> Option<V> {
    let library = x["library"].array()?;
    if library.len() >= 6 || !x["native"].yes() {
        return None;
    }
    let train = lang::prepare(&x)?;
    let mut totals = Totals::default();
    let mut tested: BTreeSet<Vec<u16>> = x["denied"]
        .array()?
        .iter()
        .filter_map(|v| Some(v.text()?.to_vec()))
        .collect();
    ask(START, groups(&PRACTICE)).await;
    let mut stage = r::research_cycle(0, 0, 0);
    let candidate = loop {
        let name = match stage {
            1 => "search",
            2 => "predicate",
            4 => {
                return Some(
                    record! {"type"=>"stop","why"=>"no-gain","totals"=>totals.collect().await?},
                );
            }
            _ => return None,
        };
        ask(PROGRESS, name.into()).await;
        let draft = if stage == 1 {
            study::synthesize(&train).await?
        } else {
            study::induce(&train).await?
        };
        let pool = draft["pool"].array()?;
        totals.search += draft["calls"].id()?;
        totals.proposed += pool.len();
        let mut eligible = vec![];
        for (i, item) in pool.iter().enumerate() {
            if i % 4 == 0 {
                ask(PAUSE, V::Null).await;
            }
            let key = item["id"].text()?.to_vec();
            if r::assess_candidate(!tested.insert(key) as u32, 0, 0) == 0 {
                continue;
            }
            let code = lang::compile(item, library, |n| n == 0 || x["signatures"][n - 1].yes())?;
            let mut swaps = vec![list![&item["slot"], code.treatment.render(&x["schema"])]];
            if !item["control"].none() {
                swaps.push(list![&item["control"], code.contrast.render(&x["schema"])])
            }
            if swaps.iter().any(|s| s[0].id().is_none_or(|n| n >= 48)) {
                return None;
            }
            let diff = ask(ASSESS, list![swaps, groups(&PRACTICE)]).await;
            totals.assessed += 1;
            let gained = diff[0].yes() as u32;
            if r::assess_candidate(0, gained, 0) == 1 {
                continue;
            }
            totals.relations += 1;
            let related = ask(RELATION, item.clone()).await.yes();
            if r::assess_candidate(0, gained, related as u32) == 3 {
                eligible.push((item, diff[1].id()?))
            }
        }
        stage = r::research_cycle(stage, eligible.len() as u32, 0);
        if stage != 3 {
            continue;
        }
        // Freeze prior to capture. A callback cannot mutate the accepted
        // edits or their challenge since the ABI gives it a detached copy.
        let mut item = winner(&eligible).await?;
        let learned = ask(CHALLENGE, item.clone()).await;
        totals.search += learned["calls"].id()?;
        item.set("challenge", learned);
        ask(CAPTURE,record!{"stage"=>library.len(),"strategy"=>name,"pool"=>&draft["pool"],"best"=>&item["id"]}).await;
        break item;
    };
    ask(PROGRESS, "validation".into()).await;
    ask(PAUSE, V::Null).await;
    let signed = ask(
        HASH,
        list![
            &candidate["parent"],
            &candidate["edits"],
            &candidate["remove"],
            candidate["lens"].maybe()
        ],
    )
    .await;
    if candidate["id"] != signed || !signed.hex() {
        return None;
    }
    let proof = ask(VERIFY, candidate.clone()).await;
    let sum = totals.collect().await?;
    Some(
        if r::research_cycle(stage, 1, proof["approved"].yes() as u32) == 5 {
            record! {"type"=>"accept","method"=>candidate,"proof"=>proof,"totals"=>sum}
        } else {
            record! {"type"=>"stop","why"=>"failed-transfer","rejected"=>signed,"proof"=>proof,"totals"=>sum}
        },
    )
}

fn summary(compare: &V) -> Option<V> {
    let mut labels = BTreeSet::new();
    for k in compare["added"].array()? {
        let label = k.text()?.split(|&n| n == 47).nth(1)?.to_vec();
        labels.insert(label);
    }
    Some(
        record! {"before"=>&compare["before"],"after"=>&compare["after"],"lost"=>compare["lost"].array()?.len(),
        "gained"=>compare["added"].items().len(),"labels"=>V::Array(labels.into_iter().map(V::Text).collect())},
    )
}
pub async fn certificate(x: V) -> Option<V> {
    lang::positions(&x["protected"])?;
    let real = ask(INTEGRITY, x["protected"].clone()).await;
    if !real.yes() {
        return None;
    }
    let relation = ask(RELATION, V::Null).await;
    let practice = ask(SCORE, groups(&PRACTICE)).await;
    let transfer = ask(SCORE, groups(&TRANSFER)).await;
    let clean = ask(CLEAN, V::Null).await;
    if clean["checks"].id() != Some(48) || !clean["failures"].array()?.is_empty() {
        return None;
    }
    let approved = h::certificate(
        relation["ok"].yes() as u32,
        practice["ok"].yes() as u32,
        transfer["ok"].yes() as u32,
    );
    Some(
        record! {"approved"=>approved!=0,"baseline"=>&x["baseline"],"suite"=>&x["suite"],"relation"=>relation,
        "practice"=>summary(&practice)?,"transfer"=>summary(&transfer)?},
    )
}
pub async fn validate(x: V) -> Option<V> {
    let m = &x["program"];
    let program = lang::compile(m, x["library"].array()?, |n| x["signatures"][n].yes())?;
    let local = example::read_edits(&m["edits"])?;
    let records = [
        program.treatment,
        program.contrast,
        program.base,
        program.alone,
    ];
    let mut probes: Vec<Board> = records.to_vec();
    for i in 0..local.len() {
        probes.push(program.base.apply(&example::remove(&local, i)))
    }
    let (mut passed, mut ablated, mut cuts, mut redundant) = (0, 0, 0, 0);
    for g in 0..5 {
        let rows = probes
            .iter()
            .map(|board| lab::rotate(&board.render(&x["schema"]), g, 10 + g as i64, &x["schema"]))
            .collect::<Option<Vec<V>>>()?;
        // Execute the unmodified public planner and independent verifier
        // in the caller for every group, including all single-cut probes.
        let replies = ask(SUBJECT, list![g, rows]).await;
        let observed = replies.array()?;
        if observed.len() != probes.len() || observed.iter().any(|v| !matches!(v, V::Bool(_))) {
            return None;
        }
        passed += r::paired_witness(
            observed[0].yes() as u32,
            observed[1].yes() as u32,
            observed[2].yes() as u32,
        );
        ablated += observed[3].yes() as u32;
        cuts += local.len();
        redundant += observed[4..].iter().filter(|r| r.yes()).count() as u32;
    }
    let ok = h::relation_valid(passed, redundant, (!m["parent"].none()) as u32, ablated) != 0;
    Some(record! {"passed"=>passed,"ablated"=>ablated,"cuts"=>cuts,"redundant"=>redundant,"ok"=>ok})
}
