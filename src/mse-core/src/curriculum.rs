//! Materialise a closed proposal program, with no judge or session access.
//! The host attests JSON digests. Coordinates, ancestry, reserved positions,
//! manual replay and the generated training curriculum use one vocabulary.
use crate::{
    example::{self, AREAS, BASE, Board, COLS, Edit, KEYS},
    laboratory as lab, programs,
    wire::{self, V, list, record},
};
use std::collections::BTreeSet;

fn coordinate(step: &V) -> Option<u32> {
    if step.array()?.len() != 4 {
        return None;
    }
    let i = step[1].id()?;
    let f = (0..9).find(|&n| step[0].is(AREAS[n]) && step[2].is(COLS[n]))?;
    (i < 4).then_some((f * 4 + i) as u32)
}
fn assignments(steps: &V, schema: &V) -> Option<V> {
    let mut rows = vec![];
    for e in example::read_edits(steps)? {
        let dest = match e.area() {
            "o" => 0,
            "f" => 1,
            _ => 2,
        };
        let value = match e.col() {
            "target" => schema[2 * e.1 as usize]["target"].clone(),
            "action" => schema[e.1 as usize]["action"].clone(),
            "id" => format!("{}0-{}", e.area(), e.1).into(),
            _ => e.value(),
        };
        rows.push(list![dest, e.0 % 4, e.col(), value])
    }
    Some(rows.into())
}
fn primitives(x: &V, schema: &V) -> Option<V> {
    // Out-of-dialect fields admit all legal replacements. Do not coerce
    // a missing observation into a real edit, even if its position matches.
    let mut data = [u32::MAX; 33];
    for (k, slot) in data.iter_mut().enumerate() {
        let f = k / 4;
        let r = match AREAS[f] {
            "o" => x["observations"].array()?.get(k % 4)?,
            "f" => x["feedback"].array()?.get(k % 4)?,
            _ => x,
        };
        let v = match COLS[f] {
            "target" => lab::target(r, schema).map(V::from).unwrap_or(V::Missing),
            "action" => lab::action(r, schema, lab::target(r, schema)?)
                .map(V::from)
                .unwrap_or(V::Missing),
            "id" => {
                let last = r["id"].text()?.last().copied().unwrap_or(32);
                match last {
                    48..=57 => V::from((last - 48) as u32),
                    n if V::Text(vec![n]).trim().is("") => V::from(0),
                    _ => V::Missing,
                }
            }
            col => r[col].maybe(),
        };
        if let Some(e) = Edit::checked(f, k % 4, &v) {
            *slot = e.1
        }
    }
    Some(V::Array(
        programs::primitives(&data)?
            .chunks_exact(2)
            .map(|p| Edit(p[0], p[1]).write())
            .collect(),
    ))
}

