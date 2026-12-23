#![forbid(unsafe_code)]
//! Mizan DAG — Pure-Rust (0 external crates) Conflict-Free DAG Scheduler,
//! File-Lock Contention Simulator & Brutally Honest Token Break-Even Gate.
//!
//! The schedule is computed. The token and time figures are a model: every price,
//! retry rate and prefix size below is an assumption, not a measurement.
//! - Cold-start prefix per spawned worker: `--prefix N` (default 3,000). Feed the MEASURED
//!   prefix of your own agents (a Claude Code general-purpose agent measured ~68k).
//! - Naive swarm MAST misalignment retry penalty scales with parallel worker count & file collisions
//! - Single-GPU constraint: local GPU jobs run one at a time
//! - Honesty Gate: emits SINGLE_AGENT_WINS whenever orchestration fails to beat 1 strong agent.

use std::collections::{BTreeMap, BTreeSet};
use std::env;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::time::Instant;

#[derive(Clone, Debug)]
struct Task {
    id: String,
    est_tokens: u64,
    est_secs: f64,
    read_files: Vec<String>,
    write_files: Vec<String>,
    depends_on: Vec<String>,
    non_pii: bool,
    deterministic_local: bool,
    needs_frontier: bool,
    needs_local_gpu: bool,
}

#[derive(Clone, Debug)]
struct Unit {
    id: String,
    provider: String,
    paid_token_factor: f64, // 0.0 for local-0-token / openai-free-mini / ollama-local; 0.35 for flash; 1.0 for frontier
    est_tokens: u64,
    est_secs: f64,
    merged_due_to_lock: bool,
    depends_on_units: BTreeSet<usize>,
}

#[derive(Clone, Debug)]
struct SimStats {
    paid_tokens_p10: u64,
    paid_tokens_p50: u64,
    paid_tokens_p90: u64,
    wall_s_p10: f64,
    wall_s_p50: f64,
    wall_s_p90: f64,
    lock_wait_s_mean: f64,
    retry_rate_pct: f64,
}

// Fast deterministic PRNG (Xorshift64*) — zero dependencies
struct Rng(u64);
impl Rng {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn uniform(&mut self, lo: f64, hi: f64) -> f64 {
        let f = (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64);
        lo + f * (hi - lo)
    }
}

// Strict JSON parser (zero external crates). Anything malformed is an error, because
// a guessed plan is worse than no plan.
#[derive(Clone, Debug)]
enum JVal {
    Str(String),
    Num(f64),
    Bool(bool),
    Arr(Vec<JVal>),
    Obj(BTreeMap<String, JVal>),
    Null,
}

const MAX_DEPTH: usize = 64;

