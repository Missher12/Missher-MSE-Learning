//! Restricted grammar for storage-writer JSON. This never accepts legacy
//! syntax on faith. Any escape, unusual scalar, whitespace, depth overflow
//! or unknown envelope falls through to the original serde reader.
use super::{ENTRY_ID_BYTES, PAGE_ROWS};
struct Cursor<'a>(&'a [u8]);
impl<'a> Cursor<'a> {
    #[inline]
    fn take(&mut self, bytes: &[u8]) -> Option<()> {
        self.0 = self.0.strip_prefix(bytes)?;
        Some(())
    }
    #[inline]
    fn byte(&mut self, b: u8) -> bool {
        if self.0.first() == Some(&b) {
            self.0 = &self.0[1..];
            true
        } else {
            false
        }
    }
    #[inline]
    fn digits(&mut self) -> Option<&'a [u8]> {
        let start = self.0;
        if !self.byte(b'0') {
            let mut n = 0;
            while self.0.first()?.is_ascii_digit() {
                n += 1;
                if n > 15 {
                    return None;
                }
                self.0 = &self.0[1..];
            }
            if n == 0 {
                return None;
            }
        }
        Some(&start[..start.len() - self.0.len()])
    }
    fn unsigned(&mut self) -> Option<u64> {
        Some(
            self.digits()?
                .iter()
                .fold(0u64, |n, b| n * 10 + u64::from(b - b'0')),
        )
    }
    #[inline]
    fn string(&mut self) -> Option<()> {
        self.take(b"\"")?;
        const ONES: u64 = 0x0101010101010101;
        const HIGH: u64 = ONES * 128;
        // Word subtraction can flag extra lanes on a borrow, but cannot
        // miss a match. All flagged bytes are inspected with the scalar loop.
        while let Some(chunk) = self.0.first_chunk::<8>() {
            let x = u64::from_le_bytes(*chunk);
            let q = x ^ (ONES * 34);
            let b = x ^ (ONES * 92);
            if ((q.wrapping_sub(ONES) & !q)
                | (b.wrapping_sub(ONES) & !b)
                | (x.wrapping_sub(ONES * 32) & !x))
                & HIGH
                != 0
            {
                break;
            }
            self.0 = &self.0[8..];
        }
        while let Some((&b, rest)) = self.0.split_first() {
            self.0 = rest;
            match b {
                b'"' => return Some(()),
                0..=31 | b'\\' => return None,
                _ => {}
            }
        }
        None
    }
    fn value(&mut self, n: u8) -> Option<()> {
        if n == 0 {
            return None;
        }
        match *self.0.first()? {
            b'"' => self.string(),
            b'n' => self.take(b"null"),
            b't' => self.take(b"true"),
            b'f' => self.take(b"false"),
            b'0'..=b'9' | b'-' => {
                self.byte(b'-');
                self.digits()?;
                Some(())
            }
            b'{' | b'[' => {
                let object = self.0[0] == b'{';
                let stop = if object { b'}' } else { b']' };
                self.0 = &self.0[1..];
                if self.byte(stop) {
                    return Some(());
                }
                loop {
                    if object {
                        self.string()?;
                        self.take(b":")?
                    }
                    self.value(n - 1)?;
                    if self.byte(stop) {
                        return Some(());
                    }
                    self.take(b",")?;
                }
            }
            _ => None,
        }
    }
}
pub(super) fn scan(text: &str, out: &mut [u32; 1 + PAGE_ROWS * 5]) -> Option<usize> {
    let mut cur = Cursor(text.as_bytes());
    cur.take(br#"{"kind":"collection-leaf","depth":"#)?;
    out[0] = u8::try_from(cur.unsigned()?).ok()? as u32;
    cur.take(br#","rows":["#)?;
    let mut previous: &[u8] = &[];
    for i in 0..PAGE_ROWS {
        cur.take(b"[\"")?;
        let at = text.len() - cur.0.len();
        let (id, rest) = cur.0.split_at_checked(ENTRY_ID_BYTES)?;
        if id <= previous
            || !id.starts_with(b"mem_")
            || !id[4..].iter().all(|x| matches!(x,b'0'..=b'9'|b'a'..=b'f'))
        {
            return None;
        }
        previous = id;
        cur.0 = rest;
        cur.take(b"\",")?;
        let seq = cur.unsigned()?;
        cur.take(b",")?;
        let start = text.len() - cur.0.len();
        cur.value(32)?;
        let len = text.len() - start - cur.0.len();
        let j = 1 + i * 5;
        out[j..j + 5].copy_from_slice(&[
            at as u32,
            start as u32,
            len as u32,
            seq as u32,
            (seq >> 32) as u32,
        ]);
        cur.take(b"]")?;
        if cur.0 == b"]}" {
            return Some(i + 1);
        }
        cur.take(b",")?;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::super::index_legacy;
    use super::*;
    #[test]
    fn restricted_grammar_matches_legacy() {
        let text = r#"{"kind":"collection-leaf","depth":2,"rows":[["mem_000000000000000000000001",75468900123,{"id":"mem_000000000000000000000001","test":[true,false,{},-1,null,"some long annotation 字段"]}],["mem_000000000000000000000002",0,1234]]}"#;
        let mut a = [0; 1 + PAGE_ROWS * 5];
        let mut b = a;
        assert_eq!(scan(text, &mut a), Some(2));
        assert_eq!(index_legacy(text, &mut b), Some(2));
        assert_eq!(a, b);
        for i in 0..text.len() {
            for byte in [
                0, 1, 31, 32, 33, 34, 44, 45, 46, 48, 49, 58, 91, 92, 93, 97, 101, 123, 125,
            ] {
                let mut x = text.as_bytes().to_vec();
                x[i] = byte;
                if let Ok(v) = std::str::from_utf8(&x) {
                    if let Some(n) = scan(v, &mut a) {
                        assert_eq!(index_legacy(v, &mut b), Some(n), "{i} {byte}");
                        assert_eq!(a[..1 + 5 * n], b[..1 + 5 * n])
                    }
                }
            }
        }
    }
}
