//! A tidy view is optional evidence, never a second authority. Reconstruct
//! old offers only for settled, non-cancelled turns. A cached label alone
//! cannot suppress a method: demand identical conditions, the actual line,
//! two different IDs, admission of every offer, and reproducible sizes.
use crate::jobs::ask;
use crate::wire::{self, V, list, record};

fn checkpoint(x: &V) -> bool {
    let Some(size) = x[1].id() else { return false };
    x[2].id().is_some_and(|n| n == size)
        && x[3].id().is_some_and(|n| n <= size)
        && x[4].yes()
        && x[5].yes()
        && x[6].yes()
        && x[7].yes()
        && x[8].yes()
}
fn pair(x: &V) -> V {
    let Some(modes) = x[1].array() else {
        return V::Null;
    };
    if Some(modes.len()) != x[2].id() {
        return V::Null;
    }
    let mut indices = modes
        .iter()
        .enumerate()
        .filter_map(|(i, method)| method.yes().then_some(i));
    match (indices.next(), indices.next(), indices.next()) {
        (Some(a), Some(b), None) => list![a, b],
        _ => V::Null,
    }
}
fn verify(x: &V) -> bool {
    match x[1].id() {
        Some(0) => x[2].yes() && x[3].yes() && x[4].yes(),
        Some(1) => {
            x[2].yes()
                && x[3].yes()
                && x[4].array().is_some_and(|rows| {
                    rows.len() == 2
                        && rows
                            .iter()
                            .all(|e| e[0].is("rule") && e[1].is("user_rule") && e[2].yes())
                })
        }
        Some(2) | Some(3) => x[2].yes() && x[3].yes(),
        _ => false,
    }
}
fn label(x: &V) -> V {
    if x[1].yes() {
        return 0.into();
    }
    V::from(
        x[2].items()
            .iter()
            .position(V::yes)
            .map_or(-1, |i| i as i32 + 1),
    )
}

/// The caller supplies file identity, measured byte/token equality and
/// ECMAScript validation results. Never read a projected body on a miss.
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let result = match x[0].id()? {
        0 => checkpoint(&x).into(),
        1 => {
            // 0 continue, 1 start another day, 2 complete
            if !x[1].yes() {
                0.into()
            } else if !x[2].yes() {
                1.into()
            } else {
                2.into()
            }
        }
        2 => (!x[1].is("retired") && x[2].yes()).into(),
        3 => (x[1].yes() || x[2].yes()).into(),
        4 => (x[1].id()? >= 8 || x[2].id()? >= 32).into(),
        5 => (x[1].yes() && !x[2].yes()).into(),
        6 => label(&x),
        7 => (x[1].id() == Some(2) && x[2].yes() && (x[3].yes() || x[4].yes())).into(),
        8 => pair(&x),
        9 => verify(&x).into(),
        _ => return None,
    };
    wire::encode(&result)
}

fn admitted(x: &V) -> bool {
    x["summary"].yes()
        && x["sameTurn"].yes()
        && x["settled"].yes()
        && x["outcome"].yes()
        && x["sameOutcome"].yes()
        && x["proof"].yes()
        && x["sameProof"].yes()
        && !x["cancelled"].yes()
        && x["offers"].id().is_some_and(|n| n > 0)
}
async fn reproduce(x: &V) -> Option<V> {
    if !admitted(x) || !ask(1, V::Null).await.yes() {
        return None;
    }
    let n = x["offers"].id()?;
    for i in 0..n {
        // A warning includes mutable counts. Even an equal byte count
        // cannot prove it was the original historical text.
        if !ask(2, i.into()).await.is("method") {
            return None;
        }
        let key = ask(3, i.into()).await;
        if !key[0].yes() || !key[1].yes() || !ask(4, i.into()).await.yes() {
            return None;
        }
        if !ask(5, i.into()).await.yes() {
            return None;
        }
    }
    let measured = ask(6, V::Null).await;
    if !measured[0].yes() || !measured[1].yes() {
        return None;
    }
    let result = ask(7, V::Null).await;
    Some(
        record! {"offers"=>n,"retained"=>&result[0],"savedBytes"=>measured[2].num()?-result[1].num()?},
    )
}
pub async fn compare(x: V) -> Option<V> {
    Some(reproduce(&x).await.unwrap_or(V::Null))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn two_interchangeable_rules_keep_the_first_and_every_guard() {
        assert_eq!(
            pair(&list![8, list![false, true, false, true], 4]),
            list![1, 3]
        );
        for rows in [
            list![],
            list![true, true, true],
            list![true, false, false],
            list![true, true],
        ] {
            assert_eq!(pair(&list![8, rows, 3]), V::Null)
        }
        let a = list!["rule", "user_rule", true];
        let b = list!["lesson", "user_rule", true];
        assert!(verify(&list![9, 1, true, true, list![&a, &a]]));
        assert!(!verify(&list![9, 1, true, true, list![&a, b]]));
        assert!(!verify(&list![9, 1, true, false, list![&a, &a]]));
        assert!(!verify(&list![9, 0, true, true, false]));
    }
    #[test]
    fn every_required_receipt_signal_vetoes_the_comparison() {
        let good = record! {"summary"=>true,"sameTurn"=>true,"settled"=>true,"outcome"=>true,
        "sameOutcome"=>true,"proof"=>true,"sameProof"=>true,"cancelled"=>false,"offers"=>2};
        assert!(admitted(&good));
        for key in [
            "summary",
            "sameTurn",
            "settled",
            "outcome",
            "sameOutcome",
            "proof",
            "sameProof",
            "cancelled",
            "offers",
        ] {
            let mut old = good.clone();
            old.set(key, key == "cancelled");
            assert!(!admitted(&old));
        }
    }
    #[test]
    fn progress_is_relative_to_one_root_set_and_one_window() {
        for (size, n, k, ok) in [
            (256, 256, 255, true),
            (256, 256, 256, true),
            (256, 255, 0, false),
            (256, 256, 257, false),
            (256, 256, -1, false),
        ] {
            assert_eq!(
                checkpoint(&list![0, size, n, k, true, true, true, true, true]),
                ok
            )
        }
        assert!(!checkpoint(&list![
            0, 2, 2, 1.5, true, true, true, true, true
        ]));
        assert!(!checkpoint(&list![
            0, 2, 2, 1, true, false, true, true, true
        ]));
    }
}
