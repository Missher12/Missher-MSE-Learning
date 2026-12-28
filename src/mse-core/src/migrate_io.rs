//! Drive migrations over small bounded pages. The host owns the draft,
//! original bytes, digest and ordinal indexes; Rust chooses every entry
//! admitted, which projections survive, and whether to advance the format.
use crate::{
    jobs::ask,
    migration as policy,
    wire::{V, list, record},
};
const PAGE: usize = 64;
async fn upgrade(x: &V) -> V {
    if x["format"].integer() != Some(3) {
        return V::Null;
    }
    let count = ask(1, V::Null).await.id().unwrap_or(0);
    for i in (0..count).step_by(PAGE) {
        let page = ask(2, list![i, PAGE]).await;
        let mut rows: Vec<V> = vec![];
        for item in page.items() {
            let row = policy::partial(item);
            if row.none() {
                continue;
            }
            if rows
                .iter()
                .any(|prev| prev["entryId"] == row["entryId"] && prev["version"] == row["version"])
            {
                continue;
            }
            rows.push(row)
        }
        if !rows.is_empty() {
            ask(3, V::from(rows)).await;
        }
    }
    V::from(policy::migration_target())
}
async fn import(x: &V) -> V {
    let guard = policy::import_guard(x["plain"].yes(), x["count"].id().is_some(), false);
    if !guard.none() {
        return guard;
    }
    let d = ask(4, V::Null).await;
    let result = policy::import_guard(true, true, d["known"].yes());
    if !result.none() {
        return result;
    }
    let params = ask(5, V::Null).await;
    let mut added = 0;
    for i in (0..x["count"].id().unwrap_or(0)).step_by(PAGE) {
        let page = ask(6, list![i, PAGE]).await;
        let rows = policy::imports(&list![
            3,
            page,
            &params["scope"],
            &params["env"],
            &x["now"],
            &d["digest"],
            &x["batch"]
        ]);
        if rows.items().is_empty() {
            continue;
        }
        added += rows.items().len();
        ask(7, rows).await;
    }
    record! {"ok"=>true,"added"=>added,"sourceDigest"=>&d["digest"]}
}
pub async fn execute(x: V) -> Option<V> {
    Some(match x["op"].id()? {
        0 => upgrade(&x).await,
        1 => import(&x).await,
        _ => return None,
    })
}
