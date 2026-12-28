//! First terminal fact owns the evidence. Revocation is edition-scoped,
//! exactly once, including feedback accumulated on later prompt boundaries.
use crate::{
    assessment, detection as det,
    jobs::ask,
    learning, materials, settlement as rule,
    wire::{self, V, list, record},
};
const CLOCK: i32 = 1;
const FACT: i32 = 2;
const RESOLVE: i32 = 3;
const STATS: i32 = 4;
const VOID: i32 = 5;
const RECEIPT: i32 = 6;
const STATE: i32 = 7;
const MATCH: i32 = 8;
const ADMIT: i32 = 9;
const LESSON: i32 = 10;
const FAILURE: i32 = 11;
const COMMIT: i32 = 12;
const ADAPT: i32 = 13;

pub fn eligible(e: &V) -> bool {
    e["type"].is("lesson") && !e["status"].is("retired") && e["problemId"].hex()
}
fn identity(a: &V, b: &V) -> bool {
    det::same(a, b, &["scope", "qualification", "id", "version"])
}
fn belongs(row: &V, turn: &V) -> bool {
    det::same(row, turn, &["turnKey", "session"])
}
async fn debit(rows: &V) -> Option<()> {
    for (i, f) in rows.items().iter().enumerate() {
        if learning::debit_allowed(f["kind"].is("recurrence") as u32, f["voided"].yes() as u32) == 0
        {
            continue;
        }
        let binding = ask(RESOLVE, list![&f["entryId"], &f["version"]]).await;
        if binding.none() {
            continue;
        }
        let current = &binding["current"];
        let live = binding["kind"].is("current");
        let mut patch = record! {};
        let mut credit = V::Null;
        if !current.none() {
            patch.set(
                "recurrences",
                learning::remove_credit(current["recurrences"].num()?),
            )
        }
        if live {
            let window = ask(STATS, V::Null).await;
            let old = window["recurrences"].num()?;
            let next = learning::undo_feedback(
                current["status"].is("needs_revision") as u32,
                old,
                window["checkFails"].num()?,
                current["unverified"].yes() as u32,
            );
            credit = learning::remove_credit(old).into();
            if next == 2 {
                patch.set("status", "pending")
            }
            patch.set("updatedAt", ask(CLOCK, V::Null).await);
        } else if !binding["stats"].none() {
            credit = learning::remove_credit(binding["stats"]["recurrences"].num()?).into();
        }
        ask(VOID, list![i, patch, credit]).await;
    }
    Some(())
}
async fn reconfirm(row: &V, x: &V) -> bool {
    if !row["mode"].is("matched") || row["problemId"].text().is_none() {
        return false;
    }
    let info = ask(MATCH, list![&row["id"], &row["version"], &row["problemId"]]).await;
    let entry = &info["entry"];
    if !info["kind"].is("current") || !eligible(entry) || info["capsule"].none() {
        return false;
    }
    if entry["signature"] != info["capsule"]["signature"] && entry["problemId"] != row["problemId"]
    {
        return false;
    }
    ask(ADMIT, x["sessionId"].clone()).await.yes()
        && ask(LESSON, V::Null).await.yes()
        && ask(FAILURE, V::Null).await.yes()
}
fn recurrent(rows: &V, r: &V) -> bool {
    rows.items()
        .iter()
        .any(|f| det::binds(r, f) && f["kind"].is("recurrence") && !f["voided"].yes())
}
async fn fixed(x: &V, event: bool) -> Option<()> {
    // Transfer only identities and statuses. The host retains the rows and
    // their full evidence and applies the returned permutation in place.
    let data = ask(STATE, V::Null).await;
    let mut rows = data["rows"].items().to_vec();
    if rows.is_empty() {
        return Some(());
    }
    let mut order = (0..rows.len()).collect::<Vec<_>>();
    let mut changes = vec![];
    let mut generation = data["generation"].num()?;
    if event {
        for i in 0..rows.len() {
            let r = &rows[i];
            if !belongs(r, x) || !r["mode"].is("matched") {
                continue;
            }
            let present = |m| rows.iter().any(|o| o["mode"].is(m) && identity(o, r));
            if rule::strategy_change(
                1,
                reconfirm(r, x).await as u32,
                present("approved") as u32,
                present("isolated") as u32,
                0,
                0,
            ) != 1
            {
                continue;
            }
            generation += 1.;
            rows[i].set("mode", "approved");
            changes.push(list![i,record!{"mode"=>"approved","generation"=>generation,"reason"=>"same_turn_native_failure_match"},true]);
        }
        let mut isolated = vec![];
        for (i, r) in rows.iter().enumerate() {
            if !belongs(r, x)
                || !r["mode"].is("active")
                || !x["offers"]
                    .items()
                    .iter()
                    .any(|o| det::edition(o, r) && o["mode"].is("method"))
            {
                continue;
            }
            let prior = order
                .iter()
                .any(|&j| rows[j]["mode"].is("isolated") && identity(r, &rows[j]))
                || isolated.iter().any(|&j: &usize| identity(r, &rows[j]));
            let checker = assessment::failed(x["feedback"].items().iter(), &r["id"], &r["version"]);
            let action = rule::strategy_change(
                0,
                1,
                0,
                prior as u32,
                recurrent(&x["feedback"], r) as u32,
                checker as u32,
            );
            if action == 0 {
                continue;
            }
            order.retain(|&j| !identity(r, &rows[j]));
            generation += 1.;
            let reason = if action == 3 {
                "native_checker_failure"
            } else {
                "same_signature_recurrence"
            };
            isolated.push(i);
            changes.push(list![
                i,
                record! {"mode"=>"isolated","generation"=>generation,"reason"=>reason},
                false
            ]);
        }
        for &i in &isolated {
            rows[i].set("mode", "isolated")
        }
        order.extend(isolated);
    }
    let retained = order
        .into_iter()
        .filter(|&i| {
            !(belongs(&rows[i], x) && rows[i]["mode"].any(&["shadow", "matched", "active"]))
        })
        .map(V::from)
        .collect::<Vec<_>>();
    ask(COMMIT, list![generation, changes, retained]).await;
    Some(())
}
pub async fn execute(x: V) -> Option<V> {
    let outcome = &x["outcome"];
    let before = &x["prior"];
    let receipt = &x["receipt"];
    let bits = learning::settle_turn(
        (*before == V::Null) as u32,
        (before == outcome) as u32,
        outcome.is("cancelled") as u32,
        (!receipt.none()) as u32,
        receipt["settled"].yes() as u32,
    );
    if bits & 1 != 0 {
        ask(
            FACT,
            record! {"outcome"=>outcome,"evidenceBrief"=>&x["brief"],"evidenceHash"=>&x["hash"],
            "settledAt"=>ask(CLOCK,V::Null).await},
        )
        .await;
    }
    if bits & 4 != 0 {
        debit(&x["feedback"]).await?
    }
    if bits & 8 != 0 {
        return Some(record! {"ok"=>true,"duplicate"=>true});
    }
    if bits & 16 != 0 {
        let source = if x["routeId"].hex() {
            record! {"routeId"=>&x["routeId"]}
        } else {
            V::Null
        };
        ask(RECEIPT,record!{"settled"=>true,"outcome"=>outcome,"evidenceHash"=>&x["hash"],"source"=>source}).await;
    }
    let final_outcome = if bits & 2 != 0 {
        outcome.clone()
    } else {
        V::Null
    };
    let event = rule::strategy_event(
        final_outcome.is("failed") as u32,
        x["allowed"].yes() as u32,
        (!receipt.none()) as u32,
        (bits & 16 != 0) as u32,
        outcome.is("failed") as u32,
    ) != 0;
    if x["fixed"].yes() {
        fixed(&x, event).await?
    }
    ask(ADAPT, final_outcome).await;
    Some(if bits & 16 != 0 {
        record! {"ok"=>true,"settled"=>true}
    } else {
        record! {"ok"=>true,"settledFact"=>true}
    })
}
// Use the same probe transition as promotion. Only an early denial
// (which records the reason and drops the probe) is independent of the
// catalogue. Any feedback, fixed strategy or objective path gets the
// original full draft. A conflicting replay also denies with null outcome.
fn draft(x: &V) -> u32 {
    if x[1].num() != Some(6.) || x[8].num() != Some(6.) {
        return 0;
    }
    let outcome = materials::outcome(&x[2]);
    let start = rule::probe_step(0, 1, outcome, x[7].yes() as u32, 0, 1, 1);
    let full = x[3].yes() || x[4].yes() || x[5].yes() || (x[6].yes() && start != 2);
    crate::migration::fact_draft(6, 1, full as u32)
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let out = match x[0].id()? {
        0 => match learning::outcome_gate(materials::outcome(&x[1]), x[2].yes() as u32) {
            0 => "invalid_outcome".into(),
            2 => "verified_requires_evidence".into(),
            _ => V::Null,
        },
        1 => V::from(x[2].is("method") && eligible(&x[1])),
        2 => V::from(draft(&x) as usize),
        _ => return None,
    };
    wire::encode(&out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn projection_only_when_no_edition_can_be_accessed() {
        for result in ["failed", "cancelled", "verified", "unknown"] {
            for mask in 0..32 {
                let has = |bit| mask & bit != 0;
                let debit_or_strategy = mask & 7 != 0;
                let probe = has(8);
                let objective = has(16) && result != "cancelled";
                let full = debit_or_strategy || probe && (objective || result == "failed");
                for format in [0, 3, 4, 5, 6] {
                    let request =
                        list![2, 6, result, has(1), has(2), has(4), probe, has(16), format];
                    assert_eq!(
                        draft(&request),
                        if format != 6 {
                            0
                        } else if full {
                            2
                        } else {
                            1
                        }
                    );
                }
            }
        }
    }
    #[test]
    fn no_credit_for_neighboring_edition() {
        let rows = list![record! {"entryId"=>"m","version"=>2,"kind"=>"recurrence"}];
        assert!(!recurrent(&rows, &record! {"id"=>"m","version"=>1}));
        assert!(recurrent(&rows, &record! {"id"=>"m","version"=>2}));
        assert!(!identity(&record! {"scope"=>"s"}, &record! {"scope"=>"t"}))
    }
}