struct Parser<'a> {
    s: &'a str,
    i: usize,
}
impl Parser<'_> {
    fn peek(&self) -> Option<u8> {
        self.s.as_bytes().get(self.i).copied()
    }
    fn skip(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.i += 1;
        }
    }
    fn eat(&mut self, c: u8) -> bool {
        self.skip();
        let hit = self.peek() == Some(c);
        if hit {
            self.i += 1;
        }
        hit
    }
    fn expect(&mut self, c: u8) -> Result<(), String> {
        if self.eat(c) {
            Ok(())
        } else {
            Err(format!("expected '{}' at byte {}", c as char, self.i))
        }
    }
    fn parse_document(&mut self) -> Result<JVal, String> {
        let v = self.parse_val(0)?;
        self.skip();
        if self.i < self.s.len() {
            return Err(format!("unexpected text after the JSON at byte {}", self.i));
        }
        Ok(v)
    }
    fn parse_val(&mut self, depth: usize) -> Result<JVal, String> {
        if depth > MAX_DEPTH {
            return Err(format!("nested deeper than {MAX_DEPTH} levels"));
        }
        self.skip();
        match self.peek() {
            None => Err("unexpected end of input".into()),
            Some(b'"') => Ok(JVal::Str(self.parse_str()?)),
            Some(b'[') => {
                self.i += 1;
                let mut arr = Vec::new();
                if self.eat(b']') {
                    return Ok(JVal::Arr(arr));
                }
                loop {
                    arr.push(self.parse_val(depth + 1)?);
                    if !self.eat(b',') {
                        self.expect(b']')?;
                        return Ok(JVal::Arr(arr));
                    }
                }
            }
            Some(b'{') => {
                self.i += 1;
                let mut map = BTreeMap::new();
                if self.eat(b'}') {
                    return Ok(JVal::Obj(map));
                }
                loop {
                    self.skip();
                    let k = self.parse_str()?;
                    self.expect(b':')?;
                    map.insert(k, self.parse_val(depth + 1)?);
                    if !self.eat(b',') {
                        self.expect(b'}')?;
                        return Ok(JVal::Obj(map));
                    }
                }
            }
            Some(b't') => self.word("true", JVal::Bool(true)),
            Some(b'f') => self.word("false", JVal::Bool(false)),
            Some(b'n') => self.word("null", JVal::Null),
            Some(_) => self.parse_num(),
        }
    }
    fn word(&mut self, w: &str, v: JVal) -> Result<JVal, String> {
        if self.s.as_bytes()[self.i..].starts_with(w.as_bytes()) {
            self.i += w.len();
            Ok(v)
        } else {
            Err(format!("unexpected value at byte {}", self.i))
        }
    }
    fn digits(&mut self) -> usize {
        let start = self.i;
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.i += 1;
        }
        self.i - start
    }
    fn parse_num(&mut self) -> Result<JVal, String> {
        let start = self.i;
        let bad = format!("unexpected value at byte {start}");
        if self.peek() == Some(b'-') {
            self.i += 1;
        }
        let leading_zero = self.peek() == Some(b'0');
        let n = self.digits();
        if n == 0 || (leading_zero && n > 1) {
            return Err(bad);
        }
        if self.peek() == Some(b'.') {
            self.i += 1;
            if self.digits() == 0 {
                return Err(bad);
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.i += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.i += 1;
            }
            if self.digits() == 0 {
                return Err(bad);
            }
        }
        self.s[start..self.i]
            .parse()
            .map(JVal::Num)
            .map_err(|_| bad)
    }
    fn hex4(&mut self) -> Result<u32, String> {
        let h = self
            .s
            .as_bytes()
            .get(self.i..self.i + 4)
            .filter(|h| h.iter().all(u8::is_ascii_hexdigit))
            .and_then(|h| std::str::from_utf8(h).ok())
            .ok_or_else(|| format!("bad \\u escape at byte {}", self.i))?;
        self.i += 4;
        u32::from_str_radix(h, 16).map_err(|e| e.to_string())
    }
    fn parse_str(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') {
            return Err(format!("expected a string at byte {}", self.i));
        }
        self.i += 1;
        let mut out = String::new();
        while let Some(c) = self.s[self.i..].chars().next() {
            self.i += c.len_utf8();
            match c {
                '"' => return Ok(out),
                '\\' => {
                    let esc = self.peek().ok_or("unterminated string")?;
                    self.i += 1;
                    out.push(match esc {
                        b'"' => '"',
                        b'\\' => '\\',
                        b'/' => '/',
                        b'b' => '\u{8}',
                        b'f' => '\u{c}',
                        b'n' => '\n',
                        b'r' => '\r',
                        b't' => '\t',
                        b'u' => {
                            let mut u = self.hex4()?;
                            if (0xD800..0xDC00).contains(&u)
                                && self.s.as_bytes()[self.i..].starts_with(b"\\u")
                            {
                                self.i += 2;
                                let low = self.hex4()?;
                                if !(0xDC00..0xE000).contains(&low) {
                                    return Err("bad surrogate pair in \\u escape".into());
                                }
                                u = 0x10000 + ((u - 0xD800) << 10) + (low - 0xDC00);
                            }
                            char::from_u32(u).ok_or("lone surrogate in \\u escape")?
                        }
                        _ => return Err(format!("bad escape at byte {}", self.i - 2)),
                    });
                }
                c if c < ' ' => return Err("raw control character in a string".into()),
                c => out.push(c),
            }
        }
        Err("unterminated string".into())
    }
}

fn json_str(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if c < ' ' => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

type Fields = BTreeMap<String, JVal>;

fn num(o: &Fields, id: &str, k: &str, default: f64) -> Result<f64, String> {
    match o.get(k) {
        None | Some(JVal::Null) => Ok(default),
        Some(JVal::Num(n)) if (0.0..=1e12).contains(n) => Ok(*n),
        _ => Err(format!("task '{id}': {k} must be a number from 0 to 1e12")),
    }
}
fn flag(o: &Fields, id: &str, k: &str) -> Result<bool, String> {
    match o.get(k) {
        None | Some(JVal::Null) => Ok(false),
        Some(JVal::Bool(b)) => Ok(*b),
        _ => Err(format!("task '{id}': {k} must be true or false")),
    }
}
fn strings(o: &Fields, id: &str, k: &str) -> Result<Vec<String>, String> {
    let bad = || format!("task '{id}': {k} must be a list of strings");
    match o.get(k) {
        None | Some(JVal::Null) => Ok(Vec::new()),
        Some(JVal::Arr(a)) => a
            .iter()
            .map(|v| match v {
                JVal::Str(s) => Ok(s.clone()),
                _ => Err(bad()),
            })
            .collect(),
        _ => Err(bad()),
    }
}

/// One spelling per file, so `src\A.cs` and `./src/a.cs` count as the same file.
/// Case is ignored on every system: a false conflict costs time, a missed one costs work.
/// It is text only: an absolute path does not match a relative one, and globs are not expanded.
fn normalize_path(raw: &str) -> String {
    let p = raw.trim().replace('\\', "/").to_lowercase();
    let mut parts: Vec<&str> = Vec::new();
    for part in p.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|l| *l != "..") => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    let root = if p.starts_with('/') { "/" } else { "" };
    format!("{root}{}", parts.join("/"))
}

