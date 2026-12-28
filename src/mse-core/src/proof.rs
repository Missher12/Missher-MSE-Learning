//! The encodings are part of the persisted Python verifier contract. Unknown
//! fields are not silently discarded from stored proofs. JS supplies SHA-256
//! over the ordered JSON tuples and the size of the exact host serialization.
use crate::wire::{self, V, list, record};
const CHECK: &str = "mse-python-check-failure-v1";
const RECEIPT: &str = "mse-python-receipt-check-failure-v1";
const BIRTH: &str = "mse-python-receipt-birth-v1";
const CHECK_KEYS: &[&str] = &[
    "schema",
    "problemId",
    "entryId",
    "entryVersion",
    "checkEventId",
    "turnKey",
    "originSessionId",
    "commandHash",
    "summaryHash",
    "reason",
    "seal",
];
const BIRTH_KEYS: &[&str] = &[
    "schema",
    "entryId",
    "version",
    "problemId",
    "parentVersion",
    "evidenceIds",
    "requestTicket",
    "requestHash",
    "sourceSessionId",
    "guardCapsuleId",
    "guardTurnKey",
    "guardSessionId",
    "commandHash",
    "seal",
];
fn kind(id: usize) -> Option<(&'static str, &'static [&'static str])> {
    match id {
        0 => Some((CHECK, CHECK_KEYS)),
        1 => Some((RECEIPT, CHECK_KEYS)),
        2 => Some((BIRTH, BIRTH_KEYS)),
        _ => None,
    }
}
fn common(p: &V) -> bool {
    p["problemId"].hex() && p["entryId"].entry()
}
fn check(p: &V, kind: usize, reason: &V) -> bool {
    common(p)
        && p["entryVersion"].integer().is_some_and(|n| n >= 1)
        && p["checkEventId"].hex()
        && p["turnKey"].hex()
        && p["originSessionId"].bounded(512)
        && if kind == 0 {
            reason.any(&[
                "output_mismatch",
                "bom_not_stripped",
                "parse_error",
                "source_write_attempted",
            ])
        } else {
            reason.any(&[
                "wrong_loaded_version",
                "missing_loaded_version",
                "candidate_file_missing",
                "probe_exit_nonzero",
            ])
        }
}
fn birth(p: &V) -> bool {
    let ids = p["evidenceIds"].items();
    common(p)
        && p["version"]
            .integer()
            .is_some_and(|n| n >= 2 && p["parentVersion"].integer() == Some(n - 1))
        && (1..=3).contains(&ids.len())
        && ids
            .iter()
            .enumerate()
            .all(|(i, id)| id.hex() && !ids[..i].contains(id))
        && p["requestTicket"].bounded(64)
        && p["requestHash"].hex()
        && p["sourceSessionId"].bounded(512)
        && p["guardCapsuleId"].hex()
        && p["guardTurnKey"].hex()
        && p["guardSessionId"].bounded(512)
}
fn proof(id: usize, p: &V) -> Option<V> {
    let (schema, keys) = kind(id)?;
    if !(1..=4096).contains(&p["command"].units()) {
        return None;
    }
    let mut fields = record! {"schema"=>schema};
    let summary = &p["summary"];
    if id == 2 {
        if !birth(p) {
            return None;
        }
    } else if !check(p, id, &summary["reason"])
        || !summary.plain()
        || !summary["kind"].is(if id == 0 {
            "python_json_loader"
        } else {
            "python_receipt_contract"
        })
    {
        return None;
    }
    for &key in &keys[1..keys.len() - 1] {
        fields.set(
            key,
            match key {
                "reason" => &summary["reason"],
                "commandHash" | "summaryHash" => &V::Missing,
                _ => &p[key],
            },
        );
    }
    Some(fields)
}
fn binding(id: usize, p: &V, expected: &V, bytes: &V, building: bool) -> Option<V> {
    let (schema, keys) = kind(id)?;
    if !(if building {
        p.exact(&keys[..keys.len() - 1])
    } else {
        p.exact(keys) && p["seal"].hex()
    }) || !p["schema"].is(schema)
        || !p["commandHash"].hex()
    {
        return None;
    }
    if id == 2 {
        if !birth(p) || (!building && !bytes.id().is_some_and(|n| n <= 2048)) {
            return None;
        }
    } else if !check(p, id, &p["reason"]) || !p["summaryHash"].hex() {
        return None;
    }
    if !building {
        for &k in keys.iter().skip(1) {
            if matches!(k, "commandHash" | "summaryHash" | "seal") {
                continue;
            }
            if !expected[k].missing() && expected[k] != p[k] {
                return None;
            }
        }
    }
    Some(V::Array(
        keys[..keys.len() - 1]
            .iter()
            .map(|&k| p[k].clone())
            .collect(),
    ))
}
// 0 validates the constructor arguments. 1 and 2 issue the exact sealing
// tuple for new or stored proofs, respectively. 3 binds the host digests.
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let v = wire::decode(words)?;
    let id = v[1].id()?;
    let p = &v[2];
    let value = match v[0].id()? {
        0 => proof(id, p).unwrap_or(V::Null),
        1 | 2 => binding(id, p, &v[3], &v[4], v[0].id() == Some(1)).unwrap_or(V::Null),
        3 => V::Bool(
            p["seal"] == v[3]
                && (v[4].missing() || p["commandHash"] == v[4])
                && (id == 2 || v[5].missing() || p["summaryHash"] == v[5]),
        ),
        4 => list!["python-command", &v[2]],
        _ => return None,
    };
    wire::encode(&value)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provenance_is_closed_and_checks_version_lineage() {
        let h = V::from("1".repeat(64));
        let mut p = record! {"schema"=>BIRTH,"entryId"=>format!("mem_{}","a".repeat(24)),
        "version"=>2,"problemId"=>&h,"parentVersion"=>1,"evidenceIds"=>list![&h],
        "requestTicket"=>"ok","requestHash"=>&h,"sourceSessionId"=>"session",
        "guardCapsuleId"=>&h,"guardTurnKey"=>&h,"guardSessionId"=>"guard",
        "commandHash"=>&h,"seal"=>&h};
        assert!(binding(2, &p, &V::Null, &2048.into(), false).is_some());
        assert!(binding(2, &p, &V::Null, &2049.into(), false).is_none());
        assert!(binding(2, &p, &record! {"version"=>3}, &16.into(), false).is_none());
        p.set("evidenceIds", list![&h, &h]);
        assert!(!birth(&p));
        p.set("evidenceIds", list![&h]);
        p.set("parentVersion", 0);
        assert!(!birth(&p));
        p.set("parentVersion", 1);
        p.set("x", V::Missing);
        assert!(binding(2, &p, &V::Null, &16.into(), false).is_none());
    }
}
