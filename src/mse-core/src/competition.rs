//! Additive offers are tried first. Replacement is restricted to the lowest
//! ranked unprotected automatic method. The original strings remain with
//! the host even across a failed rendering or token estimate.
use crate::jobs::ask;
use crate::wire::{V, list, record};
fn reject(reason: &str) -> V {
    record! {"ok"=>false,"reason"=>reason}
}
fn profile(a: &V) -> (bool, f64) {
    let b = &a["budget"];
    let valid = b["unit"].is("dsh-memory-estimated-tokens-v1")
        && b["limit"]
            .integer()
            .is_some_and(|n| (128..=16384).contains(&n));
    if valid {
        return (true, b["limit"].num().unwrap());
    }
    let bytes = if b["unit"].is("bytes") {
        a["requested"].num().unwrap_or(f64::NAN)
    } else {
        a["maxBytes"]
            .num()
            .filter(|n| n.is_finite())
            .unwrap_or(768.)
            .max(0.)
    };
    (false, if bytes > 768. { 768. } else { bytes })
}
async fn measured(index: usize, replace: bool, tokens: bool, bytes: f64) -> f64 {
    if tokens {
        ask(10, list![index, replace])
            .await
            .num()
            .unwrap_or(f64::INFINITY)
    } else {
        bytes
    }
}
fn accepted(index: usize, replace: bool, bytes: f64, tokens: bool, size: f64) -> V {
    record! {"ok"=>true,"reason"=>if replace{"replace_automatic_method"}else{"additive_candidate"},
    "index"=>index,"replace"=>replace,"bytes"=>bytes,"tokens"=>if tokens{V::Num(size)}else{V::Missing}}
}
fn same(x: &V, y: &V) -> bool {
    ["id", "version", "mode"].iter().all(|&k| x[k] == y[k])
}
pub async fn plan(a: &V) -> V {
    let compete = a["compete"].yes();
    let offered = a["offered"].items();
    let methods = offered.iter().filter(|o| o["mode"].is("method")).count();
    let guards = offered.iter().filter(|o| o["mode"].is("guard")).count();
    let n = offered.len();
    if offered
        .iter()
        .any(|r| r["id"] == a["id"] && (!compete || r["version"] == a["version"]))
    {
        return reject("already_offered");
    }
    if !compete && (methods >= 2 || guards > 1 || n >= 3) {
        return reject("offer_cap");
    }
    if !a["type"].is("lesson") || a["status"].is("retired") || methods > 2 || n > 3 {
        return reject("method_unavailable");
    }
    if !a["exclusions"].missing() && !a["exclusions"].is("") {
        let pair = ask(8, V::Null).await;
        if pair[0]
            .items()
            .iter()
            .any(|term| pair[1].items().contains(term))
        {
            return reject("candidate_excluded");
        }
    }
    let (tokens, limit) = profile(a);
    let prior = a["bytes"].num().unwrap_or(0.);
    let room = if tokens {
        5120.
    } else if compete {
        limit
    } else {
        limit - prior
    };
    if !compete && !tokens && room <= 0. {
        return reject("byte_cap");
    }
    let pack = ask(9, room.into()).await;
    if pack[0].integer() != Some(1) || !pack[1].is("method") {
        return reject("candidate_not_method_or_over_budget");
    }
    let extra = pack[2].num().unwrap_or(f64::NAN);
    if methods < 2 && n < 3 {
        let insertion = offered
            .iter()
            .position(|r| r["mode"].is("guard"))
            .unwrap_or(n);
        let bytes = if compete {
            prior
        } else {
            a["bytes"].num().unwrap_or(f64::NAN)
        } + extra;
        let size = measured(insertion, false, tokens, bytes).await;
        if (compete && size <= limit) || (!compete && !(size > limit)) {
            return accepted(insertion, false, bytes, tokens, size);
        }
        if !compete {
            return reject(if tokens { "token_cap" } else { "offer_cap" });
        }
    }
    let facts = ask(11, V::Null).await;
    let mut removable = offered
        .iter()
        .enumerate()
        .filter(|&(i, r)| {
            r["mode"].is("method")
                && facts[i][0].is("lesson")
                && !facts[i][1].is("retired")
                && !a["protected"].items().iter().any(|p| same(r, p))
        })
        .collect::<Vec<_>>();
    removable.sort_by_key(|&(i, _)| std::cmp::Reverse(facts[i][2].integer().unwrap_or(-1)));
    for (i, _) in removable {
        let bytes = a["bytes"].num().unwrap_or(f64::NAN) - facts[i][3].num().unwrap_or(0.) + extra;
        let size = measured(i, true, tokens, bytes).await;
        if size > limit || guards > 1 {
            continue;
        }
        return accepted(i, true, bytes, tokens, size);
    }
    reject("no_safe_slot")
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn byte_and_token_profiles_are_distinct() {
        assert_eq!(profile(&record! {"maxBytes"=>4096}), (false, 768.));
        let b = record! {"unit"=>"dsh-memory-estimated-tokens-v1","limit"=>16384};
        assert_eq!(profile(&record! {"budget"=>b}), (true, 16384.));
    }
}
