//! Evidence envelopes in a turn. Only the host can authenticate a session,
//! produce an opaque digest, resolve a durable reference, or read the clock.
//! In particular a route and a forward diagnostic are never inferred from
//! the most recently updated problem or from a different session's text.
use crate::{
    jobs::ask,
    learning,
    wire::{self, V, list, record},
    workflow,
};

pub fn capsule_text(c: &V) -> V {
    record! {"message"=>c["message"].maybe(),"command"=>c["command"].maybe(),
    "toolName"=>c["toolName"].maybe(),"failureClass"=>c["failureClass"].maybe()}
}
pub(crate) fn public_capsule(c: &V) -> V {
    record! {"id"=>&c["id"],"at"=>&c["at"],"toolName"=>&c["toolName"],
    "failureClass"=>&c["failureClass"],"exitCode"=>c["exitCode"].maybe(),
    "signature"=>c["signature"].maybe(),"message"=>c["message"].maybe(),"command"=>c["command"].maybe()}
}
fn method_text(e: &V) -> V {
    let l = &e["lesson"];
    record! {"applicability"=>&e["applicability"],"instruction"=>&e["instruction"],
    "failurePattern"=>l["failurePattern"].maybe(),"rootCause"=>l["rootCause"].maybe(),
    "repairSteps"=>l["repairSteps"].maybe(),"verification"=>l["verification"].maybe()}
}
pub(crate) fn observed(s: &V, r: &V) -> V {
    if !s.bounded(512) || !r.plain() {
        return V::Null;
    }
    let label = |v: &V, n: usize| {
        v.text()
            .map(|t| V::Text(t[..n.min(t.len())].to_vec()))
            .unwrap_or(V::Null)
    };
    let provider = label(&r["provider"], 32);
    let model = label(&r["model"], 64);
    if !provider.bounded(32) || !model.bounded(64) {
        return V::Null;
    }
    let mut route = record! {"provider"=>provider,"model"=>model};
    if r["reasoningEffort"].units() > 0 {
        let effort = label(&r["reasoningEffort"], 16);
        if !effort.bounded(16) {
            return V::Null;
        }
        route.set("reasoningEffort", effort)
    }
    record! {"sessionId"=>s,"route"=>route}
}
fn truncate(terminal: &V) -> bool {
    terminal.any(&["truncated", "output_too_large", "needs_compaction"])
}
fn hint(m: &V) -> V {
    if !m["known"].yes() || !m["settled"].yes() || !truncate(&m["terminal"]) {
        return "".into();
    }
    let mut text = "\n上次输出终止于 ".encode_utf16().collect::<Vec<_>>();
    text.extend(m["terminal"].text().unwrap_or_default());
    if m["fields"].units() > 0 {
        text.extend("（超限字段：".encode_utf16());
        text.extend(m["fields"].text().unwrap_or_default());
        text.push(0xff09)
    }
    text.extend("。本次只输出一个紧凑完整的 JSON 对象：不要解释、不要 markdown；字段尽量简短；instruction ≤240码点且≤480字节；整个 JSON ≤4096 字节；仍须保留具体原因假设、修复步骤与检查。".encode_utf16());
    V::Text(text)
}
fn reason(m: &V, g: &V, mode: &V) -> V {
    if !m["settled"].yes() {
        return "in_flight".into();
    }
    if g["unknownCost"].yes() {
        return "unknown_cost_hold".into();
    }
    if truncate(&m["terminal"]) {
        if g["autoRetryAllowed"].yes() {
            if m["kind"].is("digest") && !g["manualAllowed"].yes() {
                if mode.is("paused") {
                    return "retry_paused".into();
                }
                if mode.is("adaptive") {
                    return "probe".into();
                }
            }
            return "retry_pending".into();
        }
        if g["attempts"].num().is_some_and(|n| n >= 2.) {
            return "exhausted_needs_evidence".into();
        }
    }
    V::Null
}
fn gate(g: &V) -> V {
    let ticket = g["ticket"].maybe();
    match workflow::work_gate(
        (!g.missing()) as u32,
        g["unknownCost"].yes() as u32,
        g["manualAllowed"].yes() as u32,
        g["autoRetryAllowed"].yes() as u32,
        g["attempts"].num().unwrap_or(f64::NAN),
    ) {
        0 => record! {"allow"=>true,"retryOf"=>V::Null},
        1 => record! {"allow"=>true,"retryOf"=>ticket,"manual"=>true},
        2 => record! {"allow"=>true,"retryOf"=>ticket,"auto"=>true},
        k => {
            record! {"allow"=>false,"reason"=>["unknown_cost_never_auto_replayed","material_exhausted","same_material_needs_audited_retry","already_attempted"][(k-3) as usize]}
        }
    }
}
fn material(m: &V) -> V {
    record! {"kind"=>&m["kind"],"problemId"=>&m["problemId"],"entryId"=>&m["entryId"],
    "digestDay"=>&m["digestDay"],"facts"=>&m["text"]}
}
fn fact(x: &V) -> V {
    let id = &x[1];
    let s = &x[2];
    let session = s
        .text()
        .map_or(V::Null, |v| V::Text(v[..v.len().min(512)].to_vec()));
    let row = record! {"id"=>id,"turnKey"=>id,"sessionId"=>session,"day"=>&x[3],"at"=>&x[4],
    "taskSummary"=>"","outcome"=>V::Null,"evidenceBrief"=>V::Null,"evidenceHash"=>V::Null,
    "failures"=>0,"cancellations"=>0,"diagnostic"=>V::Null};
    list![x[5].id().unwrap_or(0).saturating_sub(250), row]
}
fn approved(row: &V, cs: &V) -> bool {
    row["plain"].yes()
        && cs
            .items()
            .iter()
            .rev()
            .find(|c| {
                c["turnKey"].units() > 0
                    && c["originSessionId"].text().is_some()
                    && c["turnKey"] == row["turnKey"]
            })
            .map_or(&V::Missing, |c| &c["originSessionId"])
            == &row["sessionId"]
}
const SOURCE: i32 = 1;
const SCREEN: i32 = 2;
const HASH: i32 = 3;
const CLOCK: i32 = 4;
const MATERIAL: i32 = 5;
const CANDIDATE: i32 = 6;
const PROBLEM: i32 = 7;
const PUSH: i32 = 8;
const PRIOR: i32 = 9;
const STATE: i32 = 10;
const SETTLE: i32 = 11;
const FACT: i32 = 12;
const UPDATE: i32 = 13;
const ORDER: i32 = 14;