pub struct Compiled {
    pub chain: Vec<usize>,
    pub steps: Vec<Edit>,
    pub base: Board,
    pub treatment: Board,
    pub contrast: Board,
    pub alone: Board,
}
impl Compiled {
    fn output(&self, schema: &V) -> V {
        record! {"chain"=>V::Array(self.chain.iter().copied().map(V::from).collect()),
        "base"=>self.base.render(schema),"treatment"=>self.treatment.render(schema),
        "contrast"=>self.contrast.render(schema),"withoutParent"=>self.alone.render(schema)}
    }
}
pub fn compile(program: &V, library: &[V], valid: impl Fn(usize) -> bool) -> Option<Compiled> {
    let mut encoded = vec![];
    let records = std::iter::once(program)
        .chain(library.iter())
        .collect::<Vec<_>>();
    for (i, p) in records.iter().enumerate() {
        let parent = if p["parent"] == V::Null {
            u32::MAX
        } else {
            library
                .iter()
                .rposition(|r| r["id"] == p["parent"])
                .map_or(u32::MAX - 1, |i| (i + 1) as u32)
        };
        let edits = p["edits"].array()?;
        let cut = p["remove"].id().filter(|&n| n < edits.len());
        encoded.extend([
            parent,
            cut.map_or(u32::MAX, |i| i as u32),
            valid(i) as u32,
            edits.len() as u32,
        ]);
        for s in edits {
            encoded.push(coordinate(s)?)
        }
    }
    let plan = programs::compile(&encoded)?;
    let chain = plan[2..2 + plan[0] as usize]
        .iter()
        .map(|&n| n as usize)
        .collect::<Vec<_>>();
    let mut steps = vec![];
    for &i in &chain {
        steps.extend(example::read_edits(&records[i]["edits"])?)
    }
    let (inherited, local) = steps.split_at(plan[1] as usize);
    let base = BASE.apply(inherited);
    let treatment = base.apply(local);
    let contrast = base.apply(&example::remove(local, program["remove"].id()?));
    let alone = BASE.apply(local);
    Some(Compiled {
        chain,
        steps,
        base,
        treatment,
        contrast,
        alone,
    })
}
pub fn positions(protected: &V) -> Option<V> {
    let mut reserved = BTreeSet::new();
    for p in protected.array()? {
        let n = p.id()?;
        if n >= 48 || !reserved.insert(n) {
            return None;
        }
    }
    if reserved.len() != 34 {
        return None;
    }
    Some(V::Array(
        (0..48usize)
            .filter(|i| !reserved.contains(i))
            .map(V::from)
            .collect(),
    ))
}
fn suite(library: &V, signatures: &V, baseline: &V, protected: &V, schema: &V) -> Option<V> {
    let programs = library.array()?;
    let choices = positions(protected)?;
    if programs.len() > 6 || baseline.array()?.len() != 48 {
        return None;
    }
    let mut rows = baseline.items().to_vec();
    let mut keys = rows
        .iter()
        .map(|r| lab::rotate(r, 0, 0, schema))
        .collect::<Option<Vec<_>>>()?;
    let mut occupied = BTreeSet::new();
    for (i, p) in programs.iter().enumerate() {
        let program = compile(p, &programs[..i], |n| {
            signatures[if n == 0 { i } else { n - 1 }].yes()
        })?;
        if p["slot"] == p["control"] {
            return None;
        }
        for (pos, board) in [
            (&p["slot"], program.treatment),
            (&p["control"], program.contrast),
        ] {
            let key = board.normalized().render(schema);
            let reused = *pos == V::Null;
            let act = programs::program_slot(
                reused as u32,
                (reused && keys.contains(&key)) as u32,
                choices.items().contains(pos) as u32,
                pos.id().is_some_and(|n| occupied.contains(&n)) as u32,
            );
            match act {
                1 => continue,
                2 => {
                    let j = pos.id()?;
                    occupied.insert(j);
                    rows[j] = board.render(schema);
                    keys[j] = key;
                }
                _ => return None,
            }
        }
    }
    if keys.iter().enumerate().any(|(i, x)| keys[..i].contains(x)) {
        return None;
    }
    Some(rows.into())
}
fn features(input: &V, pairs: bool) -> Option<V> {
    let mut out = vec![];
    for (i, key) in KEYS.iter().enumerate() {
        let mut part = format!("{key}=").encode_utf16().collect::<Vec<_>>();
        part.extend(input[i].text()?);
        out.push(V::Text(part))
    }
    if pairs {
        for i in 0..KEYS.len() {
            for j in i + 1..KEYS.len() {
                let mut text = out[i].text()?.to_vec();
                text.push(124);
                text.extend(out[j].text()?);
                out.push(V::Text(text))
            }
        }
    }
    Some(out.into())
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let r = wire::decode(words)?;
    let x = &r[1];
    let value = match r[0].id()? {
        0 => V::from(coordinate(x)?),
        1 => V::from(Edit::read(x)?.0),
        2 => assignments(x, &r[2])?,
        3 => primitives(x, &r[2])?,
        4 => compile(x, r[2].array()?, |n| r[3][n].yes())?.output(&r[4]),
        5 => suite(x, &r[2], &r[3], &r[4], &r[5])?,
        6 => positions(x)?,
        7 => features(x, r[2].yes())?,
        _ => return None,
    };
    wire::encode(&value)
}

// The sole projection into discovery. Never include the proof, grader's
// results, or any prior raw answers, even if a journal contains extra fields.
pub fn prepare(x: &V) -> Option<V> {
    let schema = &x["schema"];
    let programs = x["library"].array()?;
    if programs.len() > 6 || x["base"].array()?.len() != 48 {
        return None;
    }
    let initial = x["base"]
        .array()?
        .iter()
        .map(|m| lab::rotate(m, 0, 0, schema))
        .collect::<Option<Vec<_>>>()?;
    let mut prior = vec![];
    // The signed source and all its ancestors were verified while building
    // base. Use new detached projections for each method.
    for (i, p) in programs.iter().enumerate() {
        let verified = |n: usize| x["signatures"][if n == 0 { i } else { n - 1 }].yes();
        let code = compile(p, programs, verified)?;
        prior.push(record!{"id"=>&p["id"],"slot"=>&p["slot"],"control"=>&p["control"],
            "steps"=>example::write_edits(&code.steps),"depth"=>code.chain.len(),
            "operators"=>&p["challenge"]["operators"],"examples"=>&p["challenge"]["paired"]["examples"]});
    }
    Some(
        record! {"suite"=>initial,"seeds"=>&x["seeds"],"schema"=>schema,"library"=>prior,
        "positions"=>positions(&x["protected"])?,"denied"=>&x["denied"],
        "noReuse"=>x["noReuse"].yes(),"native"=>x["native"].yes()},
    )
}
