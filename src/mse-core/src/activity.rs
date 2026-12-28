//! Days and weeks are local calendar labels supplied by the host's IANA
//! time-zone database. No UTC milliseconds are used for local day differences.
use std::collections::BTreeMap;
pub fn summarize(data: &[u32]) -> Option<Vec<u32>> {
    let (&this_week, rows) = data.split_first()?;
    if rows.len() % 4 != 0 {
        return None;
    }
    let mut seen = vec![false; rows.len() / 4];
    let mut totals = vec![0; 10 + 365 * 3];
    let mut weeks = vec![this_week, 0, 0, 0];
    let mut index = BTreeMap::from([(this_week, 0usize)]);
    for row in rows.chunks_exact(4) {
        let first = seen.get_mut(row[0] as usize)?;
        if *first {
            continue;
        }
        *first = true;
        totals[0] += 1;
        let import = row[1] & 1;
        totals[1] += import;
        if row[1] & 2 != 0 {
            totals[2] += 1;
            continue;
        }
        if row[1] & 4 != 0 {
            totals[3] += 1 - import;
            continue;
        }
        let kind = (row[1] >> 3) as usize;
        if import != 0 || kind >= 3 {
            continue;
        }
        totals[4 + kind] += 1;
        if row[2] <= 365 {
            totals[7 + row[2] as usize * 3 + kind] += 1
        }
        let slot = *index.entry(row[3]).or_insert_with(|| {
            let n = weeks.len();
            weeks.extend_from_slice(&[row[3], 0, 0, 0]);
            n
        });
        weeks[slot + 1 + kind] += 1;
    }
    totals.extend(weeks);
    Some(totals)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn first_id_wins() {
        let x = summarize(&[
            12, 0, 1, 10, 12, 0, 0, 10, 12, 1, 3, 0, 0, 2, 4, 0, 0, 3, 8, 0, 7, 4, 16, 365, 12,
        ])
        .unwrap();
        assert_eq!(&x[..10], &[5, 2, 1, 1, 0, 1, 1, 0, 1, 0]);
        assert_eq!(&x[1105..], &[12, 0, 0, 1, 7, 0, 1, 0]);
        assert_eq!(x[1104], 1);
        assert!(summarize(&[1, 2, 0, 1, 2]).is_none());
    }
}
