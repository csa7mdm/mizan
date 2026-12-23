//! Regression tests for scheduling and input bugs found on 2026-12-23.
//! They run the real binary, so they also cover argument handling and output.

use std::path::PathBuf;
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};

static NEXT: AtomicUsize = AtomicUsize::new(0);

fn run_args(json: &str, extra: &[&str]) -> Output {
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    let path: PathBuf =
        std::env::temp_dir().join(format!("mizan-dag-test-{}-{n}.json", std::process::id()));
    std::fs::write(&path, json).unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_mizan-dag"))
        .arg(&path)
        .args(extra)
        .output()
        .unwrap();
    let _ = std::fs::remove_file(&path);
    out
}

fn ok(json: &str) -> String {
    let out = run_args(json, &["--runs", "50"]);
    assert!(
        out.status.success(),
        "expected success: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap()
}

/// Must fail with a clear message, not a crash, and must not print a verdict.
fn rejected(json: &str, extra: &[&str], needle: &str) {
    let out = run_args(json, extra);
    let err = String::from_utf8_lossy(&out.stderr).to_string();
    assert!(!out.status.success(), "accepted bad input: {json}");
    assert!(!err.contains("panicked"), "crashed: {err}");
    assert!(err.contains(needle), "missing {needle:?} in: {err}");
    assert!(!String::from_utf8_lossy(&out.stdout).contains("verdict"));
}

#[test]
fn valid_plan_is_not_rejected_as_a_cycle() {
    // A and C write the same file, but A -> B -> C is a valid order.
    let out = ok(r#"[{"id":"A","write_files":["f"]},
        {"id":"B","write_files":["g"],"depends_on":["A"]},
        {"id":"C","write_files":["f"],"depends_on":["B"]}]"#);
    let at = |id: &str| out.find(&format!("\"unit\":\"{id}\"")).unwrap();
    assert!(at("A") < at("B") && at("B") < at("C"), "{out}");
}

#[test]
fn real_cycle_is_still_rejected() {
    rejected(
        r#"[{"id":"A","depends_on":["B"]},{"id":"B","depends_on":["A"]}]"#,
        &[],
        "cycle",
    );
    rejected(r#"[{"id":"A","depends_on":["A"]}]"#, &[], "cycle");
}

#[test]
fn a_direct_dependency_is_an_order_not_a_conflict() {
    let out = ok(
        r#"[{"id":"second","write_files":["f"],"depends_on":["first"]},
        {"id":"first","write_files":["f"]}]"#,
    );
    assert!(out.contains("\"conflict_edges_merged\": 0"), "{out}");
    assert!(out.contains(r#""after":["first"]"#), "{out}");
}

#[test]
fn prefix_and_paid_factor_are_checked() {
    let t = r#"[{"id":"A"}]"#;
    for bad in [
        ["--prefix", "abc"],
        ["--prefix", "-1"],
        ["--paid-factor", "NaN"],
    ] {
        rejected(t, &bad, bad[0]);
    }
    let out = run_args(t, &["--prefix", "68410", "--paid-factor", "1.0"]);
    let text = String::from_utf8(out.stdout).unwrap();
    assert!(text.contains("\"spawn_prefix_tokens\": 68410"), "{text}");
    assert!(text.contains("SINGLE_AGENT_WINS"), "{text}");
}

#[test]
fn unknown_dependency_and_duplicate_ids_are_errors() {
    rejected(r#"[{"id":"A","depends_on":["GHOST"]}]"#, &[], "ghost");
    rejected(r#"[{"id":"A"},{"id":"a"}]"#, &[], "duplicate");
    rejected(r#"[{"est_tokens":10}]"#, &[], "id");
}

#[test]
fn same_file_written_in_different_styles_is_one_file() {
    for other in [
        "src/a.cs",
        "./src/a.cs",
        "src//a.cs",
        "src/x/../a.cs",
        "SRC/A.cs",
    ] {
        let out = ok(&format!(
            r#"[{{"id":"A","write_files":["src\\a.cs"]}},{{"id":"B","write_files":["{other}"]}}]"#
        ));
        assert!(
            out.contains("\"conflict_edges_merged\": 1"),
            "{other}: {out}"
        );
    }
    let out = ok(r#"[{"id":"A","write_files":["../a.cs"]},{"id":"B","write_files":["a.cs"]}]"#);
    assert!(out.contains("\"conflict_edges_merged\": 0"), "{out}");
}

#[test]
fn broken_input_never_gets_a_verdict() {
    for bad in [
        r#"{"tasks":[{"id":"A" "est_tokens":1}]}"#,
        r#"{"tasks":[{"id":"A"}"#,
        r#"[{"id":"A"}] trailing"#,
        r#"[{"id":"A"},]"#,
        r#"[{"id":"A","non_pii":trap}]"#,
        r#"[{"id":"A","est_secs":1.}]"#,
        r#"[{"id":"A\q"}]"#,
        r#"["A"]"#,
        "",
    ] {
        rejected(bad, &[], "Invalid task JSON");
    }
    rejected(&"[".repeat(200_000), &[], "Invalid task JSON");
    rejected("[]", &[], "no tasks");
    rejected(r#"[{"id":"A","est_tokens":-5}]"#, &[], "est_tokens");
    rejected(r#"[{"id":"A","est_secs":1e999}]"#, &[], "est_secs");
    rejected(r#"[{"id":"A","depends_on":"B"}]"#, &[], "depends_on");
    rejected(r#"[{"id":"A","non_pii":"yes"}]"#, &[], "non_pii");
}

#[test]
fn ids_survive_the_round_trip() {
    let out = ok(r#"[{"id":"fix \"x\" \\ now"},{"id":"مهمة"},{"id":"\u0645\ud83d\ude00"}]"#);
    assert!(out.contains(r#""unit":"fix \"x\" \\ now""#), "{out}");
    assert!(out.contains(r#""unit":"مهمة""#), "{out}");
    assert!(out.contains(r#""unit":"م😀""#), "{out}");
}

#[test]
fn bad_arguments_are_reported_not_guessed() {
    let t = r#"[{"id":"A"}]"#;
    rejected(t, &["--runs", "0"], "--runs");
    rejected(t, &["--runs", "abc"], "--runs");
    rejected(t, &["--runs"], "--runs");
    rejected(t, &["--rusn", "5"], "--rusn");
    assert!(run_args(t, &["--runs", "1"]).status.success());
}

#[test]
fn readers_of_a_written_file_can_run_together() {
    let readers: Vec<String> = (0..8)
        .map(|i| {
            format!(
                r#"{{"id":"R{i}","read_files":["api"],"write_files":["o{i}"],"depends_on":["W"]}}"#
            )
        })
        .collect();
    let out = ok(&format!(
        r#"[{{"id":"W","write_files":["api"]}},{}]"#,
        readers.join(",")
    ));
    assert!(out.contains("\"execution_units\": 9"), "{out}");
    assert!(out.contains("\"wave_count\": 2"), "{out}");
}

#[test]
fn a_reader_without_a_declared_dependency_still_waits_for_the_writer() {
    let out = ok(r#"[{"id":"W","write_files":["api"]},{"id":"R","read_files":["api"]}]"#);
    assert!(out.contains("\"wave_count\": 2"), "{out}");
    assert!(out.contains(r#""after":["W"]"#), "{out}");
}

#[test]
fn reports_time_when_each_unit_starts_as_soon_as_it_can() {
    // Waves: max(10,100) + max(100,10) = 200. Starting when ready: 110.
    let out = ok(r#"[{"id":"A","est_secs":10},{"id":"B","est_secs":100},
        {"id":"C","est_secs":100,"depends_on":["A"]},{"id":"D","est_secs":10,"depends_on":["B"]}]"#);
    assert!(out.contains("\"by_wave_s\": 200.0"), "{out}");
    assert!(out.contains("\"start_when_ready_s\": 110.0"), "{out}");
}

#[test]
fn savings_are_labelled_as_a_model() {
    let out = ok(r#"[{"id":"A","non_pii":true}]"#);
    assert!(
        out.contains("\"savings_basis\": \"modelled, not measured"),
        "{out}"
    );
}
