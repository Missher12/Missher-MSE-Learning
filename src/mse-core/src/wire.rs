//! Lossless values for bounded records. This is not a JSON parser. The host
//! owns decoding, UTF-16 (including lone surrogates), and canonical JSON for
//! digests. Undefined, non-plain values and negative zero must not collapse
//! into null. This codec is private to a synchronous call, never persisted.
use crate::{Input, MAX_WORDS, number, pair};
use std::ops::Index;

#[derive(Clone, Debug, PartialEq)]
pub enum Value {
    Missing,
    Null,
    Bool(bool),
    Num(f64),
    Text(Vec<u16>),
    Array(Vec<Value>),
    Object(Vec<(String, Value)>),
    Other,
}
pub use Value as V;

macro_rules! record {
    ($($k:expr => $v:expr),* $(,)?) => {
        $crate::wire::V::Object(vec![$((String::from($k),$crate::wire::V::from($v))),*])
    };
}
pub(crate) use record;
macro_rules! list {
    ($($x:expr),* $(,)?) => {
        $crate::wire::V::Array(vec![$($crate::wire::V::from($x)),*])
    };
}
pub(crate) use list;
impl From<&str> for V {
    fn from(s: &str) -> Self {
        Self::Text(s.encode_utf16().collect())
    }
}
impl From<String> for V {
    fn from(s: String) -> Self {
        Self::from(s.as_str())
    }
}
impl From<&V> for V {
    fn from(v: &V) -> Self {
        v.clone()
    }
}
impl From<Vec<V>> for V {
    fn from(v: Vec<V>) -> Self {
        V::Array(v)
    }
}
impl From<f64> for V {
    fn from(n: f64) -> Self {
        V::Num(n)
    }
}
impl From<u32> for V {
    fn from(n: u32) -> Self {
        V::Num(n as f64)
    }
}
impl From<usize> for V {
    fn from(n: usize) -> Self {
        V::Num(n as f64)
    }
}
impl From<i32> for V {
    fn from(n: i32) -> Self {
        V::Num(n as f64)
    }
}
impl From<bool> for V {
    fn from(x: bool) -> Self {
        V::Bool(x)
    }
}

impl Index<&str> for V {
    type Output = V;
    fn index(&self, name: &str) -> &Self {
        if let Self::Object(items) = self {
            for (key, value) in items {
                if key == name {
                    return value;
                }
            }
        }
        &V::Missing
    }
}
impl Index<usize> for V {
    type Output = V;
    fn index(&self, index: usize) -> &Self {
        self.items().get(index).unwrap_or(&V::Missing)
    }
}