async fn classify(capsules: &V) -> V {
    let (mut source, mut material) = (0, 0);
    let mut accepted = vec![];
    for (i, c) in capsules.items().iter().enumerate() {
        if !c.plain() {
            source += 1;
            continue;
        }
        if !ask(SCREEN, capsule_text(c)).await.yes() {
            material += 1;
            continue;
        }
        let s = &c["originSessionId"];
        if s.units() == 0 || !ask(SOURCE, s.clone()).await.yes() {
            source += 1;
            continue;
        }
        accepted.push(V::from(i));
    }
    record! {"admitted"=>accepted,"materialFail"=>material,"sourceFail"=>source}
}
async fn diagnostics(x: &V) -> Option<V> {
    let mut matched = vec![];
    for (i, r) in x["rows"].items().iter().enumerate() {
        if approved(r, &x["sources"])
            && ask(SOURCE, r["sessionId"].clone()).await.yes()
            && ask(MATERIAL, i.into()).await.yes()
        {
            matched.push(V::from(i));
        }
    }
    // Intl collation is a host capability. Only admitted indices can
    // survive the returned permutation. Preserve the same-turn limit.
    let sorted = if matched.len() > 1 {
        ask(ORDER, V::Array(matched.clone())).await
    } else {
        V::Array(matched.clone())
    };
    if sorted.items().len() != matched.len() {
        return None;
    }
    let mut selected = vec![];
    for i in sorted.items().iter().take(3) {
        if !matched.contains(i) || selected.contains(i) {
            return None;
        }
        selected.push(i.clone());
    }
    Some(V::Array(selected))
}
async fn resolve(p: &V) -> V {
    if p["explicit"].yes() {
        return record! {"direct"=>true};
    }
    let session = &p["sourceSessionId"];
    if session.none() {
        return V::Null;
    }
    if !p["route"].missing() {
        return record! {"route"=>&p["route"],"sessionId"=>session};
    }
    if p["kind"].is("extract") {
        let c = ask(CANDIDATE, V::Null).await;
        return if c["sessionId"] == *session && !c["sourceRoute"].none() {
            record! {"route"=>&c["sourceRoute"],"sessionId"=>session}
        } else {
            V::Null
        };
    }
    if !p["kind"].any(&["reflect", "revise"]) {
        return V::Null;
    }
    let data = ask(PROBLEM, V::Null).await;
    let o = &data["origin"];
    if o.none() || !ask(SOURCE, o["sessionId"].clone()).await.yes() {
        return V::Null;
    }
    let admitted = data["capsules"].items().iter().any(|c| {
        p["evidenceIds"].items().contains(&c["id"])
            && c["originSessionId"] == o["sessionId"]
            && c["turnKey"] == o["turnHash"]
    });
    if !admitted || o["provider"].text().is_none() || o["model"].text().is_none() {
        return V::Null;
    }
    let mut route = record! {"provider"=>&o["provider"],"model"=>&o["model"]};
    if !o["reasoningEffort"].none() {
        route.set("reasoningEffort", &o["reasoningEffort"])
    }
    if ask(HASH, route.clone()).await != o["routeId"] {
        return V::Null;
    }
    record! {"route"=>route,"sessionId"=>&o["sessionId"]}
}
fn or<'a>(x: &'a V, v: impl Into<V>) -> V {
    if x.none() { v.into() } else { x.clone() }
}
fn only(condition: bool, v: &V) -> V {
    if condition { v.clone() } else { V::Null }
}
async fn stage(x: &V) -> Option<V> {
    let p = &x["plan"];
    let s = &x["source"];
    let route = &s["route"];
    let request_hash=ask(HASH,record!{"kind"=>&p["kind"],"problemId"=>&p["problemId"],
        "entryId"=>&p["entryId"],"digestDay"=>&p["digestDay"],"system"=>&p["system"],"text"=>&p["text"]}).await;
    let key = ask(HASH, material(p)).await;
    let digest = p["kind"].is("digest");
    let tokens = or(&p["maxTokens"], 2048);
    let facts = if digest {
        V::Array(
            p["facts"]
                .array()?
                .iter()
                .map(|f| record! {"at"=>&f["at"],"kind"=>&f["kind"]})
                .collect(),
        )
    } else {
        V::Null
    };
    let request = record! {"ticket"=>&x["ticket"],"kind"=>&p["kind"],"at"=>ask(CLOCK,V::Null).await,
    "problemId"=>&p["problemId"],"entryId"=>&p["entryId"],"digestDay"=>&p["digestDay"],
    "requestHash"=>&request_hash,"dispatchHash"=>V::Null,"dispatchedAt"=>V::Null,
    "settled"=>false,"terminal"=>V::Null,"usage"=>V::Null,"maxTokens"=>&tokens,
    "evidenceIds"=>or(&p["evidenceIds"],list![]),"tokenHashes"=>or(&p["tokenHashes"],list![]),
    "parentVersion"=>p["parentVersion"].maybe(),"routeId"=>ask(HASH,route.clone()).await,
    "material"=>&key,"retryOf"=>or(&p["retryTicket"],&x["retryOf"]),
    "methodFingerprint"=>p["methodFingerprint"].maybe(),"digestFacts"=>facts,
    "digestThrough"=>only(digest,&p["through"]),"digestKeys"=>only(digest,&or(&p["factKeys"],list![])),
    "digestAdmission"=>only(digest,&p["admission"].maybe()),"digestExcluded"=>V::Null,
    "sourceSessionId"=>s["sessionId"].maybe(),"sourceRoute"=>only(!x["explicit"].yes(),route)};
    let trim = x["requests"].id()?.saturating_add(1).saturating_sub(96);
    let gates = ask(PUSH, list![request, trim]).await;
    let rows = gates.array()?;
    let mut drop = V::Null;
    let mut patch = V::Null;
    let mut index = V::Null;
    if let Some(i) = rows.iter().position(|r| r["key"] == key) {
        index = i.into();
        patch = record! {"attempts"=>rows[i]["attempts"].num()?+1.,"manualAllowed"=>false,
        "autoRetryAllowed"=>false,"ticket"=>V::Null,"updatedAt"=>ask(CLOCK,V::Null).await};
    } else {
        if rows.len() > 62 {
            let Some(i) = rows.iter().position(|r| !r["unknownCost"].yes()) else {
                return Some(record! {"stop"=>"material_capacity_full"});
            };
            drop = i.into()
        }
    }
    if patch.none() {
        patch = record! {"key"=>&key,"terminal"=>V::Null,"attempts"=>1,"autoRetriesUsed"=>0,
        "unknownCost"=>false,"updatedAt"=>ask(CLOCK,V::Null).await,"manualAllowed"=>false,
        "autoRetryAllowed"=>false,"ticket"=>V::Null};
    }
    Some(record! {"drop"=>drop,"index"=>index,"patch"=>patch,
    "result"=>record!{"ticket"=>&x["ticket"],"request"=>record!{"route"=>route,"maxTokens"=>tokens,
        "system"=>&p["system"],"text"=>&p["text"]},"requestHash"=>request_hash,"material"=>key}})
}
pub fn outcome(r: &V) -> i32 {
    ["failed", "cancelled", "unknown", "verified"]
        .iter()
        .position(|s| r.is(s))
        .map_or(-1, |i| i as i32)
}
async fn update(x: &V) -> V {
    if x["recover"].yes()
        && !x["blocked"].yes()
        && x["open"].yes()
        && ask(SOURCE, x["sessionId"].clone()).await.yes()
    {
        let prior = ask(PRIOR, V::Null).await;
        let result = &prior["outcome"];
        let code = outcome(result);
        if learning::recoverable(code) != 0 {
            let record = ask(STATE, prior["key"].clone()).await;
            if learning::recover_fact(
                code,
                (record["outcome"] == V::Null) as u32,
                (record["settled"] == V::Bool(false)) as u32,
                (prior["key"] == x["turnKey"]) as u32,
                record["excluded"].yes() as u32,
            ) != 0
            {
                let brief = "已核对原生回合结束事件，未补记检查成绩";
                let hash = ask(
                    HASH,
                    record! {"turnKey"=>&prior["key"],"outcome"=>result,"brief"=>brief},
                )
                .await;
                ask(SETTLE, list![&prior["key"], result, brief, hash]).await;
            }
        }
    }
    let before = ask(FACT, V::Null).await;
    let clean = &x["clean"];
    let bits = learning::fact_update(
        before["taskSummary"].is("") as u32,
        (!x["summary"].is("")) as u32,
        (!before["diagnostic"].none()) as u32,
        (clean["text"].units() > 0) as u32,
    );
    let mut change = record! {};
    if bits & 1 != 0 {
        change.set("taskSummary", &x["summary"])
    }
    if bits & 2 != 0 {
        change.set(
            "diagnostic",
            record! {"text"=>&clean["text"],"hash"=>ask(HASH,clean["text"].clone()).await,
            "seq"=>&clean["seq"],"at"=>&clean["at"]},
        )
    }
    ask(UPDATE, change).await;
    record! {"ok"=>true,"created"=>before["at"]==ask(CLOCK,V::Null).await}
}
pub async fn execute(x: V) -> Option<V> {
    Some(match x["op"].id()? {
        0 => classify(&x["rows"]).await,
        1 => diagnostics(&x).await?,
        2 => resolve(&x).await,
        3 => stage(&x).await?,
        4 => update(&x).await,
        _ => return None,
    })
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let r = &x[1];
    let out = match x[0].id()? {
        0 => observed(r, &x[2]),
        1 => capsule_text(r),
        2 => method_text(r),
        3 => public_capsule(r),
        4 => hint(r),
        5 => reason(r, &x[2], &x[3]),
        6 => material(r),
        7 => gate(r),
        8 => V::Array(
            r.items()
                .iter()
                .enumerate()
                .filter_map(|(i, id)| x[2].items().contains(id).then(|| i.into()))
                .collect(),
        ),
        9 => record! {"one"=>if r.items().len()==1{r[0].clone()}else{V::Null},
        "many"=>only(r.items().len()>1,r)},
        10 => fact(&x),
        11 => {
            record! {"text"=>&r["text"],"seq"=>if r["seq"].integer().is_some(){r["seq"].clone()}else{0.into()},
            "at"=>if r["at"].finite(){&r["at"]}else{&x[2]}}
        }
        12 => if r.yes() {
            "retry_low_yield"
        } else {
            "retry_pending"
        }
        .into(),
        13 => V::from(r.id().is_some_and(|n| n > 15)),
        _ => return None,
    };
    wire::encode(&out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn origin_not_projected() {
        let s = record! {"originSessionId"=>"private","turnKey"=>"private","message"=>"failed","command"=>V::Null};
        for c in [public_capsule(&s), capsule_text(&s)] {
            assert!(c["originSessionId"].missing() && c["turnKey"].missing());
            assert!(c["message"].is("failed"))
        }
        assert!(!approved(
            &record! {"plain"=>true,"sessionId"=>"other","turnKey"=>"private"},
            &list![s]
        ))
    }
    #[test]
    fn source_control_and_unknown_cost_win() {
        assert_eq!(
            observed(&"s".into(), &record! {"provider"=>"a\n","model"=>"b"}),
            V::Null
        );
        let g = record! {"unknownCost"=>true,"manualAllowed"=>true,"autoRetryAllowed"=>true};
        assert!(gate(&g)["reason"].is("unknown_cost_never_auto_replayed"));
        assert!(
            reason(
                &record! {"settled"=>true,"terminal"=>"truncated"},
                &g,
                &V::Null
            )
            .is("unknown_cost_hold")
        );
    }
}
