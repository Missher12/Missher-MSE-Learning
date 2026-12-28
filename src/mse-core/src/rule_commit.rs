//! A correction may only supersede the exact version that was explicitly
//! named. Revalidate the action against frozen trusted text before admitting
//! either of the two extraction rows. A replacement needs a new saved rule.
use super::*;
fn ignored(reason: impl Into<V>) -> V {
    let why: V = reason.into();
    record! {"ok"=>true,"saved"=>list![],"kind"=>"extract","reason"=>why}
}
fn invalidate(basis: &str) -> V {
    record! {"durability"=>"uncertain","scope"=>"uncertain","basis"=>basis,"result"=>"ignored","reason"=>"invalid_result"}
}
async fn authorize(c: &V) -> Result<V, &'static str> {
    let frozen = &c["revision"];
    if frozen.none() {
        return Ok(V::Null);
    }
    let live = ask(REFERENCE, frozen["id"].clone()).await;
    match policy::revision_target(
        frozen["state"].is("ambiguous") as u32,
        (!live.missing()) as u32,
        live["status"].is("retired") as u32,
        (live["version"] == frozen["version"]) as u32,
        (live["digest"] == frozen["digest"]) as u32,
        live["intent"].yes() as u32,
    ) {
        1 => return Err("revision_target_ambiguous"),
        2 => return Err("stale_target"),
        _ => {}
    }
    let action = if frozen["action"].is("replace") {
        "replace"
    } else {
        "retire"
    };
    let proof = &frozen["intentEvidence"];
    if proof.text().is_none() || !ask(RECHECK, proof.clone()).await.is(action) {
        return Err("revision_authorization_unverified");
    }
    Ok(record! {"action"=>action,"version"=>&live["version"],"instruction"=>&live["instruction"]})
}
fn audit(d: &V, reason: &V) -> V {
    record! {"durability"=>&d["durability"],"scope"=>&d["scope"],"basis"=>&d["basis"],
    "result"=>if reason==&V::Null{"saved"}else{"ignored"},"reason"=>reason}
}
async fn admit(i: usize, c: &V, parent: &V, slots: &mut i32) -> (V, V) {
    let verdict = ask(ASSESS, i.into()).await;
    let d = &verdict["decision"];
    if !d.plain() {
        return (invalidate("invalid_row"), V::Null);
    }
    for reason in [&verdict["reject"], &d["reason"]] {
        if reason != &V::Null {
            return (audit(d, reason), V::Null);
        }
    }
    let global = d["scope"].is("global");
    let intent = if global { "global" } else { "project" };
    let project = if global { &V::Null } else { &c["cwd"] };
    let rule = ask(RULE_KEY, list![project, &verdict["instruction"]]).await;
    if rule.none() {
        return (invalidate("invalid_row"), V::Null);
    }
    let code = policy::admit_entry(rule["seen"].yes() as u32, *slots);
    if code != 0 {
        let reason = if code == 1 {
            "duplicate"
        } else {
            "entry_capacity"
        };
        return (audit(d, &reason.into()), V::Null);
    }
    *slots -= 1;
    let created = now().await;
    let updated = now().await;
    let evidence = ask(
        HASH,
        record! {"evidence"=>&verdict["evidence"],"intent"=>intent,"reason"=>&verdict["reason"]},
    )
    .await;
    let id = &rule["id"];
    let entry = crate::correction::issue(
        &rule,
        &verdict,
        &record! {"sessionId"=>&c["sessionId"],"global"=>global,"parent"=>&parent["version"],
        "created"=>created,"updated"=>updated,"evidence"=>evidence,"source"=>&c["id"]},
    );
    ask(APPEND, entry).await;
    (audit(d, &V::Null), id.clone())
}
pub(super) async fn apply(req: &Request<'_>) -> Option<V> {
    let c = ask(CANDIDATE, V::Null).await;
    let shape = ask(SHAPE, V::Null).await;
    let take = policy::work_extract(
        (!c.missing()) as u32,
        shape["schema"].is("mse-correction-extract-v1") as u32,
        shape["length"].id().is_some() as u32,
        shape["length"].id().unwrap_or(0) as u32,
    );
    if take < 0 {
        patch(RECEIPT, record! {"settled"=>true}).await;
        if take == -1 {
            req.close("extract_candidate_gone", false).await;
            return Some(refused("extract_candidate_gone"));
        }
        patch(
            CORRECTION,
            record! {"status"=>"ignored","reason"=>"invalid_result","ticket"=>V::Null},
        )
        .await;
        req.close("extract_invalid", false).await;
        if take == -2 {
            let mut result = refused("extract_invalid");
            result.set("reason", "invalid_result");
            return Some(result);
        }
        patch(
            CORRECTION,
            record! {"decisions"=>list![invalidate("invalid_rows")]},
        )
        .await;
        return Some(ignored("invalid_result"));
    }
    let parent = match authorize(&c).await {
        Ok(p) => p,
        Err(reason) => {
            let state = if reason == "revision_authorization_unverified" {
                "pending"
            } else {
                "ignored"
            };
            patch(
                CORRECTION,
                record! {"status"=>state,"reason"=>reason,"ticket"=>V::Null},
            )
            .await;
            patch(RECEIPT, record! {"settled"=>true}).await;
            req.close(V::Null, false).await;
            return Some(ignored(reason));
        }
    };
    let mut first = V::Null;
    let mut saved = vec![];
    let mut decisions = vec![];
    let mut slots = 2;
    for i in 0..take as usize {
        let (decision, id) = admit(i, &c, &parent, &mut slots).await;
        if first.none() {
            first = decision["reason"].clone()
        }
        if !id.none() {
            saved.push(id)
        }
        decisions.push(decision)
    }
    if !decisions.is_empty() {
        patch(CORRECTION, record! {"decisions"=>decisions}).await;
    }
    let commit = policy::revision_commit(
        (!parent.none()) as u32,
        parent["action"].is("replace") as u32,
        saved.len() as u32,
    );
    if commit & 1 != 0 {
        let old = record! {"instruction"=>&parent["instruction"],"version"=>&parent["version"],"reason"=>"user_correction","at"=>now().await};
        patch(
            REVISION,
            record! {"status"=>"retired","superseded"=>old,"updatedAt"=>now().await},
        )
        .await
    }
    patch(RECEIPT, record! {"settled"=>true}).await;
    if commit & 2 != 0 {
        let saved = V::Array(saved);
        patch(
            CORRECTION,
            record! {"status"=>"saved","reason"=>V::Null,"ticket"=>V::Null,"entryIds"=>&saved},
        )
        .await;
        req.close(V::Null, false).await;
        return Some(record! {"ok"=>true,"saved"=>saved,"kind"=>"extract"});
    }
    let why = if !first.none() {
        first.clone()
    } else if c["reason"].units() > 0 {
        c["reason"].clone()
    } else {
        "no_correction".into()
    };
    patch(
        CORRECTION,
        record! {"status"=>"ignored","reason"=>&why,"ticket"=>V::Null},
    )
    .await;
    req.close(
        if first.is("invalid_result") {
            "extract_invalid".into()
        } else if first.is("entry_capacity") {
            first
        } else {
            V::Null
        },
        false,
    )
    .await;
    Some(ignored(why))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalid_row_has_no_implicit_authority() {
        let d = invalidate("invalid_row");
        assert!(!d["scope"].is("global"));
        assert!(d["reason"].is("invalid_result") && d["result"].is("ignored"))
    }
}
