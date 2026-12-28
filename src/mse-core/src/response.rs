//! Settlement runs inside one host transaction. Only the host may resolve a
//! ticket, call a live guard, load a historical row or mutate a durable draft.
//! Corrections, lesson versions and digest output use the same audit gate.
use crate::{
    jobs::ask,
    ledger,
    reservation::terminal,
    settlement as policy,
    wire::{V, list, record},
    workflow,
};

#[path = "lesson_commit.rs"]
mod lesson_commit;
#[path = "rule_commit.rs"]
mod rule_commit;

// Closed capabilities. Handles are valid only during the current lease.
const NOW: i32 = 1;
const HASH: i32 = 2;
const PATCH: i32 = 3;
const PAUSED: i32 = 4;
const ORIGIN: i32 = 5;
const PERMIT: i32 = 6;
const PROBLEM: i32 = 7;
const CANDIDATE: i32 = 8;
const DAY: i32 = 9;
const PARSE: i32 = 10;
const EDITION: i32 = 11;
const HISTORY: i32 = 12;
const ADMIT: i32 = 13;
const ARCHIVE: i32 = 14;
const SNAPSHOT: i32 = 15;
const ENTRY_KEY: i32 = 16;
const APPEND: i32 = 17;
const SHAPE: i32 = 18;
const REFERENCE: i32 = 19;
const RECHECK: i32 = 20;
const ASSESS: i32 = 21;
const RULE_KEY: i32 = 22;
const ACTIVE: i32 = 23;
const RECEIPT: i32 = 0;
const MATERIAL: i32 = 1;
const CORRECTION: i32 = 2;
const LINK: i32 = 3;
const PARENT: i32 = 4;
const REVISION: i32 = 5;
const RELEASE: i32 = 6;
async fn now() -> V {
    ask(NOW, V::Null).await
}
async fn patch(target: i32, data: V) {
    ask(PATCH, list![target, data]).await;
}
async fn clear(target: i32, data: V, keys: V) {
    ask(PATCH, list![target, data, keys]).await;
}
fn error(code: impl Into<V>) -> V {
    let why: V = code.into();
    record! {"ok"=>false,"code"=>why}
}
fn refused(code: impl Into<V>) -> V {
    let mut out = error(code);
    out.set("settled", true);
    out
}
// A total is the only authoritative price. Keep partial observations exactly,
// but never turn partial totals into grants to replay an unpriced attempt.
fn usage(obs: &V) -> V {
    let mut data = record! {};
    let mut any = false;
    for key in [
        "input",
        "output",
        "cached",
        "cacheWrite",
        "reasoning",
        "total",
    ] {
        let valid = obs[key].integer().is_some();
        any |= valid;
        data.set(key, if valid { &obs[key] } else { &V::Null })
    }
    if !any {
        return V::Null;
    }
    data.set("known", obs["total"].integer().is_some());
    data
}
fn finish_token(s: &V) -> bool {
    s.text().is_some_and(|chars| {
        (1..=24).contains(&chars.len())
            && matches!(chars[0], 97..=122)
            && chars.iter().all(|&c| matches!(c, 97..=122 | 95 | 45))
    })
}
fn output(x: &V, aborted: bool, reason: &V) -> V {
    let (size, kind) = (&x["bytes"], &x["finish"]);
    let mut audit = record! {};
    if size.id().is_some_and(|n| n <= 65536) {
        audit.set("outputBytes", size)
    }
    if finish_token(kind) {
        audit.set("finishKind", kind)
    }
    if aborted
        && size.id() == Some(0)
        && terminal(reason) != 0
        && x["label"].any(&["max-tokens", "length"])
    {
        audit.set("verdictCode", "generation_limit_no_text")
    }
    audit
}
struct Request<'a> {
    row: &'a V,
    gate: &'a V,
    priced: bool,
}
impl Request<'_> {
    async fn close(&self, code: impl Into<V>, aborted: bool) {
        let reason: V = code.into();
        patch(RECEIPT, record! {"terminal"=>&reason}).await;
        if self.gate.missing() {
            return;
        }
        let mut update = record! {"terminal"=>&reason,"updatedAt"=>now().await};
        match workflow::close_work(
            terminal(&reason),
            self.priced as u32,
            self.gate["attempts"].num().unwrap_or(f64::NAN),
            self.row["split"].yes() as u32,
            aborted as u32,
        ) {
            1 => update.set("unknownCost", true),
            2 => update.set("autoRetryAllowed", true),
            _ => {}
        }
        patch(MATERIAL, update).await;
    }
    async fn unprice(&self) {
        patch(RECEIPT, record! {"settled"=>true}).await;
        if !self.gate.missing() {
            patch(
                MATERIAL,
                record! {"unknownCost"=>true,"terminal"=>"usage_unknown","updatedAt"=>now().await},
            )
            .await;
        }
    }
    async fn live(&self, x: &V) -> bool {
        let extract = self.row["kind"].is("extract");
        if extract {
            let c = ask(CANDIDATE, V::Null).await;
            if c.missing() || !ask(PERMIT, c["sessionId"].clone()).await.yes() {
                return false;
            }
        } else if !x["direct"].none() {
            return x["direct"] == self.row["routeId"];
        }
        let source = ask(ORIGIN, V::Null).await;
        !source.none()
            && source["sessionId"] == self.row["sourceSessionId"]
            && source["routeId"] == self.row["routeId"]
    }
    async fn release(&self, at: V, refused: bool) -> Option<()> {
        if self.row["kind"].is("extract") && !ask(CANDIDATE, V::Null).await.missing() {
            let mut reset = record! {"status"=>"pending","ticket"=>V::Null};
            if refused {
                reset.set("reason", V::Null)
            } else if !self.priced {
                reset.set("status", "unknown_cost");
                reset.set("reason", "unknown_cost");
            }
            patch(CORRECTION, reset).await
        }
        let time = if at.missing() { now().await } else { at };
        let problem = ask(PROBLEM, RELEASE.into()).await;
        if !problem.missing() {
            let change = ledger::transition(&list![
                9,
                problem,
                time,
                2,
                "attempt_aborted",
                "attempt_aborted"
            ])?;
            patch(RELEASE, change).await
        }
        Some(())
    }
}
async fn abort(r: &Request<'_>, x: &V, observed: &V) -> Option<V> {
    if r.row.missing() || r.row["settled"].yes() {
        return Some(record! {"ok"=>true,"already"=>true});
    }
    let code = if x["failure"].none() {
        V::from("aborted")
    } else {
        x["failure"].clone()
    };
    let mut state = output(x, true, &code);
    state.set("settled", true);
    state.set("terminal", &code);
    state.set("usage", observed);
    patch(RECEIPT, state).await;
    r.close(code, true).await;
    r.release(V::Missing, false).await?;
    Some(record! {"ok"=>true,"usageKnown"=>r.priced})
}
async fn abandon(x: &V) -> Option<V> {
    let time = now().await;
    let mut count = 0;
    let n = ask(ACTIVE, V::Null).await.id()?;
    for i in 0..n {
        let current = ask(ACTIVE, i.into()).await;
        let row = &current["row"];
        let stale = workflow::work_timeout(
            time.num()?,
            row["at"].num().unwrap_or(f64::NAN),
            (row["dispatchedAt"] != V::Null) as u32,
            row["dispatchedAt"].num().unwrap_or(f64::NAN),
            x["maxAge"].num().unwrap_or(f64::NAN),
        );
        if stale == 0 {
            continue;
        }
        let priced = stale == 1;
        let r = Request {
            row,
            gate: &current["gate"],
            priced,
        };
        let reason = if priced {
            "stale_unsent"
        } else {
            "stale_unknown_cost"
        };
        let charge = if priced {
            record! {"input"=>0,"output"=>0,"cached"=>0,"cacheWrite"=>0,"reasoning"=>0,"total"=>0,"known"=>true}
        } else {
            V::Null
        };
        patch(
            RECEIPT,
            record! {"settled"=>true,"terminal"=>reason,"usage"=>charge},
        )
        .await;
        if !r.gate.missing() {
            let mut audit = record! {"terminal"=>reason};
            if !priced {
                audit.set("unknownCost", true)
            }
            audit.set("updatedAt", &time);
            patch(MATERIAL, audit).await;
        }
        r.release(time.clone(), false).await?;
        count += 1;
    }
    Some(record! {"ok"=>true,"released"=>count})
}
async fn dispatched(r: &Request<'_>) -> V {
    if r.row.missing() || r.row["settled"].yes() {
        return error("unknown_ticket");
    }
    let key = ask(HASH, list![&r.row["requestHash"], now().await]).await;
    patch(
        RECEIPT,
        record! {"dispatchHash"=>&key,"dispatchedAt"=>now().await},
    )
    .await;
    record! {"ok"=>true,"dispatchHash"=>key}
}
async fn retry(r: &Request<'_>) -> V {
    if r.row.missing() || !r.row["settled"].yes() {
        return error("unknown_ticket");
    }
    match workflow::manual_retry(
        (!r.gate.missing()) as u32,
        (!r.gate["unknownCost"].yes()) as u32,
        r.gate["manualAllowed"].yes() as u32,
    ) {
        1 => return error("material_gone"),
        2 => return error("unknown_cost_never_replayed"),
        3 => return record! {"ok"=>true,"already"=>true},
        _ => {}
    }
    patch(
        MATERIAL,
        record! {"manualAllowed"=>true,"ticket"=>&r.row["ticket"],"updatedAt"=>now().await},
    )
    .await;
    record! {"ok"=>true,"material"=>r.row["material"].prefix(12,12,usize::MAX)}
}
async fn finish(r: &Request<'_>, x: &V, observed: &V) -> Option<V> {
    let row = r.row;
    match policy::work_route(
        (!row.missing()) as u32,
        row["settled"].yes() as u32,
        0,
        1,
        1,
        0,
    ) {
        1 => return Some(error("unknown_ticket")),
        2 => return Some(record! {"noCommit"=>record!{"ok"=>true,"duplicate"=>true}}),
        _ => (),
    }
    let kind = if row["kind"].is("extract") {
        1
    } else if row["kind"].is("digest") {
        2
    } else if row["kind"].is("reflect") {
        3
    } else {
        0
    };
    let audit = output(x, false, &V::Null);
    patch(RECEIPT, audit).await;
    let paused = ask(PAUSED, V::Null).await.yes();
    let live = !paused && r.live(x).await;
    let action = policy::work_route(
        1,
        0,
        paused as u32,
        live as u32,
        (!observed.none()) as u32,
        kind,
    );
    patch(RECEIPT, record! {"usage"=>observed}).await;
    let task = action & 15;
    if matches!(task, 3 | 4) {
        let code = if task == 3 {
            "paused_refusal"
        } else {
            "route_mismatch"
        };
        patch(RECEIPT, record! {"settled"=>true}).await;
        r.close(code, false).await;
        r.release(V::Missing, true).await?;
        return Some(refused(code));
    }
    if action & 16 != 0 {
        r.unprice().await
    }
    match task {
        5 => rule_commit::apply(r).await,
        6 => {
            patch(RECEIPT, record! {"settled"=>true}).await;
            let saved = ask(DAY, V::Null).await;
            r.close(
                if saved["ok"].yes() {
                    "committed"
                } else {
                    "digest_invalid"
                },
                false,
            )
            .await;
            Some(record! {"ok"=>saved["ok"].yes(),"saved"=>saved})
        }
        7 | 8 => lesson_commit::apply(r, task == 7).await,
        _ => None,
    }
}
pub async fn execute(x: V) -> Option<V> {
    let observation = usage(&x["usage"]);
    let request = Request {
        row: &x["row"],
        gate: &x["gate"],
        priced: observation["known"].yes(),
    };
    match x["op"].id()? {
        0 => finish(&request, &x, &observation).await,
        1 => abort(&request, &x, &observation).await,
        2 => abandon(&x).await,
        3 => Some(dispatched(&request).await),
        4 => Some(retry(&request).await),
        _ => None,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_observations_are_not_known_prices() {
        assert_eq!(usage(&record! {"total"=>"0","input"=>1.5}), V::Null);
        assert!(!usage(&record! {"cached"=>0,"total"=>9_007_199_254_740_992.})["known"].yes());
        assert!(usage(&record! {"total"=>0})["known"].yes())
    }
    #[test]
    fn observable_limit_is_not_an_inference_about_reasoning() {
        let x = record! {"bytes"=>0,"finish"=>"max-tokens","label"=>"max-tokens"};
        assert!(
            output(&x, true, &"truncated".into())["verdictCode"].is("generation_limit_no_text")
        );
        assert!(output(&x, true, &"network".into())["verdictCode"].missing());
        assert!(!finish_token(&"injected\n".into()) && !finish_token(&"STOP".into()));
    }
}
