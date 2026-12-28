//! Settle observations, not promises. The host cannot award a positive
//! example without a current edition, a clean control, and a new session.
//! The decision tuple binds the mutation, label and its reason together.
#[unsafe(no_mangle)]
pub extern "C" fn strategy_event(
    failed: u32,
    enabled: u32,
    receipt: u32,
    settled: u32,
    same: u32,
) -> u32 {
    u32::from(failed != 0 && enabled != 0 && (receipt == 0 || settled != 0 && same != 0))
}
#[unsafe(no_mangle)]
pub extern "C" fn strategy_change(
    matched: u32,
    admitted: u32,
    approved: u32,
    isolated: u32,
    recurrence: u32,
    checker: u32,
) -> u32 {
    if isolated != 0 || admitted == 0 {
        0
    } else if matched != 0 {
        u32::from(approved == 0)
    } else if checker != 0 {
        3
    } else if recurrence != 0 {
        2
    } else {
        0
    }
}
// Query callbacks only once the preceding guard has succeeded. A rejected
// or stale receipt must not call a source or material provider.
#[unsafe(no_mangle)]
pub extern "C" fn probe_step(
    state: u32,
    allowed: u32,
    outcome: i32,
    controls: u32,
    checked: u32,
    receipt_ok: u32,
    answer: u32,
) -> u32 {
    match state {
        0 if allowed == 0 => 1,
        0 if controls > 0 && matches!(outcome, 2 | 3) => 10,
        0 | 10 if outcome != 0 && checked == 0 => 2,
        0 | 10 if receipt_ok == 0 => 3,
        0 | 10 => 11,
        11 if answer == 0 => 4,
        11 => 12,
        12 if answer != 0 => 6,
        _ => 5,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn label_scope(failures: u32, pending: u32, seen: u32, kinds: u32) -> u32 {
    u32::from(failures <= 1 || pending == 0 || (kinds == 1 && seen >= failures))
}
#[unsafe(no_mangle)]
pub extern "C" fn discovery_step(exact: u32, offered: u32, baseline: u32, known: u32) -> u32 {
    if exact == 0 || offered != 0 || baseline != 0 {
        1
    } else if known != 0 {
        2
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn family_room(generation: u32, size: u32) -> u32 {
    if generation >= 2 {
        0
    } else {
        3u32.saturating_sub(size).min(2)
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn family_result(created: u32, total: u32) -> u32 {
    if total == 0 {
        1
    } else if created < total {
        2
    } else {
        0
    }
}

const CHECK: u32 = 1;
const RECUR: u32 = 2;
const NEGATIVE: u32 = 3;
const HIT: u32 = 4;
const MISS: u32 = 5;
const CONTROL: u32 = 6;
// Facts are named, positional booleans. No JS truthiness leaks into the
// verifier. Keep checker failure and recurrence causally distinct.
pub fn decide_signal(v: &[u32]) -> Option<Vec<u32>> {
    let &[
        kind,
        v2,
        approved,
        observing,
        active,
        shadow,
        control,
        exact,
        match_features,
        add,
        baseline,
        recurrence,
        checker,
        offered,
        competing,
        independent,
        repeated,
        no_loss,
        miss_control,
        invalid_pair,
        positives,
        controls,
    ] = v
    else {
        return None;
    };
    if v[1..20].iter().any(|&x| x > 1) {
        return None;
    }
    let useful = add == 1 && baseline == 0;
    let triggered = active == 1 || shadow == 1;
    let accepted = match kind {
        CHECK => checker == 1 && active == 1 && approved == 1,
        RECUR => {
            recurrence == 1
                && exact == 1
                && ((active == 1 && approved == 1)
                    || (shadow == 1 && match_features == 1 && useful && offered == 1))
        }
        NEGATIVE => triggered && competing == 1 && match_features == 1 && useful,
        HIT => {
            shadow == 1
                && exact == 1
                && independent == 1
                && useful
                && match_features == 1
                && observing == 1
        }
        MISS => {
            v2 == 1
                && control == 1
                && exact == 1
                && independent == 1
                && useful
                && match_features == 0
                && miss_control == 1
        }
        CONTROL if invalid_pair != 0 => return Some(vec![0, 0, 0, 0]),
        CONTROL => {
            control == 1
                && competing == 1
                && independent == 1
                && no_loss == 1
                && useful
                && repeated == 0
                && match_features == 0
                && (observing == 1 || approved == 1)
        }
        _ => return None,
    };
    if !accepted {
        return Some(vec![if kind <= NEGATIVE { 1 } else { 2 }, 0, 0, 0]);
    }
    let reason = match kind {
        HIT => {
            if controls >= 2 {
                5
            } else {
                6
            }
        }
        CONTROL => {
            if v2 == 1 && positives >= 3 {
                6
            } else {
                5
            }
        }
        MISS => 0,
        _ => kind,
    };
    // Append a bounded observation. Mutations: isolation, evidence, control,
    // narrowed descendants. Counts change only on the matching observation.
    let mutations = match kind {
        CHECK | RECUR => 1,
        NEGATIVE => 1 + 8 * v2,
        HIT => 2,
        CONTROL => 4,
        _ => 0,
    };
    Some(vec![kind + 2, mutations, reason, 8])
}

#[unsafe(no_mangle)]
pub extern "C" fn work_route(
    present: u32,
    settled: u32,
    paused: u32,
    live: u32,
    usage: u32,
    kind: u32,
) -> u32 {
    if present == 0 {
        return 1;
    }
    if settled != 0 {
        return 2;
    }
    if paused != 0 {
        return 3;
    }
    if live == 0 {
        return 4;
    }
    let op = match kind {
        1 => 5,
        2 => 6,
        3 => 7,
        _ => 8,
    };
    op | if usage == 0 { 16 } else { 0 }
}
#[unsafe(no_mangle)]
pub extern "C" fn work_extract(present: u32, schema: u32, array: u32, rows: u32) -> i32 {
    if present == 0 {
        -1
    } else if schema == 0 {
        -2
    } else if array == 0 {
        -3
    } else {
        rows.min(2) as i32
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn revision_target(
    ambiguous: u32,
    present: u32,
    retired: u32,
    edition: u32,
    digest: u32,
    intent: u32,
) -> u32 {
    if ambiguous != 0 {
        1
    } else if present == 0 || retired != 0 || edition == 0 || digest == 0 || intent == 0 {
        2
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn revision_commit(authorized: u32, replace: u32, saved: u32) -> u32 {
    u32::from(authorized != 0 && (replace == 0 || saved > 0)) | (u32::from(saved > 0) << 1)
}
#[unsafe(no_mangle)]
pub extern "C" fn work_lesson(valid: u32, abstain: u32, reflect: u32) -> u32 {
    if valid == 0 {
        1
    } else if abstain != 0 {
        2
    } else if reflect != 0 {
        3
    } else {
        4
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn revise_edition(parent: u32, history: u32, archive: u32) -> u32 {
    if parent != 0 || history != 0 {
        0
    } else if archive == 0 {
        1
    } else if archive == 1 {
        2
    } else {
        3
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn admit_entry(seen: u32, remaining: i32) -> u32 {
    if seen != 0 {
        1
    } else if remaining <= 0 {
        2
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn instruction_shape(
    evidence: i32,
    chars: i32,
    bytes: i32,
    unsafe_text: u32,
    platitude: u32,
    modern: u32,
    scope: u32,
    duration: u32,
    basis: i32,
    legacy: u32,
) -> u32 {
    if !(4..=200).contains(&evidence) || !(0..=480).contains(&bytes) || unsafe_text != 0 {
        return 1;
    }
    if platitude != 0 {
        return 2;
    }
    if !(8..=240).contains(&chars) {
        return 1;
    }
    if modern == 0 {
        return u32::from(legacy == 0);
    }
    u32::from(duration == 0 || scope == 0 || !(0..=160).contains(&basis))
}
#[unsafe(no_mangle)]
pub extern "C" fn citation_shape(anchor: i32, in_message: u32, app: i32, reason: i32) -> u32 {
    if anchor != -1 && (!(4..=200).contains(&anchor) || in_message == 0) {
        2
    } else {
        u32::from(!(0..=160).contains(&app) || !(0..=160).contains(&reason))
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn scope_kept(global: u32, project: u32, explicit: u32, condition: u32) -> u32 {
    u32::from(global == 0 || project == 0 || explicit != 0 || condition != 0)
}
#[unsafe(no_mangle)]
pub extern "C" fn relevant_ban(quoted: u32, overlap: u32) -> u32 {
    u32::from(quoted != 0 || overlap >= 2)
}
#[unsafe(no_mangle)]
pub extern "C" fn faithful_clause(negative: u32, overlap: u32, reasserted: u32) -> i32 {
    if negative != 0 {
        i32::from(overlap >= 2)
    } else if overlap >= 3 && reasserted != 0 {
        -1
    } else {
        0
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn digest_shape(schema: u32, bytes: i32, invalid: u32, actions: i32) -> u32 {
    u32::from(
        schema == 1 && (0..=480).contains(&bytes) && invalid == 0 && (0..=3).contains(&actions),
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_instruction(
    chars: i32,
    bytes: i32,
    unsafe_text: u32,
    refs: i32,
    valid: u32,
) -> u32 {
    u32::from(
        (8..=240).contains(&chars)
            && (0..=480).contains(&bytes)
            && unsafe_text == 0
            && (1..=6).contains(&refs)
            && valid != 0,
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_route(
    invalid: u32,
    temp: u32,
    kinds: u32,
    correction: u32,
    failure: u32,
) -> i32 {
    if invalid != 0 {
        -1
    } else if temp != 0 {
        -2
    } else if kinds > 1 {
        -3
    } else if failure != 0 {
        3
    } else if correction != 0 {
        1
    } else {
        2
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_source(
    kind: u32,
    exists: u32,
    retired: u32,
    version: u32,
    status: u32,
) -> u32 {
    if kind == 2 && (exists == 0 || retired != 0 || version == 0 || status == 0) {
        4
    } else if exists == 0 {
        1
    } else if retired != 0 {
        2
    } else if version == 0 || status == 0 {
        3
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_day(size: u32, unproven: u32, excluded: u32) -> u32 {
    if size > 1024 {
        0
    } else if unproven != 0 || excluded != 0 {
        1
    } else {
        2
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independent_hit_and_miss_do_not_overlap() {
        for f in 0u32..(1 << 12) {
            let mut flags = [0; 22];
            for n in 0..12 {
                flags[n + 1] = (f >> n) & 1
            }
            flags[15] = 1;
            flags[18] = 1;
            flags[0] = HIT;
            let yes = decide_signal(&flags).unwrap()[0] > 2;
            flags[0] = MISS;
            let no = decide_signal(&flags).unwrap()[0] > 2;
            assert!(!(yes && no));
            if yes || no {
                assert_eq!(flags[7], 1);
                assert_eq!(flags[9], 1);
                assert_eq!(flags[10], 0)
            }
        }
    }
    #[test]
    fn authorization_before_effects() {
        for count in 0..8 {
            assert_eq!(revision_commit(1, 1, count) & 1, u32::from(count > 0));
            assert_eq!(revision_commit(1, 0, count) & 1, 1);
            assert_eq!(revision_commit(0, 1, count) & 1, 0);
            assert_eq!(work_extract(1, 1, 1, count), count.min(2) as i32);
        }
        assert_eq!(work_route(1, 1, 1, 0, 0, 1), 2);
        assert_eq!(work_route(1, 0, 1, 0, 0, 1), 3);
        assert_eq!(work_route(1, 0, 0, 0, 0, 1), 4);
        assert_eq!(work_route(1, 0, 0, 1, 0, 1), 21);
        assert_eq!(revise_edition(0, 0, 2), 3);
        assert_eq!(revise_edition(1, 0, 2), 0);
        assert_eq!(revise_edition(0, 0, 1), 2);
    }
    #[test]
    fn stale_sources_cannot_be_linked() {
        assert_eq!(digest_source(1, 1, 0, 0, 1), 3);
        assert_eq!(digest_source(2, 1, 0, 0, 1), 4);
        assert_eq!(digest_route(0, 0, 2, 1, 1), -3);
        assert_eq!(digest_day(1025, 0, 0), 0);
        assert_eq!(label_scope(2, 1, 1, 1), 0);
        assert_eq!(probe_step(0, 0, 0, 1, 1, 1, 1), 1);
        assert_eq!(probe_step(11, 1, 0, 1, 1, 1, 0), 4);
    }
}

// Replay authorization uses the same requirements for promotion and demotion.
// A selected incumbent may stay in place without accumulating new hits.
#[unsafe(no_mangle)]
pub extern "C" fn cohort_eligible(
    v2: u32,
    scope: u32,
    qualified: u32,
    mode: i32,
    present: u32,
    revision: u32,
) -> u32 {
    u32::from(
        v2 != 0
            && scope != 0
            && qualified != 0
            && matches!(mode, 0 | 1)
            && present != 0
            && revision == 0,
    )
}
#[unsafe(no_mangle)]
pub extern "C" fn round_effect(
    selected: u32,
    approved: u32,
    hits: u32,
    controls: u32,
    passed: u32,
) -> u32 {
    match (selected != 0, approved != 0) {
        (true, true) => 1,
        (true, false) if hits >= 3 && controls >= 2 && passed != 0 => 2,
        (false, true) if controls >= 2 => 3,
        (false, true) => 4,
        _ => 0,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn citation_result(state: i32, has_anchor: u32, ambiguous: u32, prior: u32) -> u32 {
    match state {
        1..=7 => state as u32,
        0 if has_anchor != 0 && ambiguous != 0 => 4,
        0 if has_anchor != 0 && prior != 0 => 8,
        _ => 0,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn current_proof(current: u32, cited: u32, overlap: u32) -> u32 {
    if current == 0 && cited == 0 {
        1
    } else if overlap == 0 {
        2
    } else {
        0
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_binding(
    kind: u32,
    bound: u32,
    same: u32,
    found: u32,
    linked: u32,
    active: u32,
) -> i32 {
    if kind == 1 && bound == 0 {
        return -1;
    }
    if kind != 2 && same == 0 {
        return -2;
    }
    if kind == 3 {
        if found == 0 {
            return -1;
        }
        if linked != 0 {
            return if active != 0 { 2 } else { -3 };
        }
    }
    1
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_faithful(
    kind: u32,
    hash: u32,
    echo: u32,
    scoped: u32,
    scope: u32,
    env: u32,
) -> u32 {
    if hash == 0 {
        1
    } else if kind == 1 && echo == 0 {
        2
    } else if kind == 3 && scoped != 0 && (scope == 0 || env == 0) {
        3
    } else {
        0
    }
}
// A three-stage evidence gate keeps admission calls lazy and in source order.
#[unsafe(no_mangle)]
pub extern "C" fn evidence_step(stage: u32, exists: u32, session: u32, ok: u32) -> u32 {
    match stage {
        0 if exists != 0 && session != 0 => 1,
        1..=3 if ok != 0 => stage + 1,
        _ => 0,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn digest_link(valid: u32, skip: u32, seen: u32, existing: u32) -> i32 {
    if valid == 0 {
        -1
    } else if skip != 0 {
        -2
    } else if seen != 0 {
        0
    } else if existing != 0 {
        1
    } else {
        2
    }
}
#[cfg(test)]
mod gates {
    use super::*;
    #[test]
    fn revalidate_current_evidence() {
        for hits in 0..6 {
            for controls in 0..4 {
                assert_eq!(round_effect(1, 0, hits, controls, 0), 0);
                assert_eq!(
                    round_effect(1, 0, hits, controls, 1) == 2,
                    hits >= 3 && controls >= 2
                );
            }
        }
        assert_eq!(digest_binding(3, 0, 1, 1, 1, 0), -3);
        assert_eq!(digest_binding(1, 0, 0, 1, 1, 0), -1);
        assert_eq!(digest_binding(2, 1, 0, 1, 0, 0), 1);
        assert_eq!(digest_faithful(1, 0, 0, 1, 0, 0), 1);
        assert_eq!(digest_faithful(3, 1, 0, 1, 0, 1), 3);
        assert_eq!(digest_link(0, 1, 1, 1), -1);
        for i in 0..4 {
            assert_eq!(evidence_step(i, 0, 0, 0), 0)
        }
    }
}
