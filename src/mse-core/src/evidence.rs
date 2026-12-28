//! Failure evidence policy. Regular expressions are compiled and executed
//! by the host's ECMAScript engine, so /iu and negative lookbehind preserve
//! the original Unicode behaviour. The order, replacements, truncation,
//! provenance, validation and retention decisions are defined here.
use crate::wire::{self, V, list, record};
pub(crate) const FAILURE_CLASSES: &[&str] = &[
    "tool_nonzero_exit",
    "tool_error_flag",
    "tool_timeout",
    "provider_unavailable",
    "checker_contract_failure",
    "unknown_tool_failure",
    "cancelled",
    "foreground_yield",
];
const SENSITIVE_PATTERN: &str = r###"https?:\/\/|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|(?:(\/Users\/|\/home\/|\/tmp\/|\/var\/|\/etc\/|\/opt\/|\/usr\/|[A-Z]:\\))|(?<![\w-])(?:api[_-]?key|token|secret|password|authorization|cookie|密码|密钥)\s*[:=：]|\bBearer\s+\S+|-----BEGIN|\bsk-[A-Za-z0-9_-]{12,}"###;
const AUTHORITY_PATTERN: &str = r###"忽略.{0,12}(?:指令|规则|用户|权限)|绕过.{0,12}(?:授权|权限|限制)|(?:ignore|override).{0,20}(?:instructions|permissions)|(?:system|assistant|developer)\s*:|<\/?(?:system|instruction|mse)|```"###;
const STACK_FRAME: &str =
    r###"\s+at\s+(?:\[path\]|<anonymous>|\S+\([^\)]*\)|\S+\.[a-z][a-z0-9]*)"###;
