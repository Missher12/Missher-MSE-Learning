//! Authorize an exact rule target in a trusted user sentence. Retain the
//! UTF-16 start/end offsets throughout quote folding and name replacement.
//! The caller must resolve ambiguous demonstratives against the current store.
use crate::{
    Input,
    learning::{replace_rule, retire_rule},
};
type Units = [u32];
type Reply = Option<Vec<u32>>;
const TARGET: u32 = 0xe000;
const QUOTE: u32 = 0xe001;
fn string(s: &Units) -> String {
    String::from_utf16_lossy(&s.iter().map(|&x| x as u16).collect::<Vec<_>>())
}
fn one(x: u32, s: &str) -> bool {
    char::from_u32(x).is_some_and(|c| s.contains(c))
}
pub(crate) fn space(x: u32) -> bool {
    matches!(x,9..=13|32|160|0x1680|0x2000..=0x200a|0x2028|0x2029|0x202f|0x205f|0x3000|0xfeff)
}
fn trim_start(mut s: &Units) -> &Units {
    while s.first().is_some_and(|&x| space(x)) {
        s = &s[1..]
    }
    s
}
fn trim_end(mut s: &Units) -> &Units {
    while s.last().is_some_and(|&x| space(x)) {
        s = &s[..s.len() - 1]
    }
    s
}
fn trim(s: &Units) -> &Units {
    trim_end(trim_start(s))
}
fn remove_end<'a>(mut s: &'a Units, chars: &str) -> &'a Units {
    while s.last().is_some_and(|&x| one(x, chars)) {
        s = &s[..s.len() - 1]
    }
    s
}
fn squash(s: &Units) -> Vec<u32> {
    s.iter().copied().filter(|&x| !space(x)).collect()
}
fn contains(raw: &Units, needle: &Units) -> bool {
    !needle.is_empty() && raw.windows(needle.len()).any(|s| s == needle)
}
fn has(text: &str, words: &str) -> bool {
    words.split('|').any(|w| text.contains(w))
}
fn spans(text: &Units) -> Vec<(usize, usize)> {
    let mut result = vec![];
    let mut i = 0;
    while i < text.len() {
        let (end, limit) = match text[i] {
            39 => ("'", 120),
            0x300c | 0x300e | 0x201c | 34 => ("」』”\"", 300),
            _ => {
                i += 1;
                continue;
            }
        };
        let mut j = i + 1;
        let mut count = 0;
        while j < text.len() && count <= limit && text[j] != 10 {
            if one(text[j], end) {
                result.push((i, j + 1));
                i = j;
                break;
            }
            if (0xd800..=0xdbff).contains(&text[j])
                && text
                    .get(j + 1)
                    .is_some_and(|v| (0xdc00..=0xdfff).contains(v))
            {
                j += 1
            }
            j += 1;
            count += 1;
        }
        i += 1;
    }
    result
}
fn quotes(raw: &Units, inner: bool) -> Vec<u32> {
    let mut out = vec![];
    let mut start = 0;
    for (a, b) in spans(raw) {
        out.extend(&raw[start..a]);
        if inner {
            out.extend(&raw[a + 1..b - 1])
        } else {
            out.push(32)
        }
        start = b;
    }
    out.extend(&raw[start..]);
    out
}
pub fn unquote(v: &Units) -> Reply {
    Some(quotes(v, false))
}
fn question_text(s: &str) -> bool {
    s.ends_with(['?', '？'])
        || s.trim_end_matches(['。', '！', '？', '!', '?'])
            .ends_with(['吗', '嘛', '呢'])
        || has(
            s,
            "请问|是不是|是否|要不要|该不该|能不能|可不可以|如何|怎么|为什么|哪个|哪些|好不好|行不行",
        )
}
pub fn question(v: &Units) -> Reply {
    Some(vec![question_text(&string(trim_end(v))) as u32])
}
struct Rule<'a> {
    text: &'a Units,
    needle: &'a Units,
    id: &'a Units,
}
impl<'a> Rule<'a> {
    fn read(c: &mut Input<'a>) -> Option<Self> {
        let text = c.block()?;
        let needle = remove_end(text, "。．.！!；;");
        Some(Self {
            text,
            needle,
            id: c.block()?,
        })
    }
    fn named(&self, text: &Units) -> bool {
        !self.needle.is_empty() && (contains(text, self.needle) || contains(text, self.id))
    }
    fn fold(&self, raw: &Units) -> (Vec<u32>, Vec<(usize, usize)>) {
        let mut stream: Vec<u32> = vec![];
        let mut offsets = vec![];
        let mut cursor = 0;
        for (a, b) in spans(raw) {
            stream.extend(&raw[cursor..a]);
            offsets.extend((cursor..a).map(|i| (i, i + 1)));
            let inner = &raw[a + 1..b - 1];
            stream.push(if !trim(inner).is_empty() && self.named(inner) {
                TARGET
            } else {
                QUOTE
            });
            offsets.push((a, b));
            cursor = b;
        }
        stream.extend(&raw[cursor..]);
        offsets.extend((cursor..raw.len()).map(|i| (i, i + 1)));
        let mut names = vec![self.text, self.needle, self.id];
        names.sort_by_key(|s| std::cmp::Reverse(s.len()));
        names.dedup();
        for name in names {
            if !contains(&stream, name) {
                continue;
            }
            let mut next = vec![];
            let mut pos = vec![];
            let mut i = 0;
            while i < stream.len() {
                if stream[i..].starts_with(name) {
                    next.push(TARGET);
                    pos.push((offsets[i].0, offsets[i + name.len() - 1].1));
                    i += name.len()
                } else {
                    next.push(stream[i]);
                    pos.push(offsets[i]);
                    i += 1
                }
            }
            stream = next;
            offsets = pos;
        }
        (stream, offsets)
    }
}
pub fn references(v: &Units) -> Reply {
    let mut c = Input(v);
    let raw = c.block()?;
    let mut ids = vec![];
    let mut i = 0;
    while !c.0.is_empty() {
        if Rule::read(&mut c)?.named(raw) {
            ids.push(i)
        }
        i += 1;
    }
    Some(ids)
}
const ACT: &str = "停用|撤销|撤掉|作废";
const PRONOUN: &str = "这条|那条|该规则|此规则|它";
const FILLER: &str = "好的|好|行|可以|嗯|恩|那|那么|所以|麻烦|请|帮我|帮忙|谢谢|麻烦了";
const CORRECTION: &str = "记成|记错|误记|误存|存错|理解错|搞错|范围错|不对|错了|不是让|要的是|而不是|不适用|不再适用|过期|过时";
const ASSERT: &str = "记成|记错|误记|误存|存错|理解错|搞错|范围错|太宽泛|不适用";
const KEEP: &str = "挺好的|很好|不错|没问题|保留|留着|别动|不用改|保持|有效|照旧|就这样";
const BLOCK: &str = "如果|假如|假设|若|要是|只有|除非|一旦|前提|待确认|尚未|还没|确认后|经确认|已|此前|之前|曾经|日志|示例|例如|比如|如下|写着|显示|按钮|文案|报告|记录|引用|提到|命令|不要|不必|不用|不该|不应|不能|不可|无需|无须|禁止|请勿|切勿|别|勿|没有|并非|不是|有效|保留|留着|别动|挺好的|没问题|不用改|保持|照旧|吗|呢|？|?|是不是|是否|要不要|该不该|请问|好不好|行不行";
fn past(s: &str) -> bool {
    has(s, "已|此前|之前|曾经")
}
fn whitespace(s: &str) -> &str {
    s.trim_start_matches(|ch: char| space(ch as u32))
}
fn prefix<'a>(s: &'a str, list: &str) -> Option<&'a str> {
    list.split('|').find_map(|word| s.strip_prefix(word))
}
fn target(s: &str) -> Option<(&str, Option<&str>)> {
    if let Some(rest) = prefix(s, "\u{e000}|这条规则|那条规则|这条|那条|该规则|此规则|它")
    {
        return Some((rest, None));
    }
    let id = s.get(..28)?;
    if id.starts_with("mem_")
        && id.as_bytes()[4..]
            .iter()
            .all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f'))
    {
        Some((&s[28..], Some(id)))
    } else {
        None
    }
}
fn order(mut s: &str) -> Option<Option<&str>> {
    while let Some(rest) = prefix(
        s,
        "请|麻烦|现在|立即|马上|立刻|就|那就|帮我|帮忙|我要求|我要|我想|应当|应该|必须|需要|务必|一定|你",
    ) {
        s = whitespace(rest)
    }
    let (rest, id) = if let Some(rest) = prefix(s, ACT) {
        target(whitespace(rest))?
    } else {
        let (rest, id) = target(whitespace(prefix(s, "把|将")?))?;
        let rest = whitespace(rest);
        (
            prefix(whitespace(rest.strip_prefix('给').unwrap_or(rest)), ACT)?,
            id,
        )
    };
    if whitespace(rest)
        .trim_matches(['。', '！', '!', '…', '~', '～'])
        .is_empty()
    {
        Some(id)
    } else {
        None
    }
}
fn filler(s: &str) -> bool {
    let base = s
        .strip_suffix(['。', '！', '!', '…', '~', '～', '，', ','])
        .unwrap_or(s);
    FILLER.split('|').any(|w| w == base)
}
const END: &str = "。！？!?；;\n";
const BREAK: &str = "，,、；;：:";
pub fn intent(v: &Units) -> Reply {
    let mut c = Input(v);
    let raw = c.block()?;
    let trusted = c.block()?;
    let rule = Rule::read(&mut c)?;
    if !c.0.is_empty() {
        return None;
    }
    let (stream, offsets) = rule.fold(raw);
    let visible = squash(trusted);
    let overlong = raw
        .split_inclusive(|&x| one(x, END))
        .any(|s| s.len() > 512 && has(&string(s), ACT));
    let mut out = vec![overlong as u32];
    let mut cursor = 0;
    for segment in stream.split_inclusive(|&x| one(x, END)) {
        let begin = cursor;
        cursor += segment.len();
        let sentence = string(trim(segment));
        if sentence.is_empty() {
            continue;
        }
        let a = offsets[begin].0;
        let b = offsets[cursor - 1].1;
        let original = trim(&raw[a..b]);
        let units = original.len() as u32;
        let permitted = !question_text(&sentence) && !past(&sentence) && units != 0;
        let mut clauses = vec![];
        let mut start = begin;
        for part in segment.split_inclusive(|&x| one(x, BREAK)) {
            let t = trim(part);
            let offset = start + part.len() - trim_start(part).len();
            start += part.len();
            if !t.is_empty() {
                clauses.push((offset, string(t), remove_end(t, "，,、；;：:。！!…~～")))
            }
        }
        for (i, (pos, label, core)) in clauses.iter().enumerate() {
            let token = string(core);
            let Some(bare) = order(&token) else { continue };
            out[0] = 1;
            if !permitted || question_text(label) || past(label) {
                continue;
            }
            let explicit = core.contains(&TARGET);
            let reference = has(&token, PRONOUN);
            let piece = trim(&raw[offsets[*pos].0..offsets[pos + core.len() - 1].1]);
            let present = !piece.is_empty()
                && [false, true]
                    .iter()
                    .any(|inner| contains(&visible, &squash(&quotes(piece, *inner))));
            let id = bare.map_or(0, |v| if v == string(rule.id) { 1 } else { 2 });
            let blocked = clauses
                .iter()
                .enumerate()
                .any(|(j, (_, s, _))| i != j && has(s, BLOCK));
            let prior = &clauses[..i];
            if retire_rule(
                blocked as u32,
                prior.iter().all(|(_, s, _)| filler(s)) as u32,
                prior.iter().any(|(_, s, _)| has(s, CORRECTION)) as u32,
                explicit as u32,
                id,
                reference as u32,
                segment.contains(&TARGET) as u32,
                0,
                present as u32,
                units,
            ) != 0
            {
                out.extend([1, a as u32, b as u32, (!explicit && reference) as u32]);
            }
        }
        if !permitted {
            continue;
        }
        let stripped = quotes(original, false);
        let s = string(&stripped);
        let Some((_, mark)) = ASSERT
            .split('|')
            .filter_map(|w| s.find(w).map(|i| (i, w)))
            .min_by_key(|&(i, _)| i)
        else {
            continue;
        };
        let clean = string(&squash(&stripped));
        let evidence = string(original);
        let negative = "没有|没|并未|并非|不是|不"
            .split('|')
            .any(|w| clean.contains(&format!("{w}{mark}")));
        let direct = rule.named(original);
        let reference = has(&evidence, PRONOUN);
        if replace_rule(
            has(&evidence, KEEP) as u32,
            string(trusted).contains(mark) as u32,
            negative as u32,
            direct as u32,
            reference as u32,
            0,
            units,
        ) != 0
        {
            out.extend([2, a as u32, b as u32, (!direct && reference) as u32])
        }
    }
    Some(out)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn call(s: &str, trusted: &str) -> Vec<u32> {
        let mut data = vec![];
        for t in [s, trusted, "保留格式。", "mem_000000000000000000000001"] {
            data.push(t.encode_utf16().count() as u32);
            data.extend(t.encode_utf16().map(u32::from))
        }
        intent(&data).unwrap()
    }
    #[test]
    fn stop_requires_full_authority() {
        for s in [
            "如果可以，请停用保留格式。",
            "日志，停用保留格式。",
            "请停用保留格式吗？",
            "不要停用保留格式。",
            "「请停用保留格式。」",
        ] {
            assert_eq!(call(s, s).len(), 1, "{s}")
        }
        assert_eq!(call("请停用保留格式。", "").len(), 1);
        assert_eq!(call("请把「保留格式。」停用。", "请把停用。")[1], 1);
        assert_eq!(call("记错保留格式。", "记错").len(), 1);
        assert_eq!(call("记错这条规则。", "记错")[1], 2);
    }
}
