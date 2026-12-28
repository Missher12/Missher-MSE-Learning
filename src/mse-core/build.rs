//! Build the read-only UTF-16 search tables once. Original order, default
//! alias, word flags and format rules come solely from the public lexicon.
#[path = "src/lexicon.rs"]
mod lexicon;
use std::collections::BTreeMap;
use std::fmt::Write;
use std::{env, fs, path::PathBuf};

fn append(pool: &mut Vec<u32>, text: &str) -> usize {
    let index = pool.len();
    pool.push(0);
    pool.extend(text.encode_utf16().map(u32::from));
    pool[index] = (pool.len() - index - 1) as u32;
    index
}
fn main() {
    println!("cargo:rerun-if-changed=src/lexicon.rs");
    println!("cargo:rerun-if-changed=build.rs");
    let mut pool = Vec::new();
    let mut terms: BTreeMap<Vec<u32>, (usize, u32)> = BTreeMap::new();
    for (flag, set) in [(1, lexicon::STOP), (2, lexicon::WEAK)] {
        pool.push(set.len() as u32);
        for s in set {
            let slot = append(&mut pool, s);
            terms
                .entry(pool[slot + 1..].to_vec())
                .or_insert((slot, 0))
                .1 |= flag;
        }
    }
    pool.push(lexicon::GROUPS.len() as u32);
    let mut chinese = vec![];
    let mut formats = vec![];
    let mut first: [Vec<usize>; 256] = std::array::from_fn(|_| vec![]);
    for (id, &(label, flags, forms)) in lexicon::GROUPS.iter().enumerate() {
        append(&mut pool, label);
        pool.extend([flags, forms.len() as u32]);
        for text in forms {
            let slot = append(&mut pool, text);
            let key = &pool[slot + 1..];
            assert!(!key.is_empty());
            let term = terms.entry(key.to_vec()).or_insert((slot, 0));
            if term.1 >> 2 == 0 {
                term.1 |= ((id + 1) as u32) << 2
            }
            let cjk = key.iter().any(|&x| (0x3400..=0x9fff).contains(&x));
            if flags & 1 != 0 {
                formats.push((slot, id, !cjk))
            }
            if cjk && key.len() > 1 {
                first[(key[0] & 255) as usize].push(chinese.len());
                chinese.push((slot, id));
            }
        }
    }
    let public = pool.len();
    let negative = lexicon::NEGATIVE
        .iter()
        .map(|s| append(&mut pool, s))
        .collect::<Vec<_>>();
    let mut out = String::new();
    writeln!(out, "const PUBLIC:usize={public};").unwrap();
    writeln!(out, "static POOL:&[u32]=&{pool:?};").unwrap();
    let index = terms.into_values().collect::<Vec<_>>();
    writeln!(out, "static TERMS:&[(usize,u32)]=&{index:?};").unwrap();
    writeln!(
        out,
        "static CHINESE:&[(usize,usize);{}]=&{chinese:?};",
        chinese.len()
    )
    .unwrap();
    writeln!(out, "static FORMATS:&[(usize,usize,bool)]=&{formats:?};").unwrap();
    writeln!(out, "static NEGATION:&[usize]=&{negative:?};").unwrap();
    writeln!(out, "static INITIAL:[&[usize];256]=[").unwrap();
    for items in first {
        writeln!(out, "&{items:?},").unwrap()
    }
    writeln!(out, "];").unwrap();
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("term_table.rs"),
        out,
    )
    .unwrap();
}