impl V {
    pub fn set(&mut self, key: &str, value: impl Into<V>) {
        if let Self::Object(fields) = self {
            if let Some((_, v)) = fields.iter_mut().find(|(k, _)| k == key) {
                *v = value.into();
            } else {
                fields.push((key.to_owned(), value.into()));
            }
        }
    }
    pub fn plain(&self) -> bool {
        matches!(self, V::Object(_))
    }
    pub fn allowed(&self, keys: &[&str]) -> bool {
        matches!(self,V::Object(m) if m.iter().all(|(k,_)| keys.contains(&k.as_str())))
    }
    pub fn exact(&self, keys: &[&str]) -> bool {
        matches!(self,V::Object(m) if m.len()==keys.len()) && self.allowed(keys)
    }
    pub fn array(&self) -> Option<&[V]> {
        if let V::Array(a) = self {
            Some(a)
        } else {
            None
        }
    }
    pub fn items(&self) -> &[V] {
        self.array().unwrap_or(&[])
    }
    pub fn missing(&self) -> bool {
        matches!(self, V::Missing)
    }
    pub fn none(&self) -> bool {
        matches!(self, V::Missing | V::Null)
    }
    pub fn maybe(&self) -> V {
        if self.none() { V::Null } else { self.clone() }
    }
    pub fn yes(&self) -> bool {
        matches!(self, V::Bool(true))
    }
    pub fn is(&self, s: &str) -> bool {
        matches!(self,V::Text(x) if x.iter().copied().eq(s.encode_utf16()))
    }
    pub fn any(&self, keys: &[&str]) -> bool {
        keys.iter().any(|key| self.is(key))
    }
    pub fn num(&self) -> Option<f64> {
        if let V::Num(n) = self { Some(*n) } else { None }
    }
    pub fn finite(&self) -> bool {
        self.num().is_some_and(f64::is_finite)
    }
    pub fn integer(&self) -> Option<i64> {
        self.num()
            .filter(|n| n.abs() <= 9007199254740991. && n.trunc() == *n)
            .map(|n| n as i64)
    }
    pub fn id(&self) -> Option<usize> {
        self.integer()?.try_into().ok()
    }
    pub fn text(&self) -> Option<&[u16]> {
        if let V::Text(t) = self { Some(t) } else { None }
    }
    pub fn bounded(&self, n: usize) -> bool {
        self.text().is_some_and(|t| {
            !t.is_empty() && t.len() <= n && t.iter().all(|&u| u >= 32 && u != 127)
        })
    }
    pub fn hex(&self) -> bool {
        self.text().is_some_and(|t| t.len() == 64 && hex(t))
    }
    pub fn entry(&self) -> bool {
        self.text()
            .is_some_and(|t| t.len() == 28 && t.starts_with(&[109, 101, 109, 95]) && hex(&t[4..]))
    }
    pub fn units(&self) -> usize {
        self.text().map_or(0, <[u16]>::len)
    }
    pub fn points(&self) -> usize {
        self.text()
            .map_or(0, |t| char::decode_utf16(t.iter().copied()).count())
    }
    pub fn bytes(&self) -> usize {
        self.text().map_or(0, |t| {
            char::decode_utf16(t.iter().copied())
                .map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER).len_utf8())
                .sum()
        })
    }
    pub fn prefix(&self, points: usize, units: usize, bytes: usize) -> Self {
        let mut length = 0;
        let mut remaining = bytes;
        let t = self.text().unwrap_or(&[]);
        for item in char::decode_utf16(t.iter().copied()).take(points) {
            let ch = item.unwrap_or(char::REPLACEMENT_CHARACTER);
            if ch.len_utf8() > remaining || length + ch.len_utf16() > units {
                break;
            }
            remaining -= ch.len_utf8();
            length += ch.len_utf16();
        }
        Self::Text(t[..length].to_vec())
    }
    pub fn trim(&self) -> Self {
        let mut t = self.text().unwrap_or(&[]);
        while t
            .first()
            .is_some_and(|&x| crate::authority::space(x as u32))
        {
            t = &t[1..];
        }
        while t.last().is_some_and(|&x| crate::authority::space(x as u32)) {
            t = &t[..t.len() - 1];
        }
        Self::Text(t.to_vec())
    }
}
fn hex(t: &[u16]) -> bool {
    t.iter().all(|x| matches!(x,48..=57|97..=102))
}

