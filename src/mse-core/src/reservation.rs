//! One authorization path for dry-run and committed learning work. Always
//! reserve a whole staged write including the archived parent. The caller
//! never publishes a forecast and rolls back a refused live reservation.
use crate::{
    jobs::ask,
    migration,
    wire::{V, list, record},
    workflow,
};

const VALIDATE: i32 = 1;
const STATUS: i32 = 2;
const REPEAT: i32 = 3;
const ENABLED: i32 = 4;
const RESOLVE: i32 = 5;
const BUSY: i32 = 6;
const GATE: i32 = 7;
const DRAFT: i32 = 8;
const UPGRADE: i32 = 9;
const CLOCK: i32 = 10;
const TICKET: i32 = 11;
const STAGE: i32 = 12;
const PROGRESS: i32 = 13;
const APPLY: i32 = 14;
const ARCHIVE: i32 = 15;
const FITS: i32 = 16;
// Lesson JSON (4 KiB), UTF-8 instruction, two 160-unit labels, method
// window, request audit and numeric slack. Include the actual old edition.
const RESULT: usize = 4096 + 480 + 640 + 640 + 160 + 512 + 16;
fn reserve(kind: &V, archive: usize) -> (usize, usize) {
    if kind.is("revise") {
        (RESULT.saturating_add(archive), 0)
    } else if kind.is("reflect") {
        (RESULT, 1)
    } else if kind.is("digest") {
        (RESULT * 3, 3)
    } else {
        (1024, 1)
    }
}
pub(crate) fn terminal(reason: &V) -> u32 {
    match reason {
        t if t.is("truncated") => 1,
        t if t.is("output_too_large") => 2,
        t if t.is("needs_compaction") => 3,
        _ => 0,
    }
}
fn reject(reason: impl Into<V>) -> V {
    let why: V = reason.into();
    record! {"ok"=>false,"reason"=>why}
}
async fn startable(row: &V) -> V {
    let start = workflow::reflect_gate(
        row["kind"].any(&["tool_failure", "task_failure", "checker_failure"]) as u32,
        (row["ticket"] != V::Null) as u32,
        row["evidenceRevision"].num().unwrap_or(f64::NAN),
        row["attemptedRevision"].num().unwrap_or(f64::NAN),
    );
    match start {
        0 => return V::Null,
        1 => return "problem_kind_not_reflectable".into(),
        2 => return "reflection_in_flight".into(),
        _ => {}
    }
    // Only the last settled, priced truncation for this exact material
    // can authorize the same revision, never an unpriced attempt.
    let facts = ask(REPEAT, V::Null).await;
    let g = &facts[0];
    let last = &facts[1];
    match workflow::reflect_repeat(
        g["autoRetryAllowed"].yes() as u32,
        g["unknownCost"].yes() as u32,
        terminal(&g["terminal"]),
        (last["problemId"] == row["id"]) as u32,
        last["settled"].yes() as u32,
        last["known"].yes() as u32,
        terminal(&last["terminal"]),
        row["state"].is("waiting_evidence") as u32,
        (row["lessonId"] != V::Null) as u32,
        (row["evidenceRevision"] == row["attemptedRevision"]) as u32,
    ) {
        0 => V::Null,
        2 => "reflection_compaction_exhausted".into(),
        3 => "reflection_truncation_exhausted".into(),
        _ => "revision_already_attempted".into(),
    }
}
async fn now() -> V {
    ask(CLOCK, V::Null).await
}
async fn activate(kind: &V, ticket: &V, preview: bool) -> Result<V, V> {
    let clock = if preview { now().await } else { V::Missing };
    let stamp = async || if preview { clock.clone() } else { now().await };
    let patch = if kind.is("digest") {
        V::Null
    } else {
        let row = ask(STATUS, kind.clone()).await;
        if kind.is("reflect") {
            if row.missing() {
                return Err("state_changed".into());
            }
            record! {"state"=>"reflecting","attemptedRevision"=>&row["evidenceRevision"],"ticket"=>ticket,
            "reason"=>V::Null,"nextAttemptAt"=>0,"updatedAt"=>stamp().await}
        } else if kind.is("extract") {
            if !row["status"].is("pending") {
                return Err("state_changed".into());
            }
            record! {"status"=>"dispatched","ticket"=>ticket}
        } else {
            if row["ticket"] != V::Null {
                return Err("in_flight".into());
            }
            record! {"ticket"=>ticket,"updatedAt"=>stamp().await}
        }
    };
    ask(
        APPLY,
        list![kind, patch, &clock, !preview || kind.is("digest")],
    )
    .await;
    Ok(clock)
}
async fn reserve_request(x: &V, preview: bool) -> Option<V> {
    let kind = &x["kind"];
    if kind.is("digest") {
        let valid = ask(VALIDATE, V::Null).await;
        if !valid.yes() {
            return Some(reject(valid));
        }
    }
    let grant = if preview {
        let gate = ask(GATE, V::Null).await;
        if !gate["allow"].yes() {
            return Some(reject(&gate["reason"]));
        }
        if !ask(RESOLVE, V::Null).await.yes() {
            return Some(reject("no_source_route"));
        }
        if ask(BUSY, V::Null).await.yes() {
            return Some(reject("in_flight"));
        }
        let format = ask(DRAFT, V::Null).await.id()?;
        if format < 6 {
            let old = migration::migration_plan(0, format as u32, 0, 1) & 2 != 0;
            let time = if old { now().await } else { V::Null };
            ask(UPGRADE, list![old, time, 6]).await;
        }
        gate
    } else {
        if kind.is("reflect") {
            let current = ask(STATUS, kind.clone()).await;
            if current.missing() {
                return Some(reject(V::Null));
            }
            let why = startable(&current).await;
            if why != V::Null {
                return Some(reject(why));
            }
        }
        let mut stage = workflow::work_transition(0, ask(ENABLED, V::Null).await.yes() as u32);
        if stage == 1 {
            stage = workflow::work_transition(stage, ask(RESOLVE, V::Null).await.yes() as u32)
        }
        if stage == 2 {
            stage = workflow::work_transition(stage, (!ask(BUSY, V::Null).await.yes()) as u32)
        }
        if stage != 3 {
            return Some(reject(match stage {
                5 => "no_source_route",
                6 => "in_flight",
                _ => "paused",
            }));
        }
        let gate = ask(GATE, V::Null).await;
        if !gate["allow"].yes() {
            return Some(reject(&gate["reason"]));
        }
        gate
    };
    let ticket = if preview {
        "0".repeat(36).into()
    } else {
        ask(TICKET, V::Null).await
    };
    let staged = ask(STAGE, list![&ticket, grant]).await;
    if !staged.none() {
        return Some(reject(staged));
    }
    if kind.is("digest") {
        let advance = ask(PROGRESS, V::Null).await;
        if !advance.yes() {
            return Some(reject(advance));
        }
    }
    let clock = match activate(kind, &ticket, preview).await {
        Err(why) => return Some(reject(if preview { why } else { V::Null })),
        Ok(stamp) => stamp,
    };
    if !preview {
        return Some(record! {"ok"=>true});
    }
    let archive = if x["entry"].yes() {
        ask(ARCHIVE, clock).await.id()?
    } else {
        0
    };
    let (bytes, adds) = reserve(kind, archive);
    Some(if ask(FITS, list![bytes, adds]).await.yes() {
        record! {"ok"=>true,"bytes"=>bytes}
    } else {
        reject("storage_capacity")
    })
}
pub async fn execute(x: V) -> Option<V> {
    match x["op"].id()? {
        0 => Some(startable(&x["row"]).await),
        1 => reserve_request(&x, true).await,
        2 => reserve_request(&x, false).await,
        _ => None,
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reserve_exact_parent_only_for_a_revision() {
        assert_eq!(reserve(&"revise".into(), 603), (RESULT + 603, 0));
        assert_eq!(reserve(&"reflect".into(), 603), (RESULT, 1));
        assert_eq!(reserve(&"digest".into(), 0), (RESULT * 3, 3));
        assert_eq!(reserve(&"extract".into(), 0), (1024, 1))
    }
}