fn parse_tasks(raw: &str) -> Result<Vec<Task>, String> {
    let raw = raw.strip_prefix('\u{feff}').unwrap_or(raw); // Windows editors add a BOM
    let arr = match (Parser { s: raw, i: 0 }).parse_document()? {
        JVal::Obj(mut m) => match m.remove("tasks") {
            Some(JVal::Arr(a)) => a,
            _ => return Err("missing 'tasks' array".into()),
        },
        JVal::Arr(a) => a,
        _ => return Err("root must be object or array".into()),
    };
    if arr.is_empty() {
        return Err("no tasks to plan".into());
    }
    let mut tasks = Vec::with_capacity(arr.len());
    let mut seen = BTreeSet::new();
    for (n, item) in arr.iter().enumerate() {
        let JVal::Obj(o) = item else {
            return Err(format!("task {} is not an object", n + 1));
        };
        let id = match o.get("id") {
            Some(JVal::Str(s)) if !s.trim().is_empty() => s.trim().to_string(),
            _ => return Err(format!("task {} needs a text id", n + 1)),
        };
        if !seen.insert(id.to_lowercase()) {
            return Err(format!("duplicate task id '{id}' (ids ignore case)"));
        }
        let paths = |k| -> Result<Vec<String>, String> {
            Ok(strings(o, &id, k)?
                .iter()
                .map(|p| normalize_path(p))
                .collect())
        };
        tasks.push(Task {
            est_tokens: num(o, &id, "est_tokens", 12000.0)? as u64,
            est_secs: num(o, &id, "est_secs", 45.0)?,
            read_files: paths("read_files")?,
            write_files: paths("write_files")?,
            depends_on: strings(o, &id, "depends_on")?
                .iter()
                .map(|d| d.trim().to_lowercase())
                .collect(),
            non_pii: flag(o, &id, "non_pii")?,
            deterministic_local: flag(o, &id, "deterministic_local")?,
            needs_frontier: flag(o, &id, "needs_frontier")?,
            needs_local_gpu: flag(o, &id, "needs_local_gpu")?,
            id,
        });
    }
    Ok(tasks)
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Conflict {
    None,
    /// One reads what the other writes: they need an order, not one worker.
    Order,
    /// Both write one file, or both need the only GPU: one worker does both when it can.
    Merge,
}

fn conflict(a: &Task, b: &Task) -> Conflict {
    let share = |x: &[String], y: &[String]| x.iter().any(|f| y.contains(f));
    if share(&a.write_files, &b.write_files) || (a.needs_local_gpu && b.needs_local_gpu) {
        Conflict::Merge
    } else if share(&a.write_files, &b.read_files) || share(&a.read_files, &b.write_files) {
        Conflict::Order
    } else {
        Conflict::None
    }
}

/// Task indexes in dependency order. Ties keep the input order.
fn dependency_order(tasks: &[Task]) -> Result<Vec<usize>, String> {
    let index: BTreeMap<String, usize> = tasks
        .iter()
        .enumerate()
        .map(|(i, t)| (t.id.to_lowercase(), i))
        .collect();
    let mut waiting = vec![0usize; tasks.len()];
    let mut next = vec![Vec::new(); tasks.len()];
    for (i, t) in tasks.iter().enumerate() {
        for d in t.depends_on.iter().collect::<BTreeSet<_>>() {
            let &from = index
                .get(d)
                .ok_or_else(|| format!("task '{}' depends on unknown task '{d}'", t.id))?;
            next[from].push(i);
            waiting[i] += 1;
        }
    }
    let mut ready: BTreeSet<usize> = (0..tasks.len()).filter(|&i| waiting[i] == 0).collect();
    let mut order = Vec::with_capacity(tasks.len());
    while let Some(i) = ready.pop_first() {
        order.push(i);
        for &j in &next[i] {
            waiting[j] -= 1;
            if waiting[j] == 0 {
                ready.insert(j);
            }
        }
    }
    if order.len() < tasks.len() {
        return Err("Dependency cycle detected in task graph (fail-closed)".into());
    }
    Ok(order)
}

/// True when `to` can be reached from `from` through at least one other group.
/// Merging two such groups would create a cycle.
fn detour(next: &[BTreeSet<usize>], from: usize, to: usize) -> bool {
    let mut seen = vec![false; next.len()];
    let mut stack: Vec<usize> = next[from].iter().copied().filter(|&g| g != to).collect();
    while let Some(g) = stack.pop() {
        if g == to {
            return true;
        }
        if !std::mem::replace(&mut seen[g], true) {
            stack.extend(next[g].iter().copied());
        }
    }
    false
}

fn pick_provider(tasks: &[Task]) -> (String, f64) {
    if tasks.iter().all(|t| t.deterministic_local) {
        return ("local-rust-python-0tok".into(), 0.0);
    }
    if tasks.iter().all(|t| t.needs_local_gpu && !t.needs_frontier) {
        return ("ollama-local-seq".into(), 0.0);
    }
    if tasks.iter().all(|t| t.non_pii && !t.needs_frontier) {
        return ("openai-free-mini-pool".into(), 0.0);
    }
    if tasks.iter().any(|t| t.needs_frontier) {
        return ("lead-frontier-single".into(), 1.0);
    }
    ("antigravity-flash".into(), 0.35)
}

type UnitGraph = (Vec<Unit>, usize, Vec<Vec<usize>>);

/// Every conflict ends in one of two ways: the tasks share a worker, or they get an order.
/// Edges always point forward in dependency order and a merge that would close a loop is
/// skipped, so a plan with valid dependencies always gets a schedule.
fn build_units(input: &[Task]) -> Result<UnitGraph, String> {
    let order = dependency_order(input)?;
    let tasks: Vec<&Task> = order.iter().map(|&i| &input[i]).collect();
    let n = tasks.len();
    let index: BTreeMap<String, usize> = tasks
        .iter()
        .enumerate()
        .map(|(i, t)| (t.id.to_lowercase(), i))
        .collect();

    let mut next: Vec<BTreeSet<usize>> = vec![BTreeSet::new(); n];
    for (i, t) in tasks.iter().enumerate() {
        for d in &t.depends_on {
            next[index[d]].insert(i);
        }
    }
    let mut conflicts = 0usize;
    let mut mergeable = Vec::new();
    for i in 0..n {
        for j in (i + 1)..n {
            let c = conflict(tasks[i], tasks[j]);
            // A direct depends_on already orders the pair (map -> reduce): not a conflict.
            if c == Conflict::None || next[i].contains(&j) {
                continue;
            }
            conflicts += 1;
            next[i].insert(j);
            if c == Conflict::Merge {
                mergeable.push((i, j));
            }
        }
    }

    // group[i] is the first task of i's group; `next` is kept between groups.
    let mut group: Vec<usize> = (0..n).collect();
    // ponytail: rescans the graph per merge, ~6 s for 1,000 tasks on one file. Index it if plans get that big.
    for (i, j) in mergeable {
        let (a, b) = (group[i].min(group[j]), group[i].max(group[j]));
        if a == b || detour(&next, a, b) || detour(&next, b, a) {
            continue;
        }
        let moved = std::mem::take(&mut next[b]);
        next[a].extend(moved);
        for set in next.iter_mut() {
            if set.remove(&b) {
                set.insert(a);
            }
        }
        next[a].remove(&a);
        for g in group.iter_mut().filter(|g| **g == b) {
            *g = a;
        }
    }

    let mut members: BTreeMap<usize, Vec<Task>> = BTreeMap::new();
    for (i, t) in tasks.iter().enumerate() {
        members.entry(group[i]).or_default().push((*t).clone());
    }
    let unit_of: BTreeMap<usize, usize> =
        members.keys().enumerate().map(|(u, &g)| (g, u)).collect();
    let mut units: Vec<Unit> = Vec::new();
    for group_tasks in members.into_values() {
        let (provider, factor) = pick_provider(&group_tasks);
        units.push(Unit {
            id: group_tasks
                .iter()
                .map(|t| t.id.as_str())
                .collect::<Vec<_>>()
                .join("+"),
            provider,
            paid_token_factor: factor,
            est_tokens: group_tasks.iter().map(|t| t.est_tokens).sum(),
            est_secs: group_tasks.iter().map(|t| t.est_secs).sum(),
            merged_due_to_lock: group_tasks.len() > 1,
            depends_on_units: BTreeSet::new(),
        });
    }
    for (g, &u) in &unit_of {
        for to in &next[*g] {
            units[unit_of[to]].depends_on_units.insert(u);
        }
    }

    // Waves: a unit runs in the first wave after everything it waits for.
    let mut done = vec![false; units.len()];
    let mut waves: Vec<Vec<usize>> = Vec::new();
    while done.contains(&false) {
        let wave: Vec<usize> = (0..units.len())
            .filter(|&u| !done[u] && units[u].depends_on_units.iter().all(|&d| done[d]))
            .collect();
        if wave.is_empty() {
            return Err("internal error: units form a cycle".into());
        }
        for &u in &wave {
            done[u] = true;
        }
        waves.push(wave);
    }
    Ok((units, conflicts, waves))
}

/// Estimated wall time run wave by wave, and with each unit started once its own
/// dependencies finish. Both assume enough workers.
fn schedule_secs(units: &[Unit], waves: &[Vec<usize>]) -> (f64, f64) {
    let mut finish = vec![0.0f64; units.len()];
    let mut by_wave = 0.0;
    for wave in waves {
        for &u in wave {
            let start = units[u]
                .depends_on_units
                .iter()
                .map(|&d| finish[d])
                .fold(0.0, f64::max);
            finish[u] = start + units[u].est_secs;
        }
        by_wave += wave.iter().map(|&u| units[u].est_secs).fold(0.0, f64::max);
    }
    (by_wave, finish.into_iter().fold(0.0, f64::max))
}

fn simulate(
    tasks: &[Task],
    units: &[Unit],
    conflicts: usize,
    waves: &[Vec<usize>],
    runs: usize,
    cold_prefix: f64,
) -> (SimStats, SimStats, SimStats) {
    let mut rng = Rng(0x5EED_2026_1207_CAFE);

    let mut run_stats = |mode: u8| -> SimStats {
        let mut toks = Vec::with_capacity(runs);
        let mut secs = Vec::with_capacity(runs);
        let mut lock_sum = 0.0;
        let mut retry_hits = 0usize;

        for _ in 0..runs {
            let jitter = rng.uniform(0.85, 1.20);
            match mode {
                // Mode 0: Single Strong Frontier Agent (1 session, 0 locks, grows context linearly)
                0 => {
                    let mut cum_ctx = cold_prefix;
                    let mut total_t = cold_prefix;
                    let mut total_s = 0.0;
                    let mut had_retry = false;
                    for t in tasks {
                        if t.deterministic_local {
                            total_s += t.est_secs * 0.2;
                            continue;
                        }
                        let retry = rng.uniform(0.0, 1.0) < 0.08;
                        if retry {
                            had_retry = true;
                        }
                        let mult = if retry { 1.45 } else { 1.0 };
                        // Context re-read drag when stacking many tasks in one session
                        let turn_tok = (t.est_tokens as f64 + cum_ctx * 0.18) * mult * jitter;
                        total_t += turn_tok;
                        cum_ctx += t.est_tokens as f64 * 0.25;
                        total_s += t.est_secs * mult * jitter;
                    }
                    if had_retry {
                        retry_hits += 1;
                    }
                    toks.push(total_t as u64);
                    secs.push(total_s);
                }
                // Mode 1: Naive Unpartitioned Swarm (1 worker per task -> cold prefix x N + lock contention + MAST misalignment)
                1 => {
                    let n_workers = tasks.len().max(1);
                    let mast_p = (0.12
                        + 0.07 * (n_workers.saturating_sub(1) as f64)
                        + 0.14 * (conflicts as f64))
                        .min(0.85);
                    let mut total_t = 0.0;
                    let mut max_s = 0.0f64;
                    let mut had_retry = false;
                    let lock_wait = (conflicts as f64) * rng.uniform(12.0, 38.0);
                    lock_sum += lock_wait;
                    for t in tasks {
                        let retry = rng.uniform(0.0, 1.0) < mast_p;
                        if retry {
                            had_retry = true;
                        }
                        let mult = if retry { 1.85 } else { 1.0 };
                        total_t += (cold_prefix + t.est_tokens as f64) * mult * jitter;
                        let s = t.est_secs * mult * jitter;
                        if s > max_s {
                            max_s = s;
                        }
                    }
                    // Orchestrator synthesis overhead
                    total_t += cold_prefix + (n_workers as f64) * 1800.0;
                    if had_retry {
                        retry_hits += 1;
                    }
                    toks.push(total_t as u64);
                    secs.push(max_s + lock_wait + (n_workers as f64) * 4.0);
                }
                // Mode 2: Mizan Conflict-Free Partitioned DAG (0 lock wait, free/local offload, compact <=100w handoff)
                _ => {
                    let mut paid_t = 0.0;
                    let mut total_s = 0.0;
                    let mut had_retry = false;
                    for wave in waves {
                        let mut wave_max_s = 0.0f64;
                        let parallel_k = wave.len();
                        let mast_p =
                            (0.06 + 0.02 * (parallel_k.saturating_sub(1) as f64)).min(0.25);
                        for &u_idx in wave {
                            let u = &units[u_idx];
                            let retry = if u.paid_token_factor == 0.0
                                && u.provider.starts_with("local-rust")
                            {
                                false
                            } else {
                                rng.uniform(0.0, 1.0) < mast_p
                            };
                            if retry {
                                had_retry = true;
                            }
                            let mult = if retry { 1.35 } else { 1.0 };
                            let raw_tok = if u.provider.starts_with("local-rust") {
                                0.0
                            } else {
                                (cold_prefix + u.est_tokens as f64) * mult * jitter
                            };
                            paid_t += raw_tok * u.paid_token_factor;
                            let s = u.est_secs * mult * jitter;
                            if s > wave_max_s {
                                wave_max_s = s;
                            }
                        }
                        // Tiny handoff tax (~250 tokens compact JSON per wave)
                        paid_t += 250.0 * (wave.len() as f64);
                        total_s += wave_max_s;
                    }
                    if had_retry {
                        retry_hits += 1;
                    }
                    toks.push(paid_t as u64);
                    secs.push(total_s);
                }
            }
        }

        toks.sort_unstable();
        secs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        SimStats {
            paid_tokens_p10: toks[runs / 10],
            paid_tokens_p50: toks[runs / 2],
            paid_tokens_p90: toks[(runs * 9) / 10],
            wall_s_p10: (secs[runs / 10] * 10.0).round() / 10.0,
            wall_s_p50: (secs[runs / 2] * 10.0).round() / 10.0,
            wall_s_p90: (secs[(runs * 9) / 10] * 10.0).round() / 10.0,
            lock_wait_s_mean: ((lock_sum / runs as f64) * 10.0).round() / 10.0,
            retry_rate_pct: ((retry_hits as f64 / runs as f64) * 1000.0).round() / 10.0,
        }
    };

    (run_stats(0), run_stats(1), run_stats(2))
}

/// `--paid-factor F`: every LLM unit is really a spawned subagent of the caller (e.g. Claude Code
/// Sonnet), so price it at F instead of the flash/free-pool routing guess. Local 0-tok units stay free.
fn apply_paid_factor(units: &mut [Unit], f: f64) {
    for u in units.iter_mut() {
        if !u.provider.starts_with("local-rust") && !u.provider.starts_with("ollama-local") {
            u.provider = "spawned-subagent".into();
            u.paid_token_factor = f;
        }
    }
}

/// True when the "DAG" is one paid unit, i.e. the same single agent; the DAG mode prices that unit
/// without the single mode's context drag, so comparing them would fake a win.
fn collapsed_to_single(units: &[Unit]) -> bool {
    units.len() == 1 && units[0].paid_token_factor >= 1.0
}

fn decide_verdict(single: &SimStats, dag: &SimStats, collapsed: bool) -> (&'static str, String) {
    if collapsed {
        return ("SINGLE_AGENT_WINS", "Honesty Gate: DAG collapses to 1 paid unit (file conflicts merged every task) = a single agent; run it directly.".into());
    }

    let tok_saving_pct = if single.paid_tokens_p50 > 0 {
        (1.0 - (dag.paid_tokens_p50 as f64 / single.paid_tokens_p50 as f64)) * 100.0
    } else {
        0.0
    };
    let time_saving_pct = if single.wall_s_p50 > 0.0 {
        (1.0 - (dag.wall_s_p50 / single.wall_s_p50)) * 100.0
    } else {
        0.0
    };
    if tok_saving_pct >= 10.0
        || (time_saving_pct >= 20.0 && dag.paid_tokens_p90 <= single.paid_tokens_p90)
    {
        (
            "MIZAN_DAG_WINS",
            format!("Modelled estimate: {:.1}% fewer paid tokens (p50) and {:.1}% less wall-clock (p50) than one frontier agent. No two units in a wave touch the same file.", tok_saving_pct, time_saving_pct),
        )
    } else {
        (
            "SINGLE_AGENT_WINS",
            format!("Honesty Gate (modelled estimate): DAG only shifts tokens {:.1}% / time {:.1}%. Orchestration adds overhead without real gain. Run directly in 1 strong agent!", tok_saving_pct, time_saving_pct),
        )
    }
}

fn main() {
    let t0 = Instant::now();
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage: mizan-dag <tasks.json> [--runs 5000] [--prefix 3000] [--paid-factor 1.0] [--log <telemetry.jsonl>]");
        std::process::exit(2);
    }
    let input_path = &args[1];
    let mut runs = 5000usize;
    let mut log_path: Option<String> = None;
    let mut prefix = 3_000.0f64;
    let mut paid_factor: Option<f64> = None;
    let usage = |msg: String| -> ! {
        eprintln!("{msg}\nUsage: mizan-dag <tasks.json> [--runs 5000] [--prefix 3000] [--paid-factor 1.0] [--log <telemetry.jsonl>]");
        std::process::exit(2);
    };
    let mut rest = args[2..].iter();
    while let Some(a) = rest.next() {
        match a.as_str() {
            "--runs" => match rest.next().and_then(|v| v.parse().ok()) {
                Some(n) if (1..=10_000_000).contains(&n) => runs = n,
                _ => usage("--runs needs a whole number from 1 to 10000000".into()),
            },
            "--prefix" => match rest.next().and_then(|v| v.parse().ok()) {
                Some(n) if (0.0..=1e9).contains(&n) => prefix = n,
                _ => usage("--prefix needs a token count from 0 to 1e9".into()),
            },
            "--paid-factor" => match rest.next().and_then(|v| v.parse().ok()) {
                Some(n) if (0.0..=100.0).contains(&n) => paid_factor = Some(n),
                _ => usage("--paid-factor needs a number from 0 to 100".into()),
            },
            "--log" => match rest.next() {
                Some(v) => log_path = Some(v.clone()),
                None => usage("--log needs a file path".into()),
            },
            other => usage(format!("unknown argument {other}")),
        }
    }

    let raw = fs::read_to_string(input_path).unwrap_or_else(|e| {
        eprintln!("Failed to read {}: {}", input_path, e);
        std::process::exit(1);
    });
    let tasks = parse_tasks(&raw).unwrap_or_else(|e| {
        eprintln!("Invalid task JSON: {}", e);
        std::process::exit(1);
    });
    let (mut units, conflicts, waves) = build_units(&tasks).unwrap_or_else(|e| {
        eprintln!("DAG error: {}", e);
        std::process::exit(1);
    });
    if let Some(f) = paid_factor {
        apply_paid_factor(&mut units, f);
    }
    let (single, naive, dag) = simulate(&tasks, &units, conflicts, &waves, runs, prefix);
    let (verdict, reason) = decide_verdict(&single, &dag, collapsed_to_single(&units));
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;

    let mut wave_json = String::from("[");
    for (wi, w) in waves.iter().enumerate() {
        if wi > 0 {
            wave_json.push(',');
        }
        wave_json.push('[');
        for (ui, &u_idx) in w.iter().enumerate() {
            if ui > 0 {
                wave_json.push(',');
            }
            let u = &units[u_idx];
            let after = u
                .depends_on_units
                .iter()
                .map(|&d| json_str(&units[d].id))
                .collect::<Vec<_>>()
                .join(",");
            wave_json.push_str(&format!(
                "{{\"unit\":{},\"provider\":\"{}\",\"merged_lock\":{},\"est_tokens\":{},\"est_secs\":{:.1},\"after\":[{}]}}",
                json_str(&u.id), u.provider, u.merged_due_to_lock, u.est_tokens, u.est_secs, after
            ));
        }
        wave_json.push(']');
    }
    wave_json.push(']');

    let (by_wave, when_ready) = schedule_secs(&units, &waves);
    let out_json = format!(
        "{{\n  \"engine\": \"mizan-dag (Pure Rust, 0 crates)\",\n  \"runtime_ms\": {:.2},\n  \"monte_carlo_runs\": {},\n  \"spawn_prefix_tokens\": {},\n  \"tasks_in\": {},\n  \"conflict_edges_merged\": {},\n  \"execution_units\": {},\n  \"verdict\": \"{}\",\n  \"reason\": {},\n  \"savings_basis\": \"modelled, not measured: prices and retry rates are fixed assumptions\",\n  \"wave_count\": {},\n  \"schedule\": {{\"by_wave_s\": {:.1}, \"start_when_ready_s\": {:.1}}},\n  \"waves\": {},\n  \"strategies\": {{\n    \"single_frontier\": {{\"paid_tok_p10\":{},\"paid_tok_p50\":{},\"paid_tok_p90\":{},\"wall_s_p10\":{:.1},\"wall_s_p50\":{:.1},\"wall_s_p90\":{:.1},\"lock_wait_s\":{:.1},\"retry_pct\":{:.1}}},\n    \"naive_swarm\": {{\"paid_tok_p10\":{},\"paid_tok_p50\":{},\"paid_tok_p90\":{},\"wall_s_p10\":{:.1},\"wall_s_p50\":{:.1},\"wall_s_p90\":{:.1},\"lock_wait_s\":{:.1},\"retry_pct\":{:.1}}},\n    \"mizan_dag\": {{\"paid_tok_p10\":{},\"paid_tok_p50\":{},\"paid_tok_p90\":{},\"wall_s_p10\":{:.1},\"wall_s_p50\":{:.1},\"wall_s_p90\":{:.1},\"lock_wait_s\":{:.1},\"retry_pct\":{:.1}}}\n  }}\n}}",
        elapsed_ms, runs, prefix, tasks.len(), conflicts, units.len(), verdict, json_str(&reason), waves.len(), by_wave, when_ready, wave_json,
        single.paid_tokens_p10, single.paid_tokens_p50, single.paid_tokens_p90, single.wall_s_p10, single.wall_s_p50, single.wall_s_p90, single.lock_wait_s_mean, single.retry_rate_pct,
        naive.paid_tokens_p10, naive.paid_tokens_p50, naive.paid_tokens_p90, naive.wall_s_p10, naive.wall_s_p50, naive.wall_s_p90, naive.lock_wait_s_mean, naive.retry_rate_pct,
        dag.paid_tokens_p10, dag.paid_tokens_p50, dag.paid_tokens_p90, dag.wall_s_p10, dag.wall_s_p50, dag.wall_s_p90, dag.lock_wait_s_mean, dag.retry_rate_pct,
    );
    println!("{}", out_json);

    if let Some(lp) = log_path {
        let line = format!(
            "{{\"tasks\":{},\"conflicts\":{},\"units\":{},\"verdict\":\"{}\",\"single_p50_tok\":{},\"dag_p50_tok\":{},\"single_p50_s\":{:.1},\"dag_p50_s\":{:.1},\"runtime_ms\":{:.2}}}\n",
            tasks.len(), conflicts, units.len(), verdict, single.paid_tokens_p50, dag.paid_tokens_p50, single.wall_s_p50, dag.wall_s_p50, elapsed_ms
        );
        if let Some(parent) = std::path::Path::new(&lp).parent() {
            let _ = fs::create_dir_all(parent);
        }
        let wrote = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&lp)
            .and_then(|mut f| f.write_all(line.as_bytes()));
        if let Err(e) = wrote {
            eprintln!("Warning: could not write the log {lp}: {e}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_conflicting_file_edits_and_triggers_honesty_gate() {
        let json = r#"{"tasks":[
            {"id":"A","est_tokens":8000,"est_secs":20,"write_files":["server.mjs"],"needs_frontier":true},
            {"id":"B","est_tokens":8000,"est_secs":20,"write_files":["server.mjs"],"needs_frontier":true}
        ]}"#;
        let tasks = parse_tasks(json).unwrap();
        let (units, conflicts, waves) = build_units(&tasks).unwrap();
        assert_eq!(conflicts, 1);
        assert_eq!(units.len(), 1);
        let (single, _naive, dag) = simulate(&tasks, &units, conflicts, &waves, 1000, 3_000.0);
        let (verdict, _) = decide_verdict(&single, &dag, collapsed_to_single(&units));
        assert_eq!(verdict, "SINGLE_AGENT_WINS");
    }

    #[test]
    fn disjoint_free_and_flash_tasks_win_in_dag() {
        let json = r#"{"tasks":[
            {"id":"Research","est_tokens":28000,"est_secs":60,"read_files":["sources.md"],"write_files":["out/research.md"],"non_pii":true},
            {"id":"Draft","est_tokens":32000,"est_secs":75,"read_files":["notes.md"],"write_files":["out/draft.md"],"non_pii":false},
            {"id":"LocalSim","est_tokens":0,"est_secs":2,"read_files":["ledger.jsonl"],"write_files":["bench.json"],"deterministic_local":true}
        ]}"#;
        let tasks = parse_tasks(json).unwrap();
        let (units, conflicts, waves) = build_units(&tasks).unwrap();
        assert_eq!(conflicts, 0);
        assert_eq!(units.len(), 3);
        let (single, _naive, dag) = simulate(&tasks, &units, conflicts, &waves, 2000, 3_000.0);
        let (verdict, _) = decide_verdict(&single, &dag, collapsed_to_single(&units));
        assert_eq!(verdict, "MIZAN_DAG_WINS");
        assert!(dag.paid_tokens_p50 < single.paid_tokens_p50);
    }

    #[test]
    fn measured_subagent_prefix_flips_map_reduce_to_single() {
        // A real run with 4 disjoint ~14k map slices. The measured Claude Code
        // general-purpose prefix ~68k makes 4 spawns lose to 1 agent; a 3k guess said DAG.
        let json = r#"{"tasks":[
            {"id":"W1","est_tokens":14000,"est_secs":60,"read_files":["s1"],"write_files":["o1"],"needs_frontier":true},
            {"id":"W2","est_tokens":14000,"est_secs":60,"read_files":["s2"],"write_files":["o2"],"needs_frontier":true},
            {"id":"W3","est_tokens":14000,"est_secs":60,"read_files":["s3"],"write_files":["o3"],"needs_frontier":true},
            {"id":"W4","est_tokens":14000,"est_secs":60,"read_files":["s4"],"write_files":["o4"],"needs_frontier":true}
        ]}"#;
        let tasks = parse_tasks(json).unwrap();
        let (units, conflicts, waves) = build_units(&tasks).unwrap();
        let (single, _n, dag) = simulate(&tasks, &units, conflicts, &waves, 2000, 68_000.0);
        assert_eq!(
            decide_verdict(&single, &dag, collapsed_to_single(&units)).0,
            "SINGLE_AGENT_WINS"
        );
        assert!(dag.paid_tokens_p50 > single.paid_tokens_p50);
    }

    #[test]
    fn map_reduce_dag_with_measured_prefix_is_single() {
        // A real task file: 4 maps (+9k overhead baked into
        // est_tokens) -> REDUCE reads map outputs. Was MIZAN_DAG_WINS (30%) because the read-after-
        // write merged all 5 into 1 unscored unit; then 13% because maps were priced as flash 0.35.
        let json = r#"[{"id":"MAP_W1","est_tokens":23880,"est_secs":180,"read_files":["slice_W1.md"],"write_files":["map_W1.json"],"depends_on":[],"non_pii":false,"deterministic_local":false,"needs_frontier":false,"needs_local_gpu":false,"roi_value":80},{"id":"MAP_W2","est_tokens":30253,"est_secs":180,"read_files":["slice_W2.md"],"write_files":["map_W2.json"],"depends_on":[],"non_pii":false,"deterministic_local":false,"needs_frontier":false,"needs_local_gpu":false,"roi_value":80},{"id":"MAP_W3","est_tokens":17578,"est_secs":180,"read_files":["slice_W3.md"],"write_files":["map_W3.json"],"depends_on":[],"non_pii":false,"deterministic_local":false,"needs_frontier":false,"needs_local_gpu":false,"roi_value":80},{"id":"MAP_W4","est_tokens":20070,"est_secs":180,"read_files":["slice_W4.md"],"write_files":["map_W4.json"],"depends_on":[],"non_pii":false,"deterministic_local":false,"needs_frontier":false,"needs_local_gpu":false,"roi_value":80},{"id":"REDUCE_REPORT","est_tokens":12000,"est_secs":300,"read_files":["map_W1.json","map_W2.json","map_W3.json","map_W4.json","notes.md"],"write_files":["report.md"],"depends_on":["MAP_W1","MAP_W2","MAP_W3","MAP_W4"],"non_pii":false,"deterministic_local":false,"needs_frontier":true,"needs_local_gpu":false,"roi_value":100}]"#;
        let tasks = parse_tasks(json).unwrap();
        let (mut units, conflicts, waves) = build_units(&tasks).unwrap();
        assert_eq!(
            conflicts, 0,
            "depends_on edge is ordering, not a lock conflict"
        );
        assert_eq!(units.len(), 5);
        assert_eq!(waves.len(), 2);
        apply_paid_factor(&mut units, 1.0);
        let (single, _n, dag) = simulate(&tasks, &units, conflicts, &waves, 5000, 68_410.0);
        assert_eq!(
            decide_verdict(&single, &dag, collapsed_to_single(&units)).0,
            "SINGLE_AGENT_WINS"
        );
        assert!(dag.paid_tokens_p50 > single.paid_tokens_p50);
    }

    #[test]
    fn dag_collapsed_to_one_frontier_unit_never_wins() {
        let json = r#"{"tasks":[
            {"id":"M","est_tokens":20000,"est_secs":60,"write_files":["m.json"]},
            {"id":"R","est_tokens":12000,"est_secs":60,"write_files":["m.json"],"needs_frontier":true}
        ]}"#;
        let tasks = parse_tasks(json).unwrap();
        let (units, conflicts, waves) = build_units(&tasks).unwrap();
        assert_eq!(units.len(), 1); // both write m.json -> one worker
        let (single, _n, dag) = simulate(&tasks, &units, conflicts, &waves, 1000, 68_410.0);
        assert_eq!(
            decide_verdict(&single, &dag, collapsed_to_single(&units)).0,
            "SINGLE_AGENT_WINS"
        );
    }

    #[test]
    fn serializes_two_local_gpu_tasks() {
        let json = r#"{"tasks":[
            {"id":"SecAudit","est_tokens":10000,"est_secs":30,"write_files":["a.md"],"needs_local_gpu":true},
            {"id":"CodeGen","est_tokens":10000,"est_secs":30,"write_files":["b.md"],"needs_local_gpu":true}
        ]}"#;
        let tasks = parse_tasks(json).unwrap();
        let (units, conflicts, _waves) = build_units(&tasks).unwrap();
        assert_eq!(conflicts, 1);
        assert_eq!(units.len(), 1);
        assert_eq!(units[0].provider, "ollama-local-seq");
    }
}
