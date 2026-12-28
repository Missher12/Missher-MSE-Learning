//! Text arrives as UTF-16 code units after the host's NFKC/case conversion.
//! Only ICU provides word boundaries. Spans always address the normalized text.
use crate::{Input, lexicon::GROUPS};
include!(concat!(env!("OUT_DIR"), "/term_table.rs"));
#[inline]
fn form_at(slot: usize) -> &'static [u32] {
    &POOL[slot + 1..slot + 1 + POOL[slot] as usize]
}
// Bits 0 and 1 are stop/weak; the higher bits are the first vocabulary
// group plus one. Preserve the first group even for overlapping spellings.
#[inline]
fn term(w: &[u32]) -> u32 {
    TERMS
        .binary_search_by(|t| form_at(t.0).cmp(w))
        .map_or(0, |i| TERMS[i].1)
}
type Text = Vec<u32>;
#[cfg(test)]
fn units(value: &str) -> Text {
    value.encode_utf16().map(u32::from).collect()
}
const WORDS: usize = 24;
const ALIASES: usize = 12;
const BIGRAMS: usize = 32;
const KEYS: usize = 48;

pub fn dictionary(_: &[u32]) -> Option<Text> {
    Some(POOL[..PUBLIC].to_vec())
}
fn cjk(x: u32) -> bool {
    matches!(x, 0x3400..=0x9fff)
}
fn word(x: u32) -> bool {
    matches!(x,48..=57|97..=122)
}
fn number(text: &[u32]) -> bool {
    let mut digit = false;
    for &x in text {
        match x {
            48..=57 => digit = true,
            44..=46 | 58 | 95 if digit => digit = false,
            _ => return false,
        }
    }
    digit
}
fn single(s: &[u32]) -> bool {
    matches!(s, [_] | [0xd800..=0xdbff, 0xdc00..=0xdfff])
}
fn clause(c: u32) -> bool {
    matches!(
        c,
        93 | 0xff0c | 0x3002 | 0xff1b | 0x3001 | 0xff01 | 0xff1f | 44 | 46 | 59 | 33 | 63 | 10
    )
}

struct Dictionary;
impl Dictionary {
    fn negative(&self, prefix: &[u32], len: usize) -> bool {
        let tail = &prefix[prefix.len().saturating_sub(len)..];
        let start = tail.iter().rposition(|&x| clause(x)).map_or(0, |i| i + 1);
        let s = &tail[start..];
        NEGATION.iter().any(|&slot| {
            let n = form_at(slot);
            s.windows(n.len()).any(|w| w == n)
        })
    }
    fn mentions(&self, text: &[u32]) -> [u32; GROUPS.len()] {
        let mut flags = [0; GROUPS.len()];
        for &(slot, group, ascii) in FORMATS {
            let form = form_at(slot);
            for (i, window) in text.windows(form.len()).enumerate() {
                if form != window {
                    continue;
                }
                if ascii
                    && ((i > 0 && word(text[i - 1]))
                        || text.get(i + form.len()).is_some_and(|&x| word(x)))
                {
                    continue;
                }
                flags[group] |= if self.negative(&text[..i], if ascii { 24 } else { 6 }) {
                    2
                } else {
                    1
                };
            }
        }
        flags
    }
    fn analyze(&self, input: &[u32]) -> Option<Text> {
        let mut c = Input(input);
        let text = c.block()?;
        if c.0.len() % 2 != 0 {
            return None;
        }
        let mut spans = vec![];
        let mut seen = Vec::new();
        let mut aliases = Vec::new();
        let mut error = false;
        for pair in c.0.chunks_exact(2) {
            let w = text.get(pair[0] as usize..pair[1] as usize)?;
            if w == [0x9519, 0x8bef] {
                error = true
            }
            if seen.len() == WORDS || w.is_empty() || single(w) || number(w) || seen.contains(&w) {
                continue;
            }
            let mark = term(w);
            if mark & 1 != 0 {
                continue;
            }
            seen.push(w);
            if mark >> 2 != 0 {
                let alias = (mark >> 2) as usize - 1;
                if !aliases.contains(&alias) {
                    aliases.push(alias)
                }
            } else {
                spans.push((pair, mark & 2 != 0));
            }
        }
        // This is a post-iteration limit. An already full alias list must
        // still examine the dictionary's first Chinese form.
        // Probe only forms sharing the low byte of their initial code
        // unit. The complete form must match, and output remains in lexicon
        // order regardless of where the individual occurrences were seen.
        let mut hits = [false; CHINESE.len()];
        for (i, &ch) in text.iter().enumerate() {
            for &j in INITIAL[(ch & 255) as usize] {
                if !hits[j] && text[i..].starts_with(form_at(CHINESE[j].0)) {
                    hits[j] = true
                }
            }
        }
        for (i, &found) in hits.iter().enumerate() {
            if found {
                let id = CHINESE[i].1;
                if !aliases.contains(&id) {
                    aliases.push(id)
                }
            }
            if aliases.len() >= ALIASES {
                break;
            }
        }
        let mut pairs = Vec::new();
        for (i, s) in text.windows(2).enumerate() {
            if cjk(s[0]) && cjk(s[1]) && !pairs.iter().any(|&j| text[j..j + 2] == s[..]) {
                pairs.push(i);
                if pairs.len() == BIGRAMS {
                    break;
                }
            }
        }
        let mentions = self.mentions(text);
        let mut out = vec![
            aliases.len() as u32,
            spans.len() as u32,
            pairs.len() as u32,
            0,
            KEYS as u32,
            u32::from(error && !aliases.iter().any(|&i| mentions[i] == 1)),
        ];
        for a in aliases {
            out.extend([a as u32, GROUPS[a].1 & 2, u32::from(mentions[a] == 1)])
        }
        for (s, weak) in spans {
            out.extend([s[0], s[1], weak as u32])
        }
        out.extend(pairs.iter().map(|&i| i as u32));
        for (i, &bits) in mentions.iter().enumerate() {
            if bits != 0 {
                out[3] += 1;
                out.extend([i as u32, bits])
            }
        }
        Some(out)
    }
}
pub fn analyze(input: &[u32]) -> Option<Text> {
    Dictionary.analyze(input)
}

