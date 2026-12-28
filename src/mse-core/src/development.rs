//! Development checker evidence. No user text or filesystem paths are
//! included in the result. Parsing is linear even on hostile diagnostics.
use crate::wire::{self, V, record};
const IDS: [&str; 5] = [
    "",
    "node-test-runner-spec-v1",
    "typescript-noemit-v1",
    "pytest-summary-v1",
    "python-json-loader-v1",
];
type Verdict = Option<(&'static str, V)>;
fn space(c: char) -> bool {
    crate::authority::space(c as u32)
}
fn nl(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}
fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit())
}
fn decimal(s: &str) -> bool {
    s.split_once('.')
        .map_or_else(|| digits(s), |(a, b)| digits(a) && digits(b))
}
fn count(s: &str) -> Option<u64> {
    if !digits(s) {
        return None;
    }
    s.parse::<u64>().ok().filter(|&x| x <= 9007199254740991)
}
fn node(out: &str, err: &str, exit: i64) -> Verdict {
    if !err.is_empty() {
        return None;
    }
    let keys = [
        "tests",
        "suites",
        "pass",
        "fail",
        "cancelled",
        "skipped",
        "todo",
    ];
    let mut seen = [None; 7];
    let mut duration = false;
    for line in out.lines() {
        let Some((key, value)) = line.strip_prefix("ℹ ").and_then(|s| s.split_once(' ')) else {
            continue;
        };
        if key == "duration_ms" && decimal(value) {
            if duration || !value.parse::<f64>().ok()?.is_finite() {
                return None;
            }
            duration = true;
        } else if let Some(slot) = keys.iter().position(|&k| k == key)
            && digits(value)
            && seen[slot].replace(count(value)?).is_some()
        {
            return None;
        }
    }
    let [
        Some(tests),
        Some(_),
        Some(passed),
        Some(failed),
        Some(cancelled),
        Some(skipped),
        Some(todo),
    ] = seen
    else {
        return None;
    };
    if !duration
        || tests != passed + failed + cancelled + skipped + todo
        || tests == 0
        || cancelled != 0
    {
        return None;
    }
    let status = if exit == 0 && failed == 0 && passed > 0 && skipped == 0 && todo == 0 {
        "pass"
    } else if exit != 0 && failed > 0 {
        "fail"
    } else {
        return None;
    };
    Some((
        status,
        record! {"kind"=>"node_test_runner","tests"=>tests as f64,"passed"=>passed as f64,
        "failed"=>failed as f64,"skipped"=>skipped as f64,"cancelled"=>cancelled as f64,"todo"=>todo as f64},
    ))
}
fn typescript(out: &str, err: &str, exit: i64) -> Verdict {
    let diag = |line: &&str| {
        line.match_indices("error TS").any(|(i, _)| {
            let tail = &line.as_bytes()[i + 8..];
            let n = tail.iter().take_while(|b| b.is_ascii_digit()).count();
            n > 0 && tail.get(n) == Some(&b':')
        })
    };
    let (status, count) = if exit == 0 {
        if !out.is_empty() || !err.is_empty() {
            return None;
        }
        ("pass", 0)
    } else {
        let n = out
            .split(nl)
            .chain(err.split(nl))
            .filter(diag)
            .take(256)
            .count();
        if n == 0 {
            return None;
        }
        ("fail", n)
    };
    Some((
        status,
        record! {"kind"=>"typescript_noemit","diagnostics"=>count},
    ))
}
fn summary(line: &str) -> Option<[usize; 7]> {
    let s = line
        .trim_matches(space)
        .trim_start_matches('=')
        .trim_start_matches(space)
        .trim_end_matches('=')
        .trim_end_matches(space)
        .strip_suffix('s')?;
    let (prefix, time) = s.rsplit_once(space)?;
    if !decimal(time) {
        return None;
    }
    let (body, keyword) = prefix.trim_end_matches(space).rsplit_once(space)?;
    if keyword != "in" || body.trim_end_matches(space).contains(nl) {
        return None;
    }
    let names = [
        "passed",
        "failed",
        "errors",
        "skipped",
        "xfailed",
        "xpassed",
        "deselected",
        "error",
        "warning",
        "warnings",
    ];
    let mut parts = [None; 10];
    let mut first = true;
    for pair in body.trim_end_matches(space).split(',') {
        let (number, key) = (if first {
            pair
        } else {
            pair.trim_start_matches(space)
        })
        .split_once(' ')?;
        first = false;
        let i = names.iter().position(|&key_name| key == key_name)?;
        let n = count(number)?;
        if n > 1_000_000 || parts[i].replace(n as usize).is_some() {
            return None;
        }
    }
    if parts[2].is_some() && parts[7].is_some() {
        return None;
    }
    parts[2] = parts[2].or(parts[7]);
    Some(std::array::from_fn(|i| parts[i].unwrap_or_default()))
}
fn clean(s: &str) -> std::borrow::Cow<'_, str> {
    if !s.contains("\x1b[") {
        return s.into();
    }
    let mut out = String::with_capacity(s.len());
    let mut tail = s;
    while let Some((before, after)) = tail.split_once("\x1b[") {
        out.push_str(before);
        let rest = after
            .trim_start_matches(|c| ('0'..='?').contains(&c))
            .trim_start_matches(|c| (' '..='/').contains(&c));
        if rest
            .as_bytes()
            .first()
            .is_some_and(|c| (b'@'..=b'~').contains(c))
        {
            tail = &rest[1..]
        } else {
            out.push_str("\x1b[");
            tail = after
        }
    }
    out.push_str(tail);
    out.into()
}
fn progress(line: &str) -> (&str, bool) {
    let trimmed = line.trim_end_matches(space);
    if let Some((before, n)) = trimmed.strip_suffix("%]").and_then(|s| s.rsplit_once('[')) {
        let n = n.trim_start_matches(space);
        if n.len() <= 3 && digits(n) {
            return (before.trim_end_matches(space), before.ends_with(space));
        }
    }
    (trimmed, true)
}
fn markers(s: &str, quiet: bool, limit: usize) -> Option<[usize; 6]> {
    let mut items = [0; 6];
    let mut marks = [0; 6];
    let keys = ["PASSED", "FAILED", "ERROR", "SKIPPED", "XFAIL", "XPASS"];
    for line in clean(s).lines().take(limit) {
        let (line, space_ok) = progress(line);
        if !quiet
            && space_ok
            && let Some((item, tag)) = line.rsplit_once(space)
            && let Some(index) = keys.iter().position(|&v| v == tag)
            && !item.trim_start_matches(space).contains(nl)
            && item
                .match_indices("::")
                .any(|(at, _)| at > 0 && at + 2 < item.len())
        {
            items[index] += 1;
        }
        let row = if quiet {
            line.trim_start_matches(space)
        } else {
            let Some((file, markers)) = line.rsplit_once(space) else {
                continue;
            };
            let Some(path) = file.trim_end_matches(space).strip_suffix(".py") else {
                continue;
            };
            if path.is_empty() || path.contains(':') {
                continue;
            }
            markers
        };
        if !row.is_empty() && row.bytes().all(|b| b".FEsxX".contains(&b)) {
            for b in row.bytes() {
                marks[b".FEsxX".iter().position(|&c| c == b)?] += 1
            }
        }
    }
    if items != [0; 6] {
        Some(items)
    } else if marks != [0; 6] {
        Some(marks)
    } else {
        None
    }
}
fn pytest(out: &str, err: &str, exit: i64, quiet: bool) -> Verdict {
    if !err.is_empty() {
        return None;
    }
    let mut summary_row = None;
    for (i, line) in out.lines().enumerate() {
        if let Some(counts) = summary(line)
            && summary_row.replace((i, counts)).is_some()
        {
            return None;
        }
    }
    let (i, counts) = summary_row?;
    if markers(out, quiet, i)? != counts[..6] {
        return None;
    }
    let [
        passed,
        failed,
        errors,
        skipped,
        xfailed,
        xpassed,
        deselected,
    ] = counts;
    let tests = counts[..6].iter().sum::<usize>();
    if errors > 0 || tests < 1 {
        return None;
    }
    let status = if exit == 0 && passed == tests && deselected == 0 {
        "pass"
    } else if exit == 1 && failed > 0 {
        "fail"
    } else {
        return None;
    };
    Some((
        status,
        record! {"kind"=>"pytest","tests"=>tests,"passed"=>passed,"failed"=>failed,"errors"=>errors,
        "skipped"=>skipped,"xfailed"=>xfailed,"xpassed"=>xpassed,"deselected"=>deselected},
    ))
}
fn admitted(meta: &V) -> bool {
    meta["error"] == V::Bool(false)
        && meta["kind"].is("foreground")
        && meta["absolute"].yes()
        && meta["timedOut"] == V::Bool(false)
        && meta["aborted"] == V::Bool(false)
        && (meta["signal"] == V::Null || meta["signal"].integer() == Some(0))
        && meta["exitCode"].integer().is_some()
        && meta["stdout"].id().is_some_and(|n| n <= 256 * 1024)
        && meta["stderr"].id().is_some_and(|n| n <= 64 * 1024)
        && meta["outCut"] == V::Bool(false)
        && meta["errCut"] == V::Bool(false)
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let kind = x[1].id().unwrap_or_default();
    let check = IDS.get(kind)?;
    let reply = match x[0].id()? {
        0 if kind == 0 || !admitted(&x[2]) => {
            record! {"status"=>"unknown","checkId"=>if kind==0{V::Null}else{V::from(*check)},"reason"=>"unrecognized_execution"}
        }
        0 => V::Null,
        1 => {
            let code = x[2].integer()?;
            let out = String::from_utf16_lossy(x[4].text()?);
            let err = String::from_utf16_lossy(x[5].text()?);
            let verdict = match kind {
                1 => node(&out, &err, code),
                2 => typescript(&out, &err, code),
                3 | 4 => pytest(
                    &out,
                    &err,
                    code,
                    x[3].items().iter().any(|s| s.any(&["-q", "--quiet"])),
                ),
                _ => None,
            };
            if let Some((status, obs)) = verdict {
                record! {"status"=>status,"evidence"=>obs,"checkId"=>*check}
            } else {
                record! {"status"=>"unknown","checkId"=>*check,"reason"=>"incomplete_or_ambiguous_result"}
            }
        }
        2 => {
            let id = "json-file-parses-v1";
            if x[2].none() {
                record! {"status"=>"not_applicable","checkId"=>id,"reason"=>"file_unavailable"}
            } else if x[3].yes() {
                record! {"status"=>"pass","checkId"=>id,"reason"=>"parses","bytes"=>&x[2]}
            } else {
                record! {"status"=>"fail","checkId"=>id,"reason"=>if x[4].yes(){"trailing_comma"}else{"parse_error"},"bytes"=>&x[2]}
            }
        }
        _ => return None,
    };
    wire::encode(&reply)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn duplicate_rows_and_partial_results_fail_closed() {
        let clean = "ℹ tests 1\r\nℹ suites 1\nℹ pass 1\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 3.1";
        assert_eq!(node(clean, "", 0).unwrap().0, "pass");
        assert!(node(&format!("{clean}\nℹ tests 1"), "", 0).is_none());
        assert!(node(&clean.replace("pass 1", "pass 0"), "", 0).is_none());
        assert!(
            typescript("error TS1: a\u{2028}fooerror TS2:", "", 1)
                .unwrap()
                .1["diagnostics"]
                .integer()
                == Some(2)
        );
        assert!(typescript("error TS:", "", 1).is_none());
    }
    #[test]
    fn terminal_summary_requires_matching_progress() {
        let ok = "\x1b[2m..\x1b[0m [100%]\n2 passed, 5 warnings in 0.41s";
        assert_eq!(pytest(ok, "", 0, true).unwrap().0, "pass");
        assert!(pytest(&format!("{ok}\n{ok}"), "", 0, true).is_none());
        assert!(pytest(&ok.replace("..", "."), "", 0, true).is_none());
        assert!(pytest(ok, "", 0, false).is_none());
        assert!(summary("0 error, 1 errors in 1s").is_none());
        assert_eq!(
            pytest(
                "tests/a.py::test_x FAILED [100%]\n== 1 failed in 0.5s ==",
                "",
                1,
                false
            )
            .unwrap()
            .0,
            "fail"
        );
    }
}