// Counted blocks have already been range-checked by Input::block. Allocate
// once, reject non-UTF-16 values and keep unpaired surrogate units in text.
fn units(block: &[u32]) -> Option<Vec<u16>> {
    if block.iter().any(|&u| u > u16::MAX as u32) {
        return None;
    }
    Some(block.iter().map(|&u| u as u16).collect())
}
fn field(block: &[u32]) -> Option<String> {
    if block.iter().all(|&u| u <= 127) {
        return Some(block.iter().map(|&u| char::from(u as u8)).collect());
    }
    Some(String::from_utf16_lossy(&units(block)?))
}
fn read(input: &mut Input<'_>, depth: usize, remaining: &mut usize) -> Option<V> {
    *remaining = remaining.checked_sub(1)?;
    if depth > 40 {
        return None;
    }
    Some(match input.next()? {
        0 => V::Missing,
        1 => V::Null,
        2 => V::Bool(false),
        3 => V::Bool(true),
        4 => V::Num(f64::from_bits(number(input.next()?, input.next()?))),
        5 => V::Text(units(input.block()?)?),
        tag @ (6 | 7) => {
            let n = input.next()? as usize;
            if n > input.0.len() || n > *remaining {
                return None;
            }
            if tag == 6 {
                let mut items = Vec::with_capacity(n.min(64));
                for _ in 0..n {
                    items.push(read(input, depth + 1, remaining)?)
                }
                V::Array(items)
            } else {
                let mut fields = Vec::with_capacity(n.min(32));
                for _ in 0..n {
                    let key = field(input.block()?)?;
                    fields.push((key, read(input, depth + 1, remaining)?));
                }
                V::Object(fields)
            }
        }
        8 => V::Other,
        9 => V::Num(input.next()? as f64),
        _ => return None,
    })
}
pub fn decode(words: &[u32]) -> Option<V> {
    let mut input = Input(words);
    let mut left = 1 << 20;
    let value = read(&mut input, 0, &mut left)?;
    input.0.is_empty().then_some(value)
}
fn write(v: &V, out: &mut Vec<u32>) -> Option<()> {
    match v {
        V::Missing => out.push(0),
        V::Null => out.push(1),
        V::Bool(b) => out.push(if *b { 3 } else { 2 }),
        V::Num(n) => {
            out.push(4);
            out.extend(pair(n.to_bits()))
        }
        V::Text(s) => {
            out.extend([5, s.len() as u32]);
            out.extend(s.iter().map(|&u| u as u32))
        }
        V::Array(a) => {
            out.extend([6, a.len() as u32]);
            for x in a {
                write(x, out)?;
            }
        }
        V::Object(o) => {
            out.extend([7, o.len() as u32]);
            for (k, x) in o {
                out.push(k.encode_utf16().count() as u32);
                out.extend(k.encode_utf16().map(|u| u as u32));
                write(x, out)?;
            }
        }
        V::Other => return None,
    }
    (out.len() <= MAX_WORDS).then_some(())
}
pub fn encode(v: &V) -> Option<Vec<u32>> {
    let mut out = Vec::new();
    write(v, &mut out)?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_units_numbers_and_order() {
        let data =
            record! {"z"=>list![V::Missing,V::Null,false,9,-0.0],"a"=>V::Text(vec![0xd800, 0x61])};
        let wire = encode(&data).unwrap();
        let copy = decode(&wire).unwrap();
        assert_eq!(data, copy);
        assert!(copy["z"][4].num().unwrap().is_sign_negative());
        assert_eq!(copy["a"].bytes(), 4);
        for end in 0..wire.len() {
            assert_eq!(decode(&wire[..end]), None);
        }
        assert_eq!(decode(&[6, u32::MAX]), None);
        assert_eq!(decode(&[5, 1, 65536]), None);
        assert_eq!(decode(&[1, 2]), None);
    }
    #[test]
    fn projected_words_keep_the_complete_key_and_the_original_text() {
        // All ASCII controls, the non-ASCII branch, broken UTF-16, valid
        // pairs and out-of-range words follow the same wire contract.
        for c in 0u32..=65536 {
            let src = [0, c, 127];
            if c > u16::MAX as u32 {
                assert!(field(&src).is_none() && units(&src).is_none());
            } else {
                let expected = [0, c as u16, 127];
                assert_eq!(units(&src).unwrap(), expected);
                assert_eq!(field(&src).unwrap(), String::from_utf16_lossy(&expected));
            }
        }
        assert_eq!(field(&[0xd83d, 0xde03]), Some("😃".to_owned()));
        assert_eq!(
            decode(&[7, 1, 1, 0xd800, 5, 1, 0xd800]),
            Some(record! {"�"=>V::Text(vec![0xd800])})
        );
        assert_eq!(decode(&[7, 1, 1, u32::MAX, 0]), None);
        assert_eq!(decode(&[6, 2, 7, 0]), None);
    }
    #[test]
    fn bounds_count_surrogates_in_the_correct_units() {
        let t = V::from("a😸好");
        assert_eq!(t.prefix(5, 2, 11), V::from("a"));
        assert_eq!(t.prefix(2, 3, 8), V::from("a😸"));
        assert_eq!(t.prefix(3, 4, 7), V::from("a😸"));
        assert_eq!(t.bytes(), 8);
    }
}