// Share a lexical projection only across an isolated final ASCII token.
// The term must be absent from the query and every alias and format group.
// The original id, time, visibility, exclusions and guard are never shared.
pub fn tail(v: &[u32]) -> Option<Text> {
    Some(vec![u32::from(
        !v.is_empty() && v.iter().copied().all(word) && term(v) & !1 == 0,
    )])
}
pub fn normalize(text: &[u32]) -> Option<Text> {
    let mut out = Vec::with_capacity(text.len());
    let mut space = false;
    for &u in text {
        match u {
            0x2018 | 0x2019 | 0x201c | 0x201d => continue,
            9..=13
            | 32
            | 35
            | 42
            | 62
            | 95
            | 96
            | 160
            | 0x1680
            | 0x2000..=0x200a
            | 0x2028
            | 0x2029
            | 0x202f
            | 0x205f
            | 0x3000
            | 0xfeff => space = !out.is_empty(),
            _ => {
                if space {
                    out.push(32);
                    space = false
                }
                out.push(u)
            }
        }
    }
    Some(out)
}
pub fn cardinality(text: &[u32]) -> Option<Text> {
    let (east, other) = character_counts(text);
    Some(vec![east, other])
}
pub(crate) fn character_counts(text: &[u32]) -> (u32, u32) {
    let mut it = text.iter().copied().peekable();
    let (mut east, mut other) = (0, 0);
    while let Some(x) = it.next() {
        match x {
            0x3400..=0x4dbf
            | 0x4e00..=0x9fff
            | 0xf900..=0xfaff
            | 0x3040..=0x30ff
            | 0xac00..=0xd7af => east += 1,
            0xd800..=0xdbff if it.next_if(|&v| matches!(v, 0xdc00..=0xdfff)).is_some() => {
                other += 1
            }
            _ => other += 1,
        }
    }
    (east, other)
}
#[unsafe(no_mangle)]
pub extern "C" fn recall_gate(
    matched: f64,
    strong: f64,
    weak: f64,
    bigrams: f64,
    weight: f64,
    query: f64,
    lesson: f64,
    formats: u32,
    topic: u32,
) -> u32 {
    if matched == 0. {
        1
    } else if formats == 1 {
        2
    } else if topic == 0 && weak < 2. {
        3
    } else if topic != 0 && strong < 1. {
        4
    } else if matched < 2. && bigrams < 2. {
        5
    } else if weight < 4. {
        6
    } else if query < 0.45 {
        7
    } else if lesson < 0.2 {
        8
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn format_gate(
    unsupported: u32,
    ambiguous: u32,
    excluded: u32,
    required: u32,
    matched: u32,
    defined: u32,
) -> u32 {
    if unsupported != 0 {
        1
    } else if ambiguous != 0 {
        2
    } else if excluded != 0 {
        3
    } else if required != 0 && matched == 0 {
        4
    } else if defined != 0 {
        5
    } else {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compiled_words_preserve_source_order() {
        use crate::lexicon::*;
        for &w in STOP {
            assert_eq!(term(&units(w)) & 1, 1)
        }
        for &w in WEAK {
            assert_eq!(term(&units(w)) & 2, 2)
        }
        for (_, _, forms) in GROUPS {
            for word in *forms {
                let first = GROUPS.iter().position(|g| g.2.contains(word)).unwrap();
                assert_eq!(term(&units(word)) >> 2, first as u32 + 1);
            }
        }
        for (slot, &word) in NEGATION.iter().zip(NEGATIVE) {
            assert_eq!(form_at(*slot), units(word))
        }
    }
    #[test]
    fn clause_boundaries() {
        let vocab = Dictionary;
        for (s, want) in [
            ("not csv", 2),
            ("no csv. csv", 3),
            ("不用csv，导出csv", 3),
            ("csvv", 0),
            ("not csv1", 0),
            ("不用。csv", 1),
            ("non-csv", 2),
        ] {
            let index = (term(&units("csv")) >> 2) as usize - 1;
            assert_eq!(vocab.mentions(&units(s))[index], want)
        }
    }
    #[test]
    fn mixed_script_units() {
        assert_eq!(
            normalize(&units(" \n**保‘留’ __JSON_>  ")).unwrap(),
            units("保留 JSON")
        );
        assert_eq!(cardinality(&units("🌂xx汉字")).unwrap(), vec![2, 3]);
        assert!(number(&units("9-0.0:55")));
        assert!(!number(&units("1..5")));
        assert_eq!(tail(&units("json")).unwrap(), [0]);
        assert_eq!(tail(&units("alpha727")).unwrap(), [1])
    }
    #[test]
    fn format_veto_precedes_allow() {
        assert_eq!(format_gate(0, 1, 1, 1, 1, 1), 2);
        assert_eq!(format_gate(0, 0, 1, 1, 1, 1), 3);
        assert_eq!(format_gate(0, 0, 0, 1, 0, 1), 4)
    }
}
