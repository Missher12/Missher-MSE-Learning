//! Replay and ranking for incomplete and historical evidence. The same
//! judge is used for live settlement and offline evaluation.
//! Adapted from google-research/rrsi/rrsi/selection.py at
//! be50316e1db05914068a973f322770ef08ed7ba1. Copyright 2026 The rrsi
//! Authors and Google LLC. Apache-2.0, see THIRD_PARTY_NOTICES.md.
use crate::{
    adaptive, detection as check, research,
    wire::{self, V, record},
};
use std::collections::{BTreeMap, BTreeSet};
pub const V1: &str = "mse-adaptive-recall-v1";
pub const V2: &str = "mse-adaptive-recall-v2";
const TOKENS: &str = "dsh-memory-estimated-tokens-v1";
fn count(v: &V) -> bool {
    v.integer().is_some_and(|i| i >= 0)
}
fn number(v: &V) -> f64 {
    if count(v) {
        v.num().unwrap_or_default()
    } else {
        0.
    }
}
fn measured(p: &V, r: &V) -> bool {
    let b = &p["budget"];
    let other = &r["budget"];
    let unit = if b.missing() {
        if !other.missing() {
            return false;
        }
        0
    } else {
        if !b.allowed(&["unit", "limit"])
            || b["limit"].integer().is_none()
            || !check::same(b, other, &["limit", "unit"])
        {
            return false;
        }
        if b["unit"].is(TOKENS) {
            2
        } else if b["unit"].is("bytes") {
            1
        } else {
            return false;
        }
    };
    if [&r["baselineTokens"], &r["candidateTokens"]]
        .iter()
        .any(|t| {
            if unit == 2 {
                t.integer().is_none()
            } else {
                !t.missing()
            }
        })
    {
        return false;
    }
    let n = |v: &V| v.num().unwrap_or(f64::NAN);
    adaptive::budget_valid(
        unit,
        n(&b["limit"]),
        n(&r["baselineBytes"]),
        n(&r["candidateBytes"]),
        n(&r["baselineTokens"]),
        n(&r["candidateTokens"]),
    ) != 0
}
fn valid(s: &V, r: &V, modern: bool) -> bool {
    if r["features"].array().is_none()
        || ["baselineHasTarget", "canAdd", "expected"]
            .iter()
            .any(|&k| !matches!(r[k], V::Bool(_)))
        || s["session"].text().is_none()
        || s["query"].text().is_none()
    {
        return false;
    }
    if !modern {
        return true;
    }
    matches!(r["matched"], V::Bool(_))
        && ["baselineOffers", "candidateOffers", "protectedOffers"]
            .iter()
            .all(|&key| {
                r[key].array().is_some_and(|offers| {
                    offers.iter().all(|o| {
                        o["id"].text().is_some()
                            && o["version"].integer().is_some()
                            && o["mode"].any(&["method", "guard"])
                    })
                })
            })
        && count(&r["baselineBytes"])
        && count(&r["candidateBytes"])
        && r["observedEntry"]["id"].text().is_some()
        && r["observedEntry"]["version"].integer().is_some()
}
fn contains(items: &V, id: &V, v: &V) -> bool {
    items
        .items()
        .iter()
        .any(|o| &o["id"] == id && &o["version"] == v && o["mode"].is("method"))
}
fn same(a: &V, b: &V) -> bool {
    check::edition(a, b) && a["mode"] == b["mode"]
}
fn flags(s: &V, p: &V, r: &V, modern: bool) -> u32 {
    if !valid(s, r, modern) {
        return 0;
    }
    let matched = check::matches(p, &r["features"]);
    let mut v = 1
        | ((r["baselineHasTarget"].yes() as u32) << 1)
        | ((r["canAdd"].yes() as u32) << 2)
        | ((matched as u32) << 3)
        | ((r["expected"].yes() as u32) << 4);
    if !modern {
        return v;
    }
    let (a, b, o) = (
        &r["baselineOffers"],
        &r["candidateOffers"],
        &r["observedEntry"],
    );
    let native = &r["nativeCheckEvent"];
    let protected = r["protectedOffers"]
        .items()
        .iter()
        .all(|x| [a, b].iter().all(|l| l.items().iter().any(|y| same(x, y))));
    let methods = |l: &V| l.items().iter().filter(|o| o["mode"].is("method")).count() as u32;
    let within = adaptive::offer_limits(
        a.items().len() as u32,
        methods(a),
        b.items().len() as u32,
        methods(b),
    ) != 0;
    for (i, yes) in [
        contains(b, &p["entryId"], &p["version"]),
        contains(a, &o["id"], &o["version"]),
        contains(b, &o["id"], &o["version"]),
        a.items().len() == b.items().len()
            && a.items().iter().zip(b.items()).all(|(l, r)| same(l, r)),
        r["baselineBytes"] == r["candidateBytes"],
        r["baselineTokens"] == r["candidateTokens"],
        !native.missing(),
        check::binds(o, p),
        protected && within && measured(p, r),
        matched == r["matched"].yes(),
        contains(a, &p["entryId"], &p["version"]),
        native.hex(),
        o["id"] != p["entryId"],
    ]
    .into_iter()
    .enumerate()
    {
        if yes {
            v |= 1 << (5 + i)
        }
    }
    v
}
fn ordinal<'a>(seen: &mut Vec<&'a V>, v: &'a V) -> u32 {
    if let Some(i) = seen.iter().position(|s| *s == v) {
        return i as u32;
    }
    seen.push(v);
    (seen.len() - 1) as u32
}
fn texts(set: BTreeSet<Vec<u16>>) -> V {
    V::Array(set.into_iter().map(V::Text).collect())
}
pub fn replay(p: &V) -> Option<V> {
    let modern = p["schema"].is(V2);
    let samples = p["samples"].items();
    let mut sessions = vec![&p["firstSession"]];
    let mut queries = vec![&p["firstQuery"]];
    let mut objectives = vec![];
    let mut evidence = BTreeSet::new();
    let mut removed = BTreeSet::new();
    let mut data = vec![if modern { 2 } else { 1 }];
    for s in samples {
        let r = &s["replay"];
        let bits = flags(s, p, r, modern);
        let kind = [
            "holdout_hit",
            "holdout_miss",
            "negative_control",
            "negative",
        ]
        .iter()
        .position(|t| s["result"].is(t))
        .map_or(0, |i| i as u32 + 1);
        let observed = if modern && bits != 0 {
            ordinal(&mut objectives, &r["observedEntry"]["id"])
        } else {
            0
        };
        data.extend([
            kind,
            bits,
            ordinal(&mut sessions, &s["session"]),
            ordinal(&mut queries, &s["query"]),
            observed,
        ]);
        if modern
            && kind != 0
            && let Some(k) = s["turnKey"].text()
        {
            evidence.insert(k.to_vec());
        }
    }
    let out = adaptive::replay(&data)?;
    let mut report = record! {};
    if !modern {
        let reason = [
            "strict_gain",
            "new_false_offer",
            "incomplete_replay",
            "no_independent_gain",
            "no_independent_control",
        ][out[12] as usize];
        report.set("approved", out[12] == 0);
        report.set("reason", reason);
    }
    for (i, key) in [
        "evaluated",
        "independentGains",
        "independentControls",
        "regressions",
        "repeats",
        "incomplete",
    ]
    .into_iter()
    .enumerate()
    {
        report.set(key, out[i])
    }
    for (k, i) in [("incumbent", 6usize), ("candidate", 9)] {
        report.set(
            k,
            record! {"hits"=>out[i],"misses"=>out[i+1],"falseOffers"=>out[i+2]},
        )
    }
    if !modern {
        report.set("removedMethods", vec![]);
        report.set("maxCandidateBytes", V::Null);
        return Some(report);
    }
    let (mut bytes, mut tokens) = (0f64, 0f64);
    for &i in &out[13..] {
        let r = &samples.get(i as usize)?["replay"];
        bytes = bytes.max(number(&r["candidateBytes"]));
        tokens = tokens.max(number(&r["candidateTokens"]));
        for base in r["baselineOffers"].items() {
            if base["mode"].is("method")
                && !r["candidateOffers"].items().iter().any(|o| same(o, base))
            {
                removed.insert(base["id"].text()?.to_vec());
            }
        }
    }
    report.set("removedMethods", texts(removed));
    report.set("maxCandidateBytes", bytes);
    if p["budget"]["unit"].is(TOKENS) {
        report.set("maxCandidateTokens", tokens)
    }
    report.set("evidenceKeys", texts(evidence));
    let id = if p["id"].none() {
        &V::from("adaptive-candidate")
    } else {
        &p["id"]
    };
    let d = judge(id, p, &report, true, false);
    report.set("approved", &d["admissible"]);
    report.set("reason", &d["reason"]);
    Some(report)
}
fn judge(id: &V, p: &V, r: &V, comparable: bool, current: bool) -> V {
    let stats = &r["candidate"];
    let complete = id.units() > 0
        && r["evidenceKeys"].array().is_some()
        && [
            "independentGains",
            "independentControls",
            "regressions",
            "incomplete",
        ]
        .iter()
        .all(|&k| count(&r[k]))
        && ["hits", "misses", "falseOffers"]
            .iter()
            .all(|&k| count(&stats[k]));
    let code = research::judge_adaptive(
        complete as u32,
        comparable as u32,
        number(&r["regressions"]),
        number(&r["incomplete"]),
        current as u32,
        number(&r["independentGains"]),
        number(&r["independentControls"]),
    );
    let reason = [
        "strict_gain",
        "incomplete_replay",
        "incomparable_evidence",
        "offer_or_objective_regression",
        "incumbent_retained",
        "need_two_independent_gains",
        "need_two_independent_controls",
    ][code as usize];
    record! {"policyId"=>id.maybe(),"admissible"=>matches!(code,0|4),"reason"=>reason,"hits"=>number(&stats["hits"]),
    "falseOffers"=>number(&stats["falseOffers"]),"specificity"=>p["features"].items().len()+p["excludedFeatures"].items().len()}
}
fn keys(r: &V) -> Option<BTreeSet<&[u16]>> {
    let a = r["replay"]["evidenceKeys"].array()?;
    if a.is_empty() || a.iter().any(|v| v.units() == 0) {
        return None;
    }
    a.iter().map(V::text).collect()
}
pub fn round(candidates: &V, fallback: &V, ranks: &V) -> Option<V> {
    let rows: Vec<_> = candidates
        .items()
        .iter()
        .filter(|r| r["id"].units() > 0)
        .collect();
    let current = rows.iter().position(|r| {
        if fallback.none() {
            r["policy"]["mode"].is("approved")
        } else {
            &r["id"] == fallback
        }
    });
    let current_id = current.map_or(fallback, |i| &rows[i]["id"]);
    let selected = current.filter(|&i| rows[i]["policy"]["mode"].is("approved"));
    let comparable = rows.len() < 2
        || keys(rows[0])
            .is_some_and(|first| rows[1..].iter().all(|r| keys(r).as_ref() == Some(&first)));
    let decisions: Vec<_> = rows
        .iter()
        .map(|r| {
            judge(
                &r["id"],
                &r["policy"],
                &r["replay"],
                comparable,
                &r["id"] == current_id && r["policy"]["mode"].is("approved"),
            )
        })
        .collect();
    if !comparable {
        return Some(
            record! {"winnerId"=>selected.map_or(V::Null,|i|rows[i]["id"].clone()),"reason"=>"incomparable_evidence","decisions"=>decisions},
        );
    }
    let last: BTreeMap<_, _> = decisions
        .iter()
        .filter_map(|d| Some((d["policyId"].text()?, d)))
        .collect();
    let collation: BTreeMap<_, _> = ranks
        .items()
        .iter()
        .filter_map(|v| Some((v[0].text()?, v[1].id()? as u32)))
        .collect();
    let mut packed = vec![selected.map_or(0, |i| i as u32 + 1)];
    for r in &rows {
        let d = last.get(r["id"].text()?)?;
        for key in ["hits", "falseOffers"] {
            let n = number(&d[key]) as u64;
            packed.extend([n as u32, (n >> 32) as u32])
        }
        packed.extend([
            d["specificity"].id()? as u32,
            *collation.get(r["id"].text()?)?,
            if !d["admissible"].yes() {
                0
            } else if selected.is_some_and(|i| rows[i]["id"] == r["id"]) {
                2
            } else {
                1
            },
        ]);
    }
    let result = adaptive::select(&packed)?;
    Some(
        record! {"winnerId"=>if result[0]==0{V::Null}else{rows[result[0]as usize-1]["id"].clone()},
        "reason"=>["no_admissible_candidate","strict_gain","incumbent_retained"][result[1]as usize],"decisions"=>decisions},
    )
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let r = &x[1];
    let out = match x[0].id()? {
        0 => replay(r)?,
        1 => judge(&r["id"], &r["policy"], &r["replay"], x[2].yes(), x[3].yes()),
        2 => round(r, &x[2], &x[3])?,
        _ => return None,
    };
    wire::encode(&out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_missing_history_in_competition() {
        use crate::wire::list;
        let rows = list![record! {"id"=>"a"}, record! {"id"=>"b"}];
        assert!(round(&rows, &V::Null, &V::Null).unwrap()["reason"].is("incomparable_evidence"))
    }
    #[test]
    fn unit_and_bounds_must_agree() {
        let mut b = record! {"unit"=>TOKENS,"limit"=>128};
        let mut r = record! {"budget"=>&b,"baselineTokens"=>10,"candidateTokens"=>128,"baselineBytes"=>120,"candidateBytes"=>129};
        assert!(measured(&record! {"budget"=>&b}, &r));
        b.set("limit", 129);
        assert!(!measured(&record! {"budget"=>&b}, &r));
        r.set("candidateTokens", V::Missing);
        assert!(!measured(&record! {"budget"=>&b}, &r));
    }
}