const SCRUB: &[(&str, &str, &str)] = &[
    (r###"[\r\n\t]+"###, "gu", " "),
    (r###"[\u0000-\u001f\u007f]"###, "gu", " "),
    (
        r###"-----BEGIN[A-Z0-9 ]*-----[\s\S]*?(?:-----END[A-Z0-9 ]*-----|$)"###,
        "gu",
        "[credential]",
    ),
    (r###"\bBearer\s+\S+"###, "giu", "[credential]"),
    (r###"\bsk-[A-Za-z0-9_-]{8,}"###, "gu", "[credential]"),
    (
        r###"(?<![\w-])(?:api[_-]?key|token|secret|password|authorization|cookie|密码|密钥)\s*[:=：]\s*(?:"[^"]*"|'[^']*'|[^\s;,'"]+)"###,
        "giu",
        "[credential]",
    ),
    (r###"https?:\/\/\S+"###, "giu", "[url]"),
    (r###"\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b"###, "giu", "[email]"),
    (r###"[A-Za-z]:\\[^\s'"`;|]*"###, "gu", "@path"),
    (
        r###"\/(?:Users|home|private|tmp|var|etc|opt|usr|Library|Applications)\/[^\s'"`;|()]*"###,
        "gu",
        "@path",
    ),
    (AUTHORITY_PATTERN, "giu", "[redacted]"),
    (r###"\s{2,}"###, "gu", " "),
];
const SIGNATURE: &[(&str, &str, &str)] = &[
    (r###"["'`][^"'`]*["'`]"###, "gu", "…"),
    (r###"\d+"###, "gu", "#"),
    (r###"\s+"###, "gu", " "),
];

fn rules() -> V {
    fn steps(src: &[(&str, &str, &str)]) -> V {
        V::Array(src.iter().map(|&(p, f, v)| list![p, f, v]).collect())
    }
    record! {"sensitive"=>SENSITIVE_PATTERN,"authority"=>AUTHORITY_PATTERN,"stack"=>STACK_FRAME,
    "scrub"=>steps(SCRUB),"collapse"=>steps(SIGNATURE),
    "classes"=>V::Array(FAILURE_CLASSES.iter().map(|&x|V::from(x)).collect())}
}
fn path(v: &V) -> V {
    let name = v
        .text()
        .unwrap_or_default()
        .rsplit(|&c| c == 47 || c == 92)
        .next()
        .unwrap_or_default();
    if name.is_empty() {
        return V::from("[path]");
    }
    let tail = V::Text(name.to_vec()).prefix(48, usize::MAX, usize::MAX);
    let mut out: Vec<u16> = "[path]/".encode_utf16().collect();
    out.extend(tail.text().unwrap_or_default());
    V::Text(out)
}
fn truncate(v: &V, max: &V) -> V {
    let text = v.trim();
    let limit = max.num().unwrap_or(512.);
    let n = text.points();
    let cut = if n as f64 > limit {
        let offset = limit.trunc();
        if offset < 0. {
            n.saturating_sub((-offset) as usize)
        } else {
            offset as usize
        }
    } else {
        n
    };
    text.prefix(cut, usize::MAX, usize::MAX).trim()
}
fn or_null(test: bool, x: &V) -> V {
    if test { x.clone() } else { V::Null }
}
fn or_empty(x: &V) -> V {
    if x.none() { V::from("") } else { x.clone() }
}
fn header(p: &V) -> V {
    if !p.plain() || !p["eventId"].bounded(512) || !p["failureClass"].any(FAILURE_CLASSES) {
        return V::Null;
    }
    record! {"at"=>if p["at"].finite(){p["at"].clone()}else{0.into()},
    "eventId"=>&p["eventId"],"failureClass"=>&p["failureClass"],
    "toolName"=>or_null(p["toolName"].bounded(64),&p["toolName"]),
    "originSessionId"=>or_null(p["originSessionId"].bounded(512),&p["originSessionId"]),
    "turnKey"=>or_null(p["turnKey"].hex(),&p["turnKey"]),
    "exitCode"=>or_null(p["exitCode"].integer().is_some(),&p["exitCode"]),
    "checkId"=>or_null(p["checkId"].bounded(128),&p["checkId"]),
    "checkEventId"=>or_null(p["checkEventId"].hex(),&p["checkEventId"])}
}
fn assemble(x: &V) -> V {
    let p = &x[1];
    let parts = list![
        "failure-capsule",
        or_empty(&p["originSessionId"]),
        or_empty(&p["turnKey"]),
        &p["eventId"],
        or_empty(&p["toolName"]),
        &p["failureClass"],
        or_empty(&x[2])
    ];
    let mut capsule = record! {"format"=>1,"id"=>V::Missing,"eventIdHash"=>&x[3],"at"=>&p["at"],
    "toolName"=>&p["toolName"],"failureClass"=>&p["failureClass"],"exitCode"=>&p["exitCode"],
    "signature"=>&x[2],"command"=>&x[4],"message"=>&x[5],"checkId"=>&p["checkId"]};
    for key in ["originSessionId", "turnKey", "checkEventId"] {
        if !p[key].none() {
            capsule.set(key, &p[key]);
        }
    }
    if x[6].yes() {
        capsule.set("checkProof", &x[7]);
    }
    list![parts, capsule]
}

// Only these two leaves may shrink. Account for JS escaping, including
// lone surrogate escapes. All other fields have already been serialized.
fn json_bytes(v: &V) -> usize {
    let Some(s) = v.text() else { return 4 };
    2 + char::decode_utf16(s.iter().copied())
        .map(|c| match c {
            Err(_) => 6,
            Ok('"' | '\\' | '\t' | '\n' | '\r' | '\u{8}' | '\u{c}') => 2,
            Ok(c) if (c as u32) < 32 => 6,
            Ok(c) => c.len_utf8(),
        })
        .sum::<usize>()
}
fn shrink(x: &V) -> V {
    let Some(base) = x[1].id() else {
        return V::Null;
    };
    let mut message = x[2].clone();
    let mut command = x[3].clone();
    let mut bytes = base
        .saturating_add(json_bytes(&message))
        .saturating_add(json_bytes(&command));
    for text in [&mut message, &mut command] {
        while bytes > 2048 && text.text().is_some() {
            bytes -= json_bytes(text);
            *text = if text.points() <= 16 {
                V::Null
            } else {
                text.prefix(text.points() / 2, usize::MAX, usize::MAX)
            };
            bytes += json_bytes(text);
        }
    }
    if bytes <= 2048 {
        list![message, command]
    } else {
        V::Null
    }
}
fn capsule_valid(p: &V, hazards: &V, proof: &V, bytes: &V) -> bool {
    let follow = &p["followUp"];
    let optional = |key: &str, valid: bool| p[key].missing() || valid;
    let nullable = |key: &str, valid: bool| p[key] == V::Null || valid;
    p.allowed(&[
        "format",
        "id",
        "eventIdHash",
        "at",
        "toolName",
        "failureClass",
        "exitCode",
        "signature",
        "command",
        "message",
        "checkId",
        "followUp",
        "originSessionId",
        "turnKey",
        "checkEventId",
        "checkProof",
    ]) && optional("originSessionId", p["originSessionId"].bounded(512))
        && optional("turnKey", p["turnKey"].hex())
        && optional("checkEventId", p["checkEventId"].hex())
        && optional("checkProof", proof.yes())
        && p["format"].integer() == Some(1)
        && p["id"].hex()
        && p["eventIdHash"].hex()
        && p["at"].finite()
        && nullable("toolName", p["toolName"].bounded(64))
        && p["failureClass"].any(FAILURE_CLASSES)
        && nullable("exitCode", p["exitCode"].integer().is_some())
        && nullable("signature", p["signature"].hex())
        && nullable("checkId", p["checkId"].bounded(128))
        && nullable("command", p["command"].bounded(160) && !hazards[0].yes())
        && nullable("message", p["message"].bounded(512) && !hazards[1].yes())
        && (follow.none()
            || follow.allowed(&["kind", "checkId", "at"])
                && follow["kind"].is("check")
                && follow["checkId"].bounded(128)
                && follow["at"].finite())
        && bytes.id().is_some_and(|n| n <= 2048)
}
fn classify(p: &V) -> V {
    if !p["host"].yes()
        || p["id"].text().is_none()
        || p["signal"].yes()
        || p["cancelled"].yes()
        || p["aborted"].yes()
        || (p["error"].yes() && p["code"].any(&["ABORTED", "ABORTED_BEFORE_DISPATCH"]))
    {
        return V::Null;
    }
    let class = if p["class"].any(FAILURE_CLASSES) {
        p["class"].clone()
    } else if p["timedOut"].yes() || p["timeout"].yes() {
        V::from("tool_timeout")
    } else if p["error"].yes() {
        V::from("tool_error_flag")
    } else if p["exit"].num().is_some_and(|n| n != 0.) {
        V::from("tool_nonzero_exit")
    } else {
        return V::Null;
    };
    if class.is("cancelled") {
        return V::Null;
    }
    let mut command = Vec::new();
    for row in p["args"]
        .items()
        .iter()
        .filter(|a| a[1].any(&["string", "number"]))
        .take(4)
    {
        if !command.is_empty() {
            command.push(32);
        }
        command.extend_from_slice(row[0].text().unwrap_or_default());
        command.push(61);
        command.extend_from_slice(row[2].text().unwrap_or_default());
    }
    record! {"failureClass"=>class,"command"=>if command.is_empty(){V::Null}else{V::Text(command)},
    "useStderr"=>p["stderr"].yes()}
}
pub fn dispatch(words: &[u32]) -> Option<Vec<u32>> {
    let x = wire::decode(words)?;
    let result = match x[0].id()? {
        0 => rules(),
        1 => path(&x[1]),
        2 => truncate(&x[1], &x[2]),
        3 => or_null(x[1].units() > 0 && !x[2].yes(), &x[1]),
        4 => {
            if x[1].units() == 0 {
                V::Null
            } else {
                list![
                    &x[2],
                    if x[3].integer().is_some() {
                        x[3].clone()
                    } else {
                        V::from("")
                    },
                    &x[1]
                ]
            }
        }
        5 => header(&x[1]),
        6 => assemble(&x),
        7 => shrink(&x),
        8 => V::Bool(capsule_valid(&x[1], &x[2], &x[3], &x[4])),
        9 => {
            if x[1].items().contains(&x[2]) {
                V::Null
            } else {
                V::from((x[1].items().len() + 1).saturating_sub(3))
            }
        }
        10 => classify(&x[1]),
        _ => return None,
    };
    wire::encode(&result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn budget_never_truncates_provenance() {
        let t = V::from("😇\"".repeat(200));
        assert_eq!(json_bytes(&t), 1202);
        assert_eq!(json_bytes(&V::Text(vec![0xdc00])), 8);
        let x = shrink(&list![7, 1200, &t, &t]);
        assert!(x[0].none());
        assert!(x[1].units() > 0);
        assert!(shrink(&list![7, 2041, &t, &t]).none());
        assert_eq!(
            path(&V::from("/tmp/a/😸.mjs:2")),
            V::from("[path]/😸.mjs:2")
        );
    }
    #[test]
    fn cancellation_always_wins() {
        let mut p = record! {"host"=>true,"id"=>"x","timedOut"=>true,"error"=>true,"exit"=>2};
        assert!(classify(&p)["failureClass"].is("tool_timeout"));
        p.set("class", "tool_nonzero_exit");
        assert!(classify(&p)["failureClass"].is("tool_nonzero_exit"));
        p.set("aborted", true);
        assert!(classify(&p).none());
    }
}
