//! Two generations of manifest-write proofs. Syntax-only history is read-only.
//! Only a current, independent native outcome can advance the active round.
const CHINESE: &str = r#"^(?:请\s*)?(?:(?:修改|更新)\s*`?package\.json`?\s*,\s*)?(?:把\s*|将\s*)?(?:(?:项目|清单|包)\s*)?(?:版本(?:号)?|version)\s*(?:改(?:为|成|到)|更新(?:为|至|到)|升(?:级)?(?:为|到|至)|设(?:置)?为)\s*v?(?<version>\d+\.\d+\.\d+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?)(?:\s*[,;]\s*(?:保留\s*(?:private(?:\s*为\s*(?<private>true|false))?|(?:原有|其他|其余)(?:字段|设置|配置))|其余(?:字段|设置|配置)?(?:保持不变|不变)))?\s*(?:[。.!~]|\.{3})?$"#;
const ENGLISH: &str = r#"^(?:please\s+)?(?:set|change|bump|update)\s+(?:the\s+)?(?:`?package\.json`?\s+)?version\s+to\s+v?(?<version>\d+\.\d+\.\d+(?:-[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?)(?:\s*[,;]\s*(?:keep|preserve)\s+(?:private(?:\s+(?:as|at)\s+(?<private>true|false))?|(?:all\s+)?other\s+(?:fields|settings)))?\s*(?:[。.!~]|\.{3})?$"#;
use crate::{
    decisions,
    jobs::ask,
    schema,
    wire::{self, V, list, record},
};
use std::collections::BTreeSet;
const LEGACY: &str = "package-json-write-v1";
const WORKFLOW: &str = "package-json-version-v2";
const RULES: usize = 256;
const RESERVE: usize = 20 * 1024;
const REQUIRED: usize = 2;
const TRIALS: usize = 4;
const DAYS: usize = 14;
const RECENT: usize = 16;
const METRICS: [&str; 9] = [
    "opportunities",
    "passed",
    "failed",
    "unsubmitted",
    "unknown",
    "guarded",
    "compared",
    "writes",
    "elapsedMs",
];
const EVENTS: [&str; 4] = ["discovered", "trial", "approved", "rolledBack"];
const SOURCE: i32 = 1;
const DAY: i32 = 2;
const HASH: i32 = 3;
const SIZE: i32 = 4;
const RECORD: i32 = 5;
const RESERVED: i32 = 6;
fn session(v: &V) -> bool {
    v.text().is_some_and(|s| {
        (1..=128).contains(&s.len())
            && s.iter()
                .all(|&n| matches!(n,45|48..=57|65..=90|95|97..=122|0x017f|0x212a))
    })
}
fn flag(v: &V) -> bool {
    matches!(v, V::Bool(_))
}
fn count(v: &V) -> bool {
    v.integer().is_some_and(|n| n >= 0)
}
fn time(v: &V) -> bool {
    v.integer()
        .is_some_and(|n| (0..=8640000000000000).contains(&n))
}
fn last(v: &V) -> &V {
    v.items().last().unwrap_or(&V::Missing)
}
fn n(v: &V) -> f64 {
    v.num().unwrap_or(f64::NAN)
}
fn independent(proof: &V, others: &[&V]) -> bool {
    others.iter().all(|o| {
        ["id", "session", "task", "input"]
            .iter()
            .all(|&k| o[k] != proof[k])
    })
}
fn legacy_proof(p: &V) -> bool {
    p.exact(&[
        "id",
        "session",
        "task",
        "before",
        "input",
        "at",
        "wouldHold",
        "valid",
        "guard",
    ]) && p["id"].hex()
        && session(&p["session"])
        && p["task"].hex()
        && p["before"].hex()
        && p["input"].hex()
        && p["before"] != p["input"]
        && time(&p["at"])
        && flag(&p["wouldHold"])
        && flag(&p["valid"])
        && (p["guard"] == V::Null || p["guard"].hex())
}
fn legacy(r: &V) -> bool {
    let (d, s, a) = (&r["discovery"], &r["samples"], &r["approvedAt"]);
    if !r.exact(&[
        "id",
        "operation",
        "discovery",
        "samples",
        "approvedAt",
        "correction",
        "regression",
    ]) || !r["id"].hex()
        || !r["operation"].is(LEGACY)
        || !legacy_proof(d)
        || d["guard"] != V::Null
        || d["valid"].yes()
        || !d["wouldHold"].yes()
        || s.array().is_none_or(|v| v.len() > 4)
        || !(*a == V::Null || time(a))
    {
        return false;
    }
    let mut seen = vec![d];
    let mut previous = &d["at"];
    for p in s.items() {
        if !legacy_proof(p)
            || p["guard"] != V::Null
            || n(&p["at"]) < n(previous)
            || !independent(p, &seen)
        {
            return false;
        }
        seen.push(p);
        previous = &p["at"];
    }
    if *a != V::Null
        && (a != previous
            || s.items().len() != 4
            || [true, false].iter().any(|&valid| {
                s.items()
                    .iter()
                    .filter(|p| p["valid"].yes() == valid && p["wouldHold"].yes() != valid)
                    .count()
                    != REQUIRED
            }))
    {
        return false;
    }
    let applied = |p: &V, valid: bool| {
        *p == V::Null
            || *a != V::Null
                && legacy_proof(p)
                && p["guard"] != V::Null
                && p["valid"].yes() == valid
                && p["wouldHold"].yes() != valid
                && n(&p["at"]) >= n(a)
                && !seen.iter().any(|o| o["id"] == p["id"])
    };
    let (c, b) = (&r["correction"], &r["regression"]);
    applied(c, true)
        && applied(b, false)
        && (*c == V::Null || *b == V::Null || n(&b["at"]) >= n(&c["at"]))
}
fn failure(p: &V) -> bool {
    p["outcome"].any(&["invalid", "incorrect"])
}
fn proof(p: &V) -> bool {
    let outcome = &p["outcome"];
    let applied = &p["applied"];
    let writes = &p["writes"];
    p.exact(&[
        "id",
        "session",
        "task",
        "input",
        "startedAt",
        "at",
        "outcome",
        "repairable",
        "applied",
        "writes",
        "elapsedMs",
    ]) && p["id"].hex()
        && session(&p["session"])
        && p["task"].hex()
        && p["input"].hex()
        && time(&p["at"])
        && time(&p["startedAt"])
        && n(&p["at"]) >= n(&p["startedAt"])
        && n(&p["elapsedMs"]) == n(&p["at"]) - n(&p["startedAt"])
        && outcome.any(&["passed", "invalid", "incorrect", "unsubmitted", "unknown"])
        && flag(&p["repairable"])
        && (*applied == V::Null || applied.hex())
        && writes
            .id()
            .is_some_and(|w| w <= 8 && (w > 0 || outcome.any(&["unknown", "unsubmitted"])))
        && (!p["repairable"].yes() || outcome.is("invalid") || *applied != V::Null)
        && (!outcome.is("unsubmitted") || *applied != V::Null && writes.id() == Some(0))
}
fn gain(round: &V, p: &V) -> bool {
    p["outcome"].is("invalid") && (round["mechanism"].is("syntax") || p["repairable"].yes())
}
fn qualified(round: &V) -> bool {
    round["samples"].items().len() == REQUIRED * 2
}
fn verified(round: &V) -> impl Iterator<Item = &V> {
    round["trials"]
        .items()
        .iter()
        .filter(|p| p["outcome"].is("passed"))
}
fn after(round: &V, p: &V) -> bool {
    p["applied"] == round["id"]
        && qualified(round)
        && n(&p["startedAt"]) >= n(&last(&round["samples"])["at"])
        && (round["mechanism"].is("syntax") || p["repairable"].yes())
}
fn proofs(round: &V) -> impl Iterator<Item = &V> {
    std::iter::once(&round["discovery"])
        .chain(round["samples"].items())
        .chain(round["trials"].items())
        .chain((!round["retired"].none()).then_some(&round["retired"]["proof"]))
}
fn history(r: &V) -> Vec<&V> {
    r["rounds"].items().iter().flat_map(proofs).collect()
}
fn day(d: &V) -> bool {
    if !d.exact(&[
        "day",
        "opportunities",
        "passed",
        "failed",
        "unsubmitted",
        "unknown",
        "guarded",
        "compared",
        "writes",
        "elapsedMs",
    ]) || !schema::day(&d["day"])
        || !METRICS.iter().all(|&k| count(&d[k]))
    {
        return false;
    }
    let v = |k: &str| n(&d[k]);
    v("opportunities") == v("passed") + v("failed") + v("unsubmitted") + v("unknown")
        && v("guarded") <= v("opportunities")
        && v("compared") <= v("guarded").min(v("passed"))
}
fn equal_proof(a: &V, b: &V) -> bool {
    // Both objects have the same validated primitive fields. Preserve
    // Object.is for negative zero but allow historical key order.
    matches!(a,V::Object(fields) if fields.iter().all(|(k,v)|match(v,&b[k.as_str()]){
      (V::Num(a),V::Num(b))=>a.to_bits()==b.to_bits(),(a,b)=>a==b
    }))
}
fn valid_round(round: &V, id: &V, previous: &V, history: &[&V]) -> bool {
    let mechanism = if previous.missing() {
        "syntax"
    } else {
        "trailing-comma"
    };
    let d = &round["discovery"];
    let samples = &round["samples"];
    let trials = &round["trials"];
    if !round.exact(&[
        "id",
        "mechanism",
        "parent",
        "discovery",
        "samples",
        "trials",
        "enabledAt",
        "retired",
    ]) || !round["mechanism"].is(mechanism)
        || &round["id"] != id
        || round["parent"] != previous["id"].maybe()
        || !previous.missing() && previous["retired"] == V::Null
        || !proof(d)
        || d["applied"] != V::Null
        || !gain(round, d)
        || !independent(d, history)
        || !previous.missing() && n(&d["startedAt"]) < n(&previous["retired"]["proof"]["at"])
        || samples.array().is_none_or(|s| s.len() > REQUIRED * 2)
        || trials.array().is_none_or(|s| s.len() > TRIALS)
    {
        return false;
    }
    let mut seen = history.to_vec();
    seen.push(d);
    let mut time = n(&d["at"]);
    let (mut wins, mut controls, mut passes) = (0, 0, 0);
    for s in samples.items() {
        if !proof(s)
            || s["applied"] != V::Null
            || !independent(s, &seen)
            || n(&s["startedAt"]) < time
        {
            return false;
        }
        if gain(round, s) {
            wins += 1
        } else if s["outcome"].is("passed") {
            controls += 1
        } else {
            return false;
        }
        if wins > REQUIRED || controls > REQUIRED {
            return false;
        }
        seen.push(s);
        time = n(&s["at"]);
    }
    for p in trials.items() {
        if !proof(p)
            || !after(round, p)
            || failure(p)
            || !independent(p, &seen)
            || n(&p["at"]) < time
            || passes >= REQUIRED
        {
            return false;
        }
        if p["outcome"].is("passed") {
            passes += 1
        }
        seen.push(p);
        time = n(&p["at"]);
    }
    if &round["enabledAt"]
        != if passes == REQUIRED {
            &last(trials)["at"]
        } else {
            &V::Null
        }
    {
        return false;
    }
    let stop = &round["retired"];
    let p = &stop["proof"];
    if *stop == V::Null {
        return round["enabledAt"] != V::Null || trials.items().len() < TRIALS;
    }
    if !stop.exact(&["reason", "proof"]) || !proof(p) || !after(round, p) {
        return false;
    }
    if stop["reason"].is("trial_incomplete") {
        return passes < REQUIRED && trials.items().len() == TRIALS && equal_proof(p, last(trials));
    }
    stop["reason"].is("regression")
        && failure(p)
        && n(&p["at"]) >= time
        && !seen.iter().any(|s| s["id"] == p["id"])
}
fn valid(r: &V, ids: &V, size: usize) -> bool {
    let (rounds, days, recent) = (&r["rounds"], &r["days"], &r["recent"]);
    if !r.exact(&["operation", "id", "rounds", "days", "recent"])
        || !r["operation"].is(WORKFLOW)
        || !r["id"].hex()
        || rounds.array().is_none_or(|a| a.len() > 2)
        || days.array().is_none_or(|a| {
            a.len() > DAYS
                || !a.iter().all(day)
                || a.windows(2)
                    .any(|pair| pair[1]["day"].text() <= pair[0]["day"].text())
        })
        || recent.array().is_none_or(|a| {
            a.len() > RECENT
                || !a.iter().all(V::hex)
                || a.iter().filter_map(V::text).collect::<BTreeSet<_>>().len() != a.len()
        })
        || size > RESERVE
    {
        return false;
    }
    let mut past = vec![];
    let mut previous = &V::Missing;
    for (i, round) in rounds.items().iter().enumerate() {
        if !valid_round(round, &ids[i], previous, &past) {
            return false;
        }
        past.extend(proofs(round));
        previous = round;
    }
    true
}
async fn current(round: &V) -> bool {
    for p in std::iter::once(&round["discovery"])
        .chain(round["samples"].items())
        .chain(verified(round))
    {
        if !ask(SOURCE, p["session"].clone()).await.yes() {
            return false;
        }
    }
    true
}
async fn approved(record: &V, opportunity: &V) -> bool {
    if !record["operation"].is(WORKFLOW) {
        return false;
    }
    let round = last(&record["rounds"]);
    if round.missing() {
        return false;
    }
    let retired = round["retired"] != V::Null;
    let enabled = round["enabledAt"] != V::Null;
    let current = !retired && qualified(round) && current(round).await;
    let independent =
        current && !enabled && !opportunity.missing() && independent(opportunity, &history(record));
    decisions::manifest_approved(
        retired as u32,
        round["samples"].items().len() as u32,
        current as u32,
        enabled as u32,
        (!opportunity.missing()) as u32,
        independent as u32,
    ) != 0
}
fn totals(with_events: bool) -> V {
    let mut t = record! {};
    if with_events {
        for key in EVENTS {
            t.set(key, 0)
        }
    }
    for key in METRICS {
        t.set(key, 0)
    }
    t
}
fn add(r: &mut V, key: &str, amount: f64) {
    r.set(key, r[key].num().unwrap_or_default() + amount)
}
fn metrics(r: &mut V, p: &V, date: V) {
    let mut days = r["days"].items().to_vec();
    let mut t = if let Some(i) = days.iter().position(|d| d["day"] == date) {
        days.remove(i)
    } else {
        let mut d = record! {"day"=>date};
        for key in METRICS {
            d.set(key, 0)
        }
        d
    };
    add(&mut t, "opportunities", 1.);
    add(&mut t, "writes", n(&p["writes"]));
    add(&mut t, "elapsedMs", n(&p["elapsedMs"]));
    if p["applied"] != V::Null {
        add(&mut t, "guarded", 1.);
        if p["outcome"].is("passed") {
            add(&mut t, "compared", 1.)
        }
    }
    let label = if failure(p) {
        "failed"
    } else if p["outcome"].is("passed") {
        "passed"
    } else if p["outcome"].is("unknown") {
        "unknown"
    } else {
        "unsubmitted"
    };
    add(&mut t, label, 1.);
    days.push(t);
    days.sort_by(|a, b| a["day"].text().cmp(&b["day"].text()));
    days.drain(..days.len().saturating_sub(DAYS));
    let mut recent = r["recent"].items().to_vec();
    recent.push(p["id"].clone());
    recent.drain(..recent.len().saturating_sub(RECENT));
    r.set("days", days);
    r.set("recent", recent)
}
async fn round_id(scope: &V, mechanism: &str) -> V {
    ask(HASH, list!["generation", scope, mechanism]).await
}
async fn advance(r: &mut V, p: &V) -> bool {
    let mut rounds = r["rounds"].items().to_vec();
    let round = rounds.last().unwrap_or(&V::Missing);
    let applied = p["applied"] != V::Null;
    let active = applied && approved(r, p).await && after(round, p);
    let mut trials = round["trials"].items().to_vec();
    trials.push(p.clone());
    let fresh = !applied && independent(p, &history(r));
    let state = if round.missing() {
        0
    } else if round["retired"] != V::Null {
        1
    } else {
        2
    };
    let after = state == 1
        && round["mechanism"].is("syntax")
        && p["repairable"].yes()
        && n(&p["startedAt"]) >= n(&round["retired"]["proof"]["at"]);
    let latest = round["samples"]
        .items()
        .last()
        .unwrap_or(&round["discovery"]);
    let eligible = fresh
        && state == 2
        && !qualified(round)
        && current(round).await
        && n(&p["startedAt"]) >= n(&latest["at"]);
    let gain_now = eligible && gain(round, p);
    let count = if eligible {
        round["samples"]
            .items()
            .iter()
            .filter(|s| {
                if gain_now {
                    gain(round, s)
                } else {
                    s["outcome"].is("passed")
                }
            })
            .count()
    } else {
        0
    };
    let action = decisions::manifest_action(
        applied as u32,
        active as u32,
        failure(p) as u32,
        (!round["enabledAt"].none()) as u32,
        trials.len() as u32,
        trials.iter().filter(|v| v["outcome"].is("passed")).count() as u32,
        fresh as u32,
        state,
        p["outcome"].is("invalid") as u32,
        after as u32,
        eligible as u32,
        gain_now as u32,
        p["outcome"].is("passed") as u32,
        count as u32,
    );
    match action {
        0 => return false,
        1 => return true,
        6 | 7 => {
            let mechanism = if action == 6 {
                "syntax"
            } else {
                "trailing-comma"
            };
            let next = record! {"id"=>round_id(&r["id"],mechanism).await,"mechanism"=>mechanism,"parent"=>round["id"].maybe(),
            "discovery"=>p,"samples"=>list![],"trials"=>list![],"enabledAt"=>V::Null,"retired"=>V::Null};
            rounds.push(next);
        }
        _ => {
            let Some(active) = rounds.last_mut() else {
                return false;
            };
            match action {
                2 => active.set("retired", record! {"reason"=>"regression","proof"=>p}),
                3..=5 => {
                    active.set("trials", trials);
                    match action {
                        3 => active.set("enabledAt", &p["at"]),
                        4 => active.set("retired", V::Null),
                        _ => {
                            active.set("retired", record! {"reason"=>"trial_incomplete","proof"=>p})
                        }
                    }
                }
                8 => {
                    let mut samples = active["samples"].items().to_vec();
                    samples.push(p.clone());
                    active.set("samples", samples)
                }
                _ => return false,
            }
        }
    }
    r.set("rounds", rounds);
    true
}
async fn settle(x: &V) -> V {
    let (scope, p) = (&x["scope"], &x["proof"]);
    if !scope.hex() || !proof(p) || !ask(SOURCE, p["session"].clone()).await.yes() {
        return V::Null;
    }
    let mut r = ask(RECORD, scope.clone()).await;
    if !r.missing() {
        if !r["operation"].is(WORKFLOW) {
            return V::Null;
        }
    } else {
        if p["applied"] != V::Null || x["length"].id().is_none_or(|i| i >= RULES) {
            return V::Null;
        }
        let sizes = ask(RESERVED, V::Null).await;
        let total = RESERVE
            + 2
            + sizes
                .items()
                .iter()
                .map(|a| {
                    1 + if a[0].is(WORKFLOW) {
                        RESERVE
                    } else {
                        a[1].id().unwrap_or(RESERVE)
                    }
                })
                .sum::<usize>();
        if total > x["bytes"].id().unwrap_or(0) {
            return V::Null;
        }
        r = record! {"operation"=>WORKFLOW,"id"=>scope,"rounds"=>list![],"days"=>list![],"recent"=>list![]}
    }
    if r["recent"].items().contains(&p["id"])
        || history(&r).iter().any(|s| s["id"] == p["id"])
        || !advance(&mut r, p).await
    {
        return V::Null;
    }
    metrics(&mut r, p, ask(DAY, p["at"].clone()).await);
    let ids = list![
        round_id(scope, "syntax").await,
        round_id(scope, "trailing-comma").await
    ];
    let bytes = ask(SIZE, r.clone()).await;
    if valid(&r, &ids, bytes.id().unwrap_or(usize::MAX)) {
        r
    } else {
        V::Null
    }
}

