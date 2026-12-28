//! Method lineage and revision evidence. Preserve original counters and
//! provenance. A partial legacy row never inherits a newer edition's lesson.
use crate::wire::{self, V, list, record};
use crate::{authority, decisions, jobs::ask, learning};
const HISTORY_BYTES: usize = 6144;
const PROMPT_BYTES: usize = 1536;
const SESSIONS: usize = 4;
fn lower(v: &V, otherwise: impl Into<V>) -> V {
    if v.none() {
        otherwise.into()
    } else {
        v.clone()
    }
}
fn normalize(v: &V) -> V {
    let mut out = Vec::new();
    let mut gap = false;
    for &u in v.text().unwrap_or_default() {
        if authority::space(u as u32) {
            gap = !out.is_empty();
            continue;
        }
        if gap {
            out.push(32);
            gap = false
        }
        out.push(u)
    }
    V::Text(out)
}
fn units(v: &V, n: usize) -> V {
    v.prefix(usize::MAX, n, usize::MAX)
}
fn own(s: &V, version: &V) -> bool {
    s["version"].integer().is_some() && &s["version"] == version
}
fn positive(x: &V) -> bool {
    x.num().is_some_and(|n| n > 0.)
}
pub(crate) fn stats(v: &V, at: &V, complete: bool) -> V {
    record! {"version"=>v,"since"=>at,"coverage"=>if complete{"complete"}else{"since_upgrade"},
    "injected"=>0,"recurrences"=>0,"checkPasses"=>0,"checkFails"=>0}
}
fn window(r: &V, now: &V, mode: usize) -> V {
    let s = &r["methodStats"];
    let version = &r["version"];
    let known = own(s, version);
    match mode {
        0 if known => s.clone(),
        0 => {
            let at = if r["updatedAt"].finite() {
                r["updatedAt"].clone()
            } else if now.finite() {
                now.clone()
            } else {
                V::from(0)
            };
            stats(&lower(version, 1), &at, false)
        }
        1 if known => V::Null,
        1 => stats(
            version,
            now,
            !positive(&r["injected"]) && !positive(&r["recurrences"]) && r["superseded"] == V::Null,
        ),
        _ if r["stats"].none() => stats(version, now, false),
        _ => V::Null,
    }
}
pub(crate) fn unique(items: &V, cap: usize) -> Vec<V> {
    let mut result = vec![];
    for v in items.items() {
        if let Some(t) = v.text().filter(|t| !t.is_empty()) {
            let cut = V::Text(t[..t.len().min(512)].to_vec());
            if !result.contains(&cut) {
                result.push(cut)
            }
            if result.len() >= cap {
                break;
            }
        }
    }
    result
}
#[unsafe(no_mangle)]
pub extern "C" fn provenance_mode(primary: u32, multiple: u32) -> u32 {
    if multiple != 0 {
        2
    } else {
        u32::from(primary != 0)
    }
}
fn sources(one: &V, multiple: &V, dedup: bool) -> Vec<V> {
    let mut out = vec![];
    if one.units() > 0 {
        out.push(one.clone())
    }
    for item in unique(multiple, SESSIONS) {
        if !dedup || !out.contains(&item) {
            out.push(item)
        }
    }
    out
}
fn archive(e: &V, reason: &V, now: &V) -> V {
    let stats = &e["methodStats"];
    let mut row = record! {"entryId"=>&e["id"],"version"=>&e["version"],"instruction"=>&e["instruction"],
    "applicability"=>lower(&e["applicability"],""),"exclusions"=>lower(&e["exclusions"],""),
    "visibility"=>&e["visibility"],"lesson"=>e["lesson"].maybe(),"originScope"=>&e["originScope"],
    "originEnvironment"=>&e["originEnvironment"],"originSession"=>e["originSession"].maybe(),
    "stats"=>if own(stats,&e["version"]){stats.clone()}else{V::Null},"status"=>&e["status"],
    "reason"=>units(reason,64),"archivedAt"=>now,"evidenceHash"=>e["evidenceHash"].maybe()};
    let sessions = unique(&e["originSessions"], SESSIONS);
    if !sessions.is_empty() {
        row.set("originSessions", sessions)
    }
    row
}
fn fits(instruction: &V, bytes: &V) -> bool {
    (1..=240).contains(&instruction.points())
        && instruction.bytes() <= 480
        && bytes.id().is_some_and(|n| n <= HISTORY_BYTES)
}
fn admit(material: bool, source: bool) -> V {
    let code = decisions::archive_admission(material as u32, source as u32);
    record! {"admitted"=>code==0,"reason"=>match code{1=>"material_unverified".into(),2=>"source_unverified".into(),_=>V::Null}}
}
async fn permitted(row: &V, guard: bool) -> bool {
    if !guard {
        return true;
    }
    let names = sources(&row["originSession"], &row["originSessions"], false);
    if names.is_empty() {
        return false;
    }
    for id in names {
        if !ask(2, id).await.yes() {
            return false;
        }
    }
    true
}
async fn admission(row: &V, guard: bool) -> V {
    let material = ask(
        1,
        list![
            &row["instruction"],
            &row["applicability"],
            &row["exclusions"],
            lower(&row["lesson"]["verification"]["check"], ""),
            lower(&row["lesson"]["failurePattern"], "")
        ],
    )
    .await
    .yes();
    admit(material, material && permitted(row, guard).await)
}
fn summary(r: &V, admission: &V) -> V {
    let stats = &r["stats"];
    let allowed = admission["admitted"].yes();
    let value = |k: &str| stats[k].num().unwrap_or(f64::NAN);
    let code = decisions::history_reason(
        r["status"].is("legacy_partial") as u32,
        value("recurrences"),
        value("checkFails"),
        value("checkPasses"),
    ) as usize;
    let reason = [
        "legacy_partial",
        "matched_failure",
        "check_failed",
        "check_passed",
        "no_observed_result",
    ][code];
    let check = units(&r["lesson"]["verification"]["check"], 160);
    record! {"version"=>&r["version"],"status"=>&r["status"],"recurrences"=>lower(&stats["recurrences"],0),
    "checkFails"=>lower(&stats["checkFails"],0),"checkPasses"=>lower(&stats["checkPasses"],0),
    "instruction"=>if allowed{units(&r["instruction"],160)}else{V::Null},
    "check"=>if allowed&&check.units()>0{check}else{V::Null},
    "reason"=>if allowed{V::from(reason)}else{admission["reason"].clone()}}
}
fn attribution(x: &V) -> V {
    let receipt = &x[1];
    let id = &x[2];
    let version = &x[3];
    let offered = receipt["offered"]
        .items()
        .iter()
        .position(|r| &r["id"] == id && (*version == V::Null || &r["version"] == version));
    let row = offered.map_or(&V::Missing, |i| &receipt["offered"][i]);
    let cancelled = receipt["settled"].yes() && receipt["outcome"].is("cancelled");
    let guard = row["mode"].is("guard");
    if offered.is_some() && !guard && !cancelled && x.items().len() == 4 {
        return record! {"index"=>offered.unwrap(),"resolve"=>&row["version"]};
    }
    let target = &x[4];
    let partial = target["kind"].is("history")
        && (target["missingLesson"].yes() || target["status"].is("legacy_partial"));
    let kind = if target.none() {
        0
    } else if partial {
        2
    } else {
        1
    };
    let code = learning::attribution(
        (!receipt.none()) as u32,
        offered.is_some() as u32,
        cancelled as u32,
        guard as u32,
        kind,
    ) as usize;
    let reason = [
        "",
        "no_injection_this_turn",
        "version_not_injected_this_turn",
        "cancelled_turn_not_creditable",
        "guard_not_method_credit",
        "version_evidence_missing",
        "version_evidence_partial",
    ][code];
    let mut result =
        record! {"admitted"=>code==0,"reason"=>if code==0{V::Null}else{V::from(reason)}};
    if code == 0 || code == 6 {
        result.set("target", true)
    }
    if matches!(code, 0 | 3 | 6) {
        result.set("offered", offered.unwrap_or(0))
    }
    result
}
pub async fn request(x: V) -> Option<V> {
    let row = &x[1];
    let guard = x[2].yes();
    Some(match x[0].id()? {
        0 => V::from(permitted(row, guard).await),
        1 => admission(row, guard).await,
        2 => {
            let mut out = Vec::new();
            for index in row.items() {
                let r = ask(3, index.clone()).await;
                let permit = admission(&r, guard).await;
                let s = summary(&r, &permit);
                out.push(s);
                if ask(4, V::Array(out.clone()))
                    .await
                    .id()
                    .is_none_or(|n| n > PROMPT_BYTES)
                {
                    out.pop();
                    break;
                }
            }
            V::Array(out)
        }
        _ => return None,
    })
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let r = &x[1];
    let out = match x[0].id()? {
        0 => normalize(r),
        1 => record! {"steps"=>V::Array(r.items().iter().map(normalize).collect()),
        "verification"=>record!{"check"=>normalize(&x[2]),"expected"=>normalize(&x[3])}},
        2 => window(r, &x[2], x[3].id()?),
        3 => V::Array(sources(r, &x[2], true)),
        4 => {
            let sessions = unique(r, usize::MAX);
            let overflow = sessions.len() as f64 > x[2].num().unwrap_or(4.);
            record! {"sessions"=>if overflow{vec![]}else{sessions},"overflow"=>overflow}
        }
        5 => archive(r, &x[2], &x[3]),
        6 => V::from(fits(r, &x[2])),
        7 => {
            V::from(!r["lesson"].none() && !r["stats"].none() && !r["status"].is("legacy_partial"))
        }
        8 => {
            let known = own(&r["methodStats"], &r["version"]);
            let w = window(r, &x[2], 0);
            let count = |n: &V| if positive(n) { n.clone() } else { V::from("") };
            let check = if known && positive(&w["checkFails"]) {
                units(&normalize(&x[3]), 80)
            } else {
                V::from("")
            };
            let pattern = normalize(&x[4]).prefix(60, usize::MAX, 180);
            list![
                known,
                count(&w["recurrences"]),
                count(&w["checkFails"]),
                count(&w["checkPasses"]),
                count(&r["recurrences"]),
                check,
                pattern
            ]
        }
        9 => V::from(if r.text().is_none() || x[2].integer().is_none() {
            0
        } else if x[3] == x[2] {
            1
        } else {
            2
        }),
        10 => attribution(&x),
        11 => V::from(r.id().is_some_and(|n| n <= PROMPT_BYTES)),
        12 => record! {"count"=>r,"limit"=>V::Null,"full"=>false,"reserveBytes"=>HISTORY_BYTES},
        13 => {
            if r.yes() {
                record! {"ok"=>true,"duplicate"=>true}
            } else if x[2].yes() {
                record! {"ok"=>true}
            } else {
                record! {"ok"=>false,"code"=>"method_history_row_too_large"}
            }
        }
        _ => return None,
    };
    wire::encode(&out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn old_windows_never_claim_unobserved_activity() {
        let e = record! {"version"=>3,"methodStats"=>record!{"version"=>2,"checkFails"=>91},"injected"=>9,"superseded"=>V::Null};
        for mode in 0..=1 {
            let w = window(&e, &V::from(17), mode);
            assert!(w["coverage"].is("since_upgrade"));
            assert_eq!(w["checkFails"].id(), Some(0));
        }
        assert!(archive(&e, &"why".into(), &3.into())["stats"].none())
    }
    #[test]
    fn cannot_attach_a_different_edition() {
        let v = record! {"offered"=>list![record!{"id"=>"id","version"=>3}]};
        assert!(attribution(&list![10, v, "id", 4])["reason"].is("version_not_injected_this_turn"));
    }
}
