//! Classify direct verification calls. No process or file access.
use std::collections::BTreeSet;
fn safe(path: &str, glob: bool) -> bool {
    !path.is_empty()
        && path
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_./-".contains(&c) || glob && c == b'*')
        && !path.split('/').any(|s| s == "..")
}
fn basename(s: &str) -> &str {
    s.rsplit('/').next().unwrap_or("")
}
fn normalized(s: &str) -> Option<&str> {
    if s.starts_with('/') || !safe(s, false) {
        return None;
    }
    let s = s.strip_prefix("./").unwrap_or(s);
    (!s.split('/').any(|p| matches!(p, "" | "." | ".."))).then_some(s)
}
fn node_path(s: &str) -> bool {
    if !safe(s, true) {
        return false;
    }
    if !s.contains('*') {
        return true;
    }
    let Some((head, ext)) = basename(s).rsplit_once('.') else {
        return false;
    };
    let Some((pattern, kind)) = head.rsplit_once('.') else {
        return false;
    };
    matches!(ext, "js" | "mjs" | "cjs" | "ts")
        && matches!(kind, "test" | "spec")
        && pattern.starts_with('*')
        && !pattern[1..].contains('*')
}
fn project(s: &str) -> bool {
    if !safe(s, true) {
        return false;
    }
    let Some(stem) = basename(s).strip_suffix(".json") else {
        return false;
    };
    stem == "tsconfig"
        || stem.strip_prefix("tsconfig.").is_some_and(|t| {
            !t.is_empty()
                && t.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        })
}
fn pytest(args: &[&str]) -> bool {
    let mut flags = BTreeSet::new();
    let mut paths = 0;
    for &arg in args {
        if matches!(arg, "-q" | "--quiet" | "--color=no") {
            if !flags.insert(arg) {
                return false;
            }
        } else {
            let Some(p) = normalized(arg) else {
                return false;
            };
            if arg.starts_with('-')
                || !p.ends_with(".py")
                    && p.rsplit_once('.').is_some_and(|(_, ext)| {
                        !ext.is_empty() && ext.bytes().all(|b| b.is_ascii_alphanumeric())
                    })
            {
                return false;
            }
            paths += 1;
        }
    }
    (1..=32).contains(&paths)
}
fn classify(args: &[&str]) -> (u32, u32) {
    let Some((&exe, rest)) = args.split_first() else {
        return (0, 0);
    };
    if !safe(exe, true) {
        return (0, 0);
    }
    let name = basename(exe);
    if let [path] = rest {
        if matches!(name, "python" | "python3" | "python.exe" | "python3.exe")
            && safe(exe, false)
            && safe(path, false)
            && !path.starts_with('/')
            && path.ends_with(".py")
        {
            return (
                4,
                u32::from(path.ends_with("/intake.py") && normalized(path).is_some()),
            );
        }
    }
    let code = match (name, rest) {
        ("node", ["--test", input @ ..]) if input.iter().all(|s| node_path(s)) => 1,
        ("tsc", ["--noEmit", "-p" | "--project", file]) if project(file) => 2,
        ("tsc", ["--noEmit", input @ ..])
            if !input.is_empty()
                && !matches!(input[0], "-p" | "--project")
                && input.iter().all(|s| {
                    safe(s, true)
                        && [".ts", ".tsx", ".mts", ".cts"]
                            .iter()
                            .any(|suffix| s.ends_with(suffix))
                }) =>
        {
            2
        }
        ("pytest", paths) | ("python" | "python3", ["-m", "pytest", paths @ ..])
            if pytest(paths) =>
        {
            3
        }
        _ => 0,
    };
    (code, 0)
}
pub fn command(v: &[u32]) -> Option<Vec<u32>> {
    if v.len() > 4096 || v.iter().any(|&u| u < 32 || u == 127) {
        return Some(vec![0, 0]);
    }
    let text = String::from_utf16_lossy(&v.iter().map(|&u| u as u16).collect::<Vec<_>>());
    let args = text
        .split(|x: char| x == '\u{feff}' || x.is_whitespace() && x != '\u{85}')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    let (kind, receipt) = classify(&args);
    Some(vec![kind, receipt])
}
#[unsafe(no_mangle)]
pub extern "C" fn verification(kind: u32, same: u32, id: u32, exact_args: u32) -> u32 {
    u32::from(match kind {
        0 => false,
        4 => same != 0,
        3 => id == 0 && exact_args != 0,
        _ => id != 0 || exact_args != 0,
    })
}

// The host parses JSON and decodes escaped strings. Only object scopes own
// keys; identical keys in nested or sibling objects are independent.
pub fn unique(v: &[u32]) -> Option<Vec<u32>> {
    let mut stack: Vec<Option<BTreeSet<u32>>> = vec![];
    for &op in v {
        match op {
            0 => stack.push(Some(BTreeSet::new())),
            1 => stack.push(None),
            2 => {
                stack.pop()?;
            }
            k => {
                let Some(Some(set)) = stack.last_mut() else {
                    return Some(vec![0]);
                };
                if !set.insert(k) {
                    return Some(vec![0]);
                }
            }
        }
    }
    Some(vec![stack.is_empty() as u32])
}
pub fn comma(v: &[u32]) -> Option<Vec<u32>> {
    let (mut quoted, mut escaped) = (false, false);
    let mut result = 0;
    for (i, &ch) in v.iter().enumerate() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == 34 {
            quoted = !quoted;
            continue;
        }
        if quoted {
            escaped = ch == 92;
            continue;
        }
        if ch == 44
            && matches!(
                v[i + 1..].iter().find(|&&u| !super::authority::space(u)),
                Some(125 | 93)
            )
        {
            if result != 0 {
                return Some(vec![0]);
            }
            result = i as u32 + 1;
        }
    }
    Some(vec![result])
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn command_boundaries() {
        assert_eq!(classify(&["pytest", "-q", "suite", "-q"]), (0, 0));
        assert_eq!(classify(&["python", "-m", "pytest", "a.py"]), (3, 0));
        assert_eq!(classify(&["python", "./intake.py"]), (4, 1));
        assert_eq!(classify(&["python3", "../intake.py"]), (0, 0));
        assert_eq!(classify(&["node", "--test", "*.spec.mjs"]), (1, 0));
        assert_eq!(
            classify(&["tsc", "--noEmit", "-p", "tsconfig.lib.json"]),
            (2, 0)
        );
        assert_eq!(verification(3, 0, 1, 0), 0);
    }
    #[test]
    fn duplicate_scope() {
        assert_eq!(unique(&[0, 3, 0, 3, 2, 2]).unwrap(), [1]);
        assert_eq!(unique(&[0, 3, 0, 3, 2, 3, 2]).unwrap(), [0]);
        assert_eq!(comma(&[34, 44, 125, 34, 44, 93]).unwrap(), [5]);
        assert_eq!(comma(&[44, 125, 44, 93]).unwrap(), [0])
    }
}