fn bucket<'a>(weeks: &'a mut [V; 2], date: &V, x: &V) -> Option<&'a mut V> {
    if date.text() >= x["start"].text() {
        Some(&mut weeks[0])
    } else if date.text() >= x["previous"].text() {
        Some(&mut weeks[1])
    } else {
        None
    }
}
fn latest(values: &[&V]) -> f64 {
    values
        .iter()
        .find(|v| !v.none())
        .and_then(|v| v.num())
        .unwrap_or(0.)
}
async fn view(x: &V) -> Option<V> {
    let mut weeks = [totals(true), totals(true)];
    let mut candidates = vec![];
    for i in 0..x["length"].id()? {
        let r = ask(RECORD, i.into()).await;
        if r["operation"].is(LEGACY) {
            candidates.push((
                latest(&[
                    &r["regression"]["at"],
                    &r["correction"]["at"],
                    &r["approvedAt"],
                    &r["discovery"]["at"],
                ]),
                0usize,
                record! {"id"=>r["id"].prefix(12,12,12),"mode"=>"legacy"},
            ));
            continue;
        }
        for d in r["days"].items() {
            if d["day"].text() <= x["today"].text()
                && let Some(total) = bucket(&mut weeks, &d["day"], x)
            {
                for key in METRICS {
                    add(total, key, n(&d[key]))
                }
            }
        }
        for (j, round) in r["rounds"].items().iter().enumerate() {
            let enabled = &round["enabledAt"];
            let stop = &round["retired"];
            let discovered = &round["discovery"]["at"];
            let trial = &last(&round["samples"])["at"];
            let retired = &stop["proof"]["at"];
            for (k, t) in EVENTS.iter().zip([
                discovered,
                if qualified(round) { trial } else { &V::Null },
                enabled,
                retired,
            ]) {
                if t.none() || n(t) > n(&x["now"]) {
                    continue;
                }
                if let Some(total) = bucket(&mut weeks, &ask(DAY, t.clone()).await, x) {
                    add(total, k, 1.)
                }
            }
            let mode = if *stop != V::Null {
                "isolated"
            } else if *enabled != V::Null {
                "approved"
            } else if qualified(round) {
                "trial"
            } else {
                "observing"
            };
            let samples = round["samples"].items();
            let row = record! {"id"=>round["id"].prefix(12,12,12),"generation"=>j+1,"mechanism"=>&round["mechanism"],
            "mode"=>mode,"sourceAdmitted"=>current(round).await,"gains"=>samples.iter().filter(|p|gain(round,p)).count(),
            "controls"=>samples.iter().filter(|p|p["outcome"].is("passed")).count(),"verified"=>verified(round).count(),
            "approvedAt"=>enabled,"rolledBackAt"=>retired.maybe(),"reason"=>stop["reason"].maybe()};
            candidates.push((
                latest(&[retired, &last(&round["trials"])["at"], trial, discovered]),
                j + 1,
                row,
            ));
        }
    }
    candidates.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| b.1.cmp(&a.1))
    });
    let rows = candidates
        .into_iter()
        .take(8)
        .map(|(_, _, r)| r)
        .collect::<Vec<V>>();
    let [current, previous] = weeks;
    Some(record! {"candidates"=>rows,"currentWeek"=>current,"previousWeek"=>previous})
}
pub async fn execute(x: V) -> Option<V> {
    Some(match x["op"].id()? {
        0 => approved(&x["record"], &x["opportunity"]).await.into(),
        1 => settle(&x).await,
        2 => view(&x).await?,
        _ => return None,
    })
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let r = &x[1];
    let v = match x[0].id()? {
        0 => list![WORKFLOW, CHINESE, ENGLISH],
        1 => V::Bool(if r["operation"].is(WORKFLOW) {
            valid(r, &x[2], x[3].id().unwrap_or(usize::MAX))
        } else {
            legacy(r)
        }),
        2 => V::Bool(r.array().is_some_and(|rows| {
            rows.len() <= RULES
                && rows
                    .iter()
                    .filter_map(V::text)
                    .collect::<BTreeSet<_>>()
                    .len()
                    == rows.len()
        })),
        3 => V::Bool(
            r.text()
                .is_some_and(|t| t.len() <= 8192 && !t.iter().any(|&u| matches!(u, 10 | 13))),
        ),
        4 => {
            if r.text().is_none() || r.units() > 128 {
                V::Null
            } else {
                record! {"target"=>r,"private"=>if x[2].missing(){V::Null}else{x[2].is("true").into()}}
            }
        }
        5 => match r.id()? {
            0 => V::Null,
            i => {
                record! {"outcome"=>*["invalid","invalid","passed","incorrect"].get(i-1)?,"repairable"=>i==1}
            }
        },
        6 => V::Bool(r.id().is_some_and(|i| i <= RULES)),
        _ => return None,
    };
    wire::encode(&v)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decline_negative_or_forged_duration() {
        let mut p = record! {"id"=>"0".repeat(64),"session"=>"s","task"=>"1".repeat(64),"input"=>"2".repeat(64),
        "startedAt"=>3,"at"=>4,"outcome"=>"unknown","repairable"=>false,"applied"=>V::Null,"writes"=>0,"elapsedMs"=>1};
        assert!(proof(&p));
        p.set("elapsedMs", 2);
        assert!(!proof(&p));
        p.set("at", 1);
        p.set("elapsedMs", -2);
        assert!(!proof(&p));
    }
    #[test]
    fn all_four_provenance_fields_must_be_new() {
        let a = record! {"id"=>"a","input"=>"a","task"=>"a","session"=>"a"};
        let b = record! {"id"=>"b","input"=>"b","task"=>"b","session"=>"b"};
        for k in ["id", "input", "task", "session"] {
            let mut c = b.clone();
            c.set(k, "a");
            assert!(!independent(&c, &[&a]));
        }
        assert!(independent(&b, &[&a]))
    }
}
