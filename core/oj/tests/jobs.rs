//! Jobs as a person and a program meet them: `oj make` (one kind run once,
//! its plan, its report, a stop), and a served patch whose worker jobs run
//! beside the engine (progress with a word, `cancel <node>`, a node's earlier
//! results, a worker allowed while the patch runs). The worker is a small
//! Python program written here, run confined as any worker is.

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

struct Ran {
    ok: bool,
    code: Option<i32>,
    out: String,
    err: String,
}

/// A worker that makes a small picture. Its prompt says what else it does:
/// `fail` fails, `badword` sends a progress line that is not one,
/// `stubborn` no longer ends on SIGTERM, `slow`
/// waits `pause` seconds in all. It says the size of the picture it was
/// given.
const WORKER: &str = r#"import os, struct, sys, time
def say(line):
    sys.stdout.buffer.write(line.encode() + b"\n"); sys.stdout.buffer.flush()
stdin = sys.stdin.buffer
while True:
    line = stdin.readline()
    if not line:
        break
    inputs = {}
    while True:
        words = stdin.readline().split()
        if words == [b"end"]:
            break
        _, port, kind, size = words
        inputs[port.decode()] = stdin.read(int(size) + 1)[:-1]
    prompt = inputs["prompt"].decode()
    pause, take = float(inputs["pause"]), float(inputs["take"])
    image = inputs["image"]
    given = "no picture" if not image else "a picture of %dx%d" % struct.unpack("<II", image[:8])
    if "fail" in prompt:
        say("fail it was asked to fail"); continue
    if "badword" in prompt:
        say("progress 0.5 two words"); continue
    if "stubborn" in prompt:
        import signal; signal.signal(signal.SIGTERM, signal.SIG_IGN)
    say("progress 0.1 asking")
    time.sleep(pause / 2)
    say("progress 0.5 making")
    time.sleep(pause / 2)
    w, h = 3, 2
    shade = int(take * 40) % 256
    pic = struct.pack("<IIII", w, h, 1, 0) + bytes([shade, 0, 0, 255]) * (w * h)
    said = ("made %s take %g from %s" % (prompt, take, given)).encode()
    out = sys.stdout.buffer
    out.write(b"out picture picture %d\n" % len(pic) + pic + b"\n")
    out.write(b"out said text %d\n" % len(said) + said + b"\n")
    out.write(b"done\n"); out.flush()
"#;

const MANIFEST: &str = "kind test.paint\nclock job\nworker python3 -B -E -s worker.py\n\
sends example\ncosts attempt\n\
in  prompt value text default=\"\"\nin  take   value default=1 min=0 max=1000\n\
in  pause  value default=0.2 min=0 max=60 unit=s\nin  image  value picture\n\
out picture value picture\nout said    value text\n";

/// The same worker as a kind that costs nothing: in a served patch it runs
/// when its inputs change, where `test.paint` waits for a press.
const FREE: &str = "kind test.free\nclock job\nworker python3 -B -E -s worker.py\n\
in  prompt value text default=\"\"\nin  take   value default=1 min=0 max=1000\n\
in  pause  value default=0.2 min=0 max=60 unit=s\nin  image  value picture\n\
out picture value picture\nout said    value text\n";

/// A folder of its own for one test: kinds, grants, kept results.
struct Place {
    dir: PathBuf,
}

impl Place {
    fn new(name: &str) -> Place {
        let dir = std::env::temp_dir().join(format!("oj-jobs-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let kind = dir.join("kinds/test.paint");
        std::fs::create_dir_all(&kind).unwrap();
        std::fs::write(kind.join("kind.oj"), MANIFEST).unwrap();
        std::fs::write(kind.join("worker.py"), WORKER).unwrap();
        std::fs::write(kind.join("README.md"), "A worker for the tests.\n").unwrap();
        let free = dir.join("kinds/test.free");
        std::fs::create_dir_all(&free).unwrap();
        std::fs::write(free.join("kind.oj"), FREE).unwrap();
        std::fs::write(free.join("worker.py"), WORKER).unwrap();
        std::fs::write(free.join("README.md"), "A free worker for the tests.\n").unwrap();
        Place { dir }
    }

    fn path(&self, name: &str) -> String {
        self.dir.join(name).display().to_string()
    }

    fn write(&self, name: &str, text: &str) -> String {
        let file = self.dir.join(name);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, text).unwrap();
        file.display().to_string()
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut run = Command::new(env!("CARGO_BIN_EXE_oj"));
        run.args(args)
            .current_dir(&self.dir)
            .env("OJ_GRANTS", self.path("grants"))
            .env("OJ_STORE", self.path("store"))
            .env("OJ_KINDS", self.path("kinds"))
            .env("OJ_LIVE", self.path("live"))
            .env("TMPDIR", &self.dir);
        run
    }

    fn oj(&self, args: &[&str]) -> Ran {
        let output = self.command(args).output().expect("oj runs");
        Ran {
            ok: output.status.success(),
            code: output.status.code(),
            out: String::from_utf8_lossy(&output.stdout).into_owned(),
            err: String::from_utf8_lossy(&output.stderr).into_owned(),
        }
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// The value of `"key":` in a line of JSON, as written (a string without
/// its quotes).
fn field<'a>(json: &'a str, key: &str) -> &'a str {
    let at = json
        .find(&format!("\"{key}\":"))
        .unwrap_or_else(|| panic!("{key} is not in {json}"));
    let rest = &json[at + key.len() + 3..];
    if let Some(text) = rest.strip_prefix('"') {
        return &text[..text.find('"').unwrap()];
    }
    let end = rest.find([',', '}']).unwrap_or(rest.len());
    &rest[..end]
}

/// How many processes run in `dir`: the workers of the kind in it.
fn workers_in(dir: &Path) -> usize {
    let dir = std::fs::canonicalize(dir).unwrap();
    let Ok(all) = std::fs::read_dir("/proc") else {
        return 0;
    };
    all.flatten()
        .filter(|p| p.file_name().to_string_lossy().parse::<u32>().is_ok())
        .filter(|p| std::fs::read_link(p.path().join("cwd")).is_ok_and(|cwd| cwd == dir))
        .count()
}

fn sha256_hex(bytes: &[u8]) -> String {
    oj::hash::hex(&oj::hash::of(bytes))
}

/// A PNG of `width` by `height` pixels, RGB, stored without compression.
fn png(width: u32, height: u32) -> Vec<u8> {
    let rgba = vec![200u8; (width * height * 4) as usize];
    let file = std::env::temp_dir().join(format!("oj-jobs-png-{}.png", std::process::id()));
    oj::png::write(&file, width, height, &rgba).unwrap();
    let bytes = std::fs::read(&file).unwrap();
    let _ = std::fs::remove_file(&file);
    bytes
}

#[test]
fn make_runs_one_kind_says_its_plan_and_reports_what_came_out() {
    let place = Place::new("make");
    // Before it is allowed: the plan says so, and nothing runs.
    let plan = place.oj(&["make", "test.paint", "prompt=boat", "--plan", "--json"]);
    assert!(plan.ok, "{}", plan.err);
    let job = plan.out.trim();
    for part in [
        r#""plan":true"#,
        r#""node":"make""#,
        r#""kind":"test.paint""#,
        r#""worker":true"#,
        r#""sends":["example"]"#,
        r#""costs":"attempt""#,
        r#""allowed":false"#,
        r#""kept":false"#,
        r#""runs":1"#,
        r#""attempts":1"#,
    ] {
        assert!(job.contains(part), "{part} is not in {job}");
    }
    let refused = place.oj(&["make", "test.paint", "prompt=boat", "--out", "out"]);
    assert!(!refused.ok);
    assert!(
        refused.err.contains("allow it with: oj grant test.paint"),
        "{}",
        refused.err
    );
    assert!(!place.dir.join("out").exists());

    // What a dialog shows, then the yes for exactly that version.
    let shown = place.oj(&["grant", "test.paint", "--show", "--json"]);
    assert!(shown.ok, "{}", shown.err);
    let facts = shown.out.trim();
    assert_eq!(field(facts, "allowed"), "false");
    assert!(facts.contains(r#""sends":["example"],"costs":"attempt""#));
    let version = field(facts, "version").to_string();
    assert_eq!(version, field(job, "version"));
    let wrong = place.oj(&["grant", "test.paint", "--version", &"0".repeat(64)]);
    assert!(!wrong.ok && wrong.err.contains("no longer the version that was shown"));
    assert!(!place
        .oj(&["make", "test.paint", "--plan", "--json"])
        .out
        .contains(r#""allowed":true"#));
    let allowed = place.oj(&["grant", "test.paint", "--version", &version, "--json"]);
    assert!(allowed.ok, "{}", allowed.err);
    assert_eq!(field(allowed.out.trim(), "allowed"), "true");
    // Allowed once: a second yes adds no line.
    assert!(place.oj(&["grant", "test.paint", "--version", &version]).ok);
    let grants = std::fs::read_to_string(place.dir.join("grants")).unwrap_or_default();
    assert_eq!(grants.matches(&version).count(), 1, "{grants}");
    // A kind in the sandbox has nothing to allow, said as JSON too.
    let fill = place.oj(&["grant", "picture.fill", "--show", "--json"]);
    assert_eq!(
        fill.out.trim(),
        r#"{"kind":"picture.fill","worker":false,"written":false,"allowed":true}"#
    );

    // It runs: progress lines as it works, one report at the end.
    let reference = place.dir.join("ref.png");
    std::fs::write(&reference, png(5, 4)).unwrap();
    let image = format!("image=@{}", reference.display());
    let ran = place.oj(&[
        "make",
        "test.paint",
        "prompt=a red boat",
        &image,
        "--out",
        "out",
        "--json",
    ]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    let lines: Vec<&str> = ran.out.lines().collect();
    assert_eq!(
        lines[..4]
            .iter()
            .map(|l| field(l, "event"))
            .collect::<Vec<_>>(),
        ["started", "progress", "progress", "finished"],
        "{}",
        ran.out
    );
    assert_eq!(field(lines[1], "word"), "asking");
    assert_eq!(field(lines[2], "word"), "making");
    let report = lines.last().unwrap();
    assert_eq!(field(report, "status"), "done");
    assert_eq!(field(report, "version"), version);
    assert!(report.contains(r#""status":"ran""#), "{report}");
    assert!(
        report.contains(r#""said":"made a red boat take 1 from a picture of 5x4""#),
        "{report}"
    );
    let picture = place.dir.join("out/picture.png");
    let bytes = std::fs::read(&picture).unwrap();
    assert!(report.contains(&format!(r#""sha256":"{}""#, sha256_hex(&bytes))));
    assert!(report.contains(r#""width":3,"height":2"#), "{report}");
    let (w, h, rgba) = oj::png::read(&bytes).unwrap();
    assert_eq!((w, h, &rgba[..4]), (3, 2, &[40u8, 0, 0, 255][..]));
    assert_eq!(
        std::fs::read_to_string(place.dir.join("out/said.txt")).unwrap(),
        "made a red boat take 1 from a picture of 5x4"
    );

    // The same again: the plan says a kept result answers it, and it does.
    let plan = place.oj(&[
        "make",
        "test.paint",
        "prompt=a red boat",
        &image,
        "--plan",
        "--json",
    ]);
    assert!(plan.out.contains(r#""kept":true"#) && plan.out.contains(r#""runs":0"#));
    let again = place.oj(&[
        "make",
        "test.paint",
        "prompt=a red boat",
        &image,
        "--out",
        "again",
    ]);
    assert!(again.ok, "{}", again.err);
    assert!(
        again.out.contains("make (test.paint): kept"),
        "{}",
        again.out
    );
    assert_eq!(
        std::fs::read(place.dir.join("again/picture.png")).unwrap(),
        bytes
    );

    // Takes: each in a folder of its own, `take` from 1 to N; take 1 is kept.
    let takes = place.oj(&[
        "make",
        "test.paint",
        "prompt=a red boat",
        &image,
        "--out",
        "takes",
        "--takes",
        "2",
        "--json",
    ]);
    assert!(takes.ok, "{}", takes.err);
    let report = takes.out.lines().last().unwrap();
    assert!(report.contains(r#""node":"take1","#) && report.contains(r#""node":"take2","#));
    assert!(report.contains(r#""take":2,"port":"picture""#), "{report}");
    let (_, _, two) =
        oj::png::read(&std::fs::read(place.dir.join("takes/take-2/picture.png")).unwrap()).unwrap();
    assert_eq!(&two[..4], &[80, 0, 0, 255]);
    assert!(place.dir.join("takes/take-1/said.txt").exists());

    // What cannot be asked is refused before anything runs.
    for (args, why) in [
        (
            vec!["nope=1"],
            "has no input 'nope' (it has: prompt, take, pause, image)",
        ),
        (vec!["take=2", "--takes", "2"], "do not set take= as well"),
        (
            vec!["image=boat.png"],
            "give a file with image=@<file> (a PNG or JPEG)",
        ),
        (vec!["pause=soon"], "'pause' takes a number"),
    ] {
        let mut all = vec!["make", "test.paint", "--out", "no"];
        all.extend(args);
        let ran = place.oj(&all);
        assert!(!ran.ok && ran.err.contains(why), "{why}: {}", ran.err);
    }
    let ran = place.oj(&["make", "picture.fill", "--out", "fill", "--takes", "2"]);
    assert!(
        ran.err.contains("has no number input 'take'"),
        "{}",
        ran.err
    );

    // A job that fails: the report still comes, and the exit code says so.
    let failed = place.oj(&[
        "make",
        "test.paint",
        "prompt=fail now",
        "--out",
        "f",
        "--json",
    ]);
    assert_eq!(failed.code, Some(1));
    let report = failed.out.lines().last().unwrap();
    assert_eq!(field(report, "status"), "failed");
    assert!(
        report.contains(r#""reason":"the worker failed: it was asked to fail""#),
        "{report}"
    );
    assert!(
        report.contains(r#""outputs":[]"#),
        "nothing is written: {report}"
    );
    // A worker that says more than a number and a word fails its job.
    let bad = place.oj(&["make", "test.paint", "prompt=badword", "--out", "b"]);
    assert!(
        bad.out
            .contains("a progress line is a number from 0 to 1 and at most one word"),
        "{}",
        bad.out
    );
}

#[test]
fn make_plans_a_kind_made_of_a_patch_exactly_and_runs_nothing_it_did_not_list() {
    let place = Place::new("plan");
    // A workflow: a sandboxed job makes a picture, the worker follows it.
    place.write(
        "kinds/test.flow/kind.oj",
        "kind test.flow\nin prompt value text default=\"\" -> paint.prompt\n\
         in seed value default=1 min=0 max=1000 -> start.seed\n\
         out picture value picture <- paint.picture\nout said value text <- paint.said\n",
    );
    place.write(
        "kinds/test.flow/patch.oj",
        "node start picture.plasma width=6 height=4\nnode paint test.paint\n\
         wire start.picture -> paint.image\n",
    );
    place.write("kinds/test.flow/README.md", "A workflow for the tests.\n");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let plan = place.oj(&[
        "make",
        "test.flow",
        "prompt=hills",
        "seed=3",
        "--plan",
        "--json",
    ]);
    assert!(plan.ok, "{}", plan.err);
    let plan = plan.out.trim().to_string();
    // Both jobs, in the order they run; the second cannot know whether a
    // kept result answers it until the first has made its picture.
    let start = plan.find(r#""node":"make/start""#).expect(&plan);
    let paint = plan.find(r#""node":"make/paint""#).expect(&plan);
    assert!(start < paint, "{plan}");
    assert!(plan[start..paint].contains(r#""worker":false"#));
    assert!(
        plan[start..paint].contains(r#""kept":false,"after":[]"#),
        "{plan}"
    );
    assert!(
        plan[paint..].contains(r#""kept":null,"after":["make/start"]"#),
        "{plan}"
    );
    assert!(plan.contains(r#""runs":2,"attempts":1"#), "{plan}");

    let ran = place.oj(&[
        "make",
        "test.flow",
        "prompt=hills",
        "seed=3",
        "--out",
        "o",
        "--json",
    ]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    let report = ran.out.lines().last().unwrap();
    let jobs: Vec<&str> = report.split(r#"{"node":"#).skip(1).collect();
    assert_eq!(jobs.len(), 2, "{report}");
    assert!(report.contains(r#""said":"made hills take 1 from a picture of 6x4""#));
    // Every job that ran was in the plan.
    for line in ran
        .out
        .lines()
        .filter(|l| l.contains(r#""event":"started""#))
    {
        assert!(plan.contains(&format!(r#""node":"{}""#, field(line, "node"))));
    }
    // Now kept results answer both, and the plan knows it.
    let plan = place.oj(&[
        "make",
        "test.flow",
        "prompt=hills",
        "seed=3",
        "--plan",
        "--json",
    ]);
    assert!(
        plan.out.contains(r#""runs":0,"attempts":0"#),
        "{}",
        plan.out
    );
    assert!(!plan.out.contains(r#""kept":false"#), "{}", plan.out);
}

#[test]
fn make_stopped_with_ctrl_c_ends_its_worker_and_says_stopped() {
    let place = Place::new("ctrlc");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let mut child = place
        .command(&[
            "make",
            "test.paint",
            "prompt=slow",
            "pause=30",
            "--out",
            "o",
            "--json",
        ])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut said = String::new();
    // Once the worker is at work, as a terminal's Ctrl-C would.
    while !said.contains(r#""word":"asking""#) {
        let mut line = String::new();
        assert!(out.read_line(&mut line).unwrap() > 0, "{said}");
        said.push_str(&line);
    }
    let pid = child.id().to_string();
    assert!(Command::new("kill")
        .args(["-INT", &pid])
        .status()
        .unwrap()
        .success());
    let started = Instant::now();
    let mut rest = String::new();
    std::io::Read::read_to_string(&mut out, &mut rest).unwrap();
    let status = child.wait().unwrap();
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "it ended at once"
    );
    assert_eq!(status.code(), Some(130), "{rest}");
    assert!(rest.contains(r#""event":"stopped""#), "{rest}");
    let report = rest.lines().last().unwrap();
    assert_eq!(field(report, "status"), "stopped");
    assert!(report.contains(r#""status":"stopped""#), "{report}");
    assert!(!place.dir.join("o/picture.png").exists());
    // The worker is gone with its job.
    assert_eq!(
        workers_in(&place.dir.join("kinds/test.paint")),
        0,
        "a worker is left"
    );
    // A stopped job's result is not kept: the plan says it runs again.
    let plan = place.oj(&[
        "make",
        "test.paint",
        "prompt=slow",
        "pause=30",
        "--plan",
        "--json",
    ]);
    assert!(plan.out.contains(r#""kept":false"#), "{}", plan.out);
}

/// A served patch, ended when the test ends.
struct Serving {
    child: std::process::Child,
    patch: String,
}

impl Serving {
    fn start(place: &Place, patch: &str) -> Serving {
        let child = place
            .command(&["serve", patch])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let serving = Serving {
            child,
            patch: patch.to_string(),
        };
        until("the engine's socket", || {
            Path::new(&format!("{patch}.sock")).exists()
        });
        // The socket file is there a moment before the engine listens: a
        // connection refused in that moment is asked again, for a second.
        let asked = Instant::now();
        loop {
            match std::os::unix::net::UnixStream::connect(format!("{patch}.sock")) {
                Ok(_) => break,
                Err(_) if asked.elapsed() < Duration::from_secs(1) => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(why) => panic!("the engine does not listen: {why}"),
            }
        }
        serving
    }

    fn tell(&self, place: &Place, line: &str) -> Ran {
        place.oj(&["tell", &self.patch, line])
    }

    /// What the engine says to every client for `seconds`, starting with
    /// the answer to `line`.
    fn listen(&self, place: &Place, line: &str, seconds: f32) -> std::process::Child {
        place
            .command(&["tell", &self.patch, line, "--listen", &seconds.to_string()])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap()
    }
}

impl Drop for Serving {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn until(what: &str, mut done: impl FnMut() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(
            started.elapsed().as_secs() < 60,
            "waited too long for: {what}"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn heard(child: std::process::Child) -> String {
    String::from_utf8_lossy(&child.wait_with_output().unwrap().stdout).into_owned()
}

#[test]
fn a_served_job_runs_beside_the_engine_says_what_it_does_and_can_be_stopped() {
    let place = Place::new("serve");
    let patch = place.write(
        "s.oj",
        "node gen test.paint prompt=\"boat\" pause=0.4\nnode tone ctl.lfo rate=2\n",
    );
    // Not allowed yet: the patch runs, and the node says how to allow it.
    let serving = Serving::start(&place, &patch);
    until("the node said why it waits", || {
        let ran = serving.tell(&place, "cancel gen");
        ran.out.contains("not allowed on this computer yet")
    });
    let listening = serving.listen(&place, "watch gen.busy", 6.0);
    std::thread::sleep(Duration::from_millis(300));
    // Allowed while it runs: taken without a restart. Its kind costs a
    // run, so it waits for a press, and the press runs it.
    assert!(place.oj(&["grant", "test.paint", &patch]).ok);
    until("it waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    let made = serving.tell(&place, "make gen");
    assert!(
        made.ok && made.out.contains("making gen started"),
        "{}",
        made.out
    );
    until("the first picture is there", || {
        serving
            .tell(&place, "results gen")
            .out
            .starts_with("result gen ")
    });
    // The engine kept time while the job ran: it is not held by it.
    let said = heard(listening);
    for part in [
        "allowed test.paint",
        "job gen waiting press",
        "job gen started",
        "value gen.busy 1",
        "job gen progress 0.100 asking",
        "job gen progress 0.500 making",
        "job gen done ran",
        "value gen.busy 0",
    ] {
        assert!(said.contains(part), "{part} is not in {said}");
    }
    let first = serving.tell(&place, "pixels gen.picture 8").out;
    assert!(first.starts_with("pixels gen.picture 3x2 "), "{first}");

    // Another take, stopped half way: the node keeps its picture, busy goes
    // back to 0, everyone hears it, and nothing is kept for it.
    let listening = serving.listen(&place, "watch gen.busy", 6.0);
    std::thread::sleep(Duration::from_millis(300));
    assert!(serving.tell(&place, "set gen.pause 20").ok);
    assert!(serving.tell(&place, "make gen").ok);
    // At work, and long enough for a watcher to have been told busy 1
    // (watched values are told at most 30 times a second).
    until("the job runs", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("running gen 0.100 asking")
    });
    std::thread::sleep(Duration::from_millis(200));
    let stopped = serving.tell(&place, "cancel gen");
    assert!(stopped.ok, "{}", stopped.out);
    assert!(stopped.out.contains("job gen stopped"), "{}", stopped.out);
    let said = heard(listening);
    let stop_at = said.find("job gen stopped").expect(&said);
    assert!(said[stop_at..].contains("value gen.busy 0"), "{said}");
    assert_eq!(serving.tell(&place, "pixels gen.picture 8").out, first);
    assert_eq!(
        serving
            .tell(&place, "results gen")
            .out
            .matches("result gen")
            .count(),
        1
    );
    let again = serving.tell(&place, "cancel gen");
    assert!(!again.ok && again.out.contains("node 'gen' has no job running"));
    // What cannot be stopped says why.
    let lfo = serving.tell(&place, "cancel tone");
    assert!(lfo.out.contains("node 'tone' is not a job"), "{}", lfo.out);
    assert!(serving
        .tell(&place, "cancel nobody")
        .out
        .contains("there is no node 'nobody'"));
    // `cancel` with no node, and `stop` with one, are refused: neither
    // ends the engine, which still answers after each.
    for wrong in ["cancel", "cancel gen tone", "stop gen"] {
        let said = serving.tell(&place, wrong);
        assert!(!said.ok, "{wrong}: {}", said.out);
        assert!(said.out.contains("cancel <node>"), "{wrong}: {}", said.out);
        let jobs = serving.tell(&place, "jobs");
        assert!(jobs.ok, "the engine ended after '{wrong}': {}", jobs.out);
    }

    // Two more takes: each kept beside the patch, newest first, with the
    // inputs each came from.
    assert!(serving.tell(&place, "set gen.pause 0.2").ok);
    assert!(serving.tell(&place, "make gen").ok);
    until("the second take", || {
        serving
            .tell(&place, "results gen")
            .out
            .matches("result gen")
            .count()
            == 2
    });
    assert!(serving.tell(&place, "set gen.take 2").ok);
    assert!(serving.tell(&place, "make gen").ok);
    until("the third take", || {
        serving
            .tell(&place, "results gen")
            .out
            .matches("result gen")
            .count()
            == 3
    });
    let results = serving.tell(&place, "results gen 2").out;
    let lines: Vec<&str> = results.lines().collect();
    assert_eq!(lines.len(), 3, "{results}");
    assert!(lines[0].contains("in.take=2 in.pause=0.2"), "{results}");
    assert!(lines[1].contains("in.take=1 in.pause=0.2"), "{results}");
    assert!(lines[0].contains(r#"in.prompt="boat""#), "{results}");
    assert!(lines[0].contains(r#"out.said="made boat take 2 from no picture""#));
    let hash = lines[0]
        .split("out.picture=picture:")
        .nth(1)
        .unwrap()
        .split(':')
        .next()
        .unwrap()
        .to_string();
    let shown = serving.tell(&place, &format!("pixels {hash} 8")).out;
    assert!(shown.starts_with(&format!("pixels {hash} 3x2 ")), "{shown}");
    // Going back is an ordinary op, and a kept result answers it at once;
    // the history does not grow for it.
    let listening = serving.listen(&place, "watch gen.busy", 3.0);
    std::thread::sleep(Duration::from_millis(300));
    assert!(serving.tell(&place, "set gen.take 1").ok);
    let said = heard(listening);
    assert!(said.contains("job gen done kept"), "{said}");
    assert_eq!(
        serving
            .tell(&place, "results gen")
            .out
            .matches("result gen")
            .count(),
        3
    );
    // The history belongs to the patch: it is there after a restart.
    drop(serving);
    let _ = std::fs::remove_file(format!("{patch}.sock"));
    assert!(place.dir.join("s.oj.results/index").is_file());
    let serving = Serving::start(&place, &patch);
    // News told to every client (the restarted node's job answered from
    // kept results) may come before the answer: only its lines are read.
    let after = serving.tell(&place, "results gen 2").out;
    let after: Vec<&str> = after.lines().filter(|l| l.starts_with("result ")).collect();
    assert_eq!(after, lines[..2], "{after:?}");
    assert!(serving
        .tell(&place, &format!("pixels {hash} 8"))
        .out
        .starts_with("pixels "));
    let unknown = serving.tell(&place, &format!("pixels {} 8", "a".repeat(64)));
    assert!(!unknown.ok && unknown.out.contains("no result of this patch holds"));
}

#[test]
fn a_served_worker_runs_one_job_at_a_time_and_a_waiting_job_can_be_stopped() {
    // Every worker's job waits for a press: both are pressed, one after
    // the other.
    let place = Place::new("queue");
    assert!(place.oj(&["grant", "test.free"]).ok);
    let patch = place.write(
        "q.oj",
        "node one test.free prompt=\"one\" pause=20\nnode two test.free prompt=\"two\" pause=0.2\n",
    );
    let serving = Serving::start(&place, &patch);
    until("both wait for a press", || {
        let jobs = serving.tell(&place, "jobs").out;
        jobs.contains("waiting one press") && jobs.contains("waiting two press")
    });
    let made = serving.tell(&place, "make one").out;
    assert!(made.starts_with("making one started"), "{made}");
    let made = serving.tell(&place, "make two").out;
    assert!(made.starts_with("making two waiting"), "{made}");
    until("one runs and two waits", || {
        let jobs = serving.tell(&place, "jobs").out;
        jobs.contains("running one ") && jobs.contains("waiting two\n")
    });
    let busy = place.oj(&["tell", &patch, "watch", "two.busy"]).out;
    assert!(
        busy.contains("value two.busy 1"),
        "a waiting job is busy: {busy}"
    );
    // The one that runs is stopped: the one that waited runs.
    assert!(serving.tell(&place, "cancel one").ok);
    until("two ran", || {
        serving
            .tell(&place, "results two")
            .out
            .starts_with("result two")
    });
    assert!(serving.tell(&place, "results one").out.trim() == "ok");
    // A waiting job whose inputs go back to those two last ran for waits
    // no more: it leaves the line and two is not busy.
    assert!(serving.tell(&place, "set one.pause 21").ok);
    assert!(serving.tell(&place, "make one").ok);
    until("one runs again", || {
        serving.tell(&place, "jobs").out.contains("running one ")
    });
    // A job that begins to wait says so to everyone, once.
    let listening = serving.listen(&place, "jobs", 2.0);
    std::thread::sleep(Duration::from_millis(300));
    assert!(serving.tell(&place, "set two.pause 0.3").ok);
    let made = serving.tell(&place, "make two").out;
    // The news of the edit just made (`job two waiting press`) may come
    // before the answer on this connection: the answer is its `making`
    // lines, and `ok`.
    let making: Vec<&str> = made.lines().filter(|l| l.starts_with("making ")).collect();
    assert_eq!(making, ["making two waiting"], "{made}");
    assert!(made.ends_with("ok\n"), "{made}");
    until("two waits", || {
        serving.tell(&place, "jobs").out.contains("waiting two")
    });
    let said = heard(listening);
    // The whole line: `job two waiting press`, which the edit above may be
    // told of first, is another wait than the worker's.
    let waits = said.lines().filter(|l| *l == "job two waiting").count();
    assert_eq!(waits, 1, "{said}");
    assert!(!said.contains("job two started"), "{said}");
    assert!(serving.tell(&place, "set two.pause 0.2").ok);
    until("two left the line", || {
        !serving.tell(&place, "jobs").out.contains(" two")
    });
    let busy = place.oj(&["tell", &patch, "watch", "two.busy"]).out;
    assert!(busy.contains("value two.busy 0"), "{busy}");
    assert!(serving.tell(&place, "cancel one").ok);
}

#[test]
fn a_job_inside_a_group_is_named_as_the_canvas_names_it() {
    // The Picture card of `gen` inside the node `box` is `box/gen`: the
    // engine's news, its `jobs` and `cancel` name it the same way.
    let place = Place::new("group");
    place.write(
        "kinds/group.box/kind.oj",
        "kind group.box\nin words value text default=\"\" -> gen.prompt\n",
    );
    place.write("kinds/group.box/patch.oj", "node gen test.free pause=20\n");
    place.write("kinds/group.box/README.md", "A group for the tests.\n");
    let patch = place.write("g.oj", "node box group.box words=\"boat\"\n");
    let serving = Serving::start(&place, &patch);
    // Allowed once the patch runs, so the listener hears the job from its start.
    let listening = serving.listen(&place, "jobs", 6.0);
    std::thread::sleep(Duration::from_millis(300));
    assert!(place.oj(&["grant", "test.free", &patch]).ok);
    until("the job inside waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting box/gen press")
    });
    // Pressed at the group: the press flows on to the job inside.
    let made = serving.tell(&place, "make box").out;
    assert!(made.starts_with("making box/gen started\nok"), "{made}");
    until("the job inside runs", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("running box/gen 0.100 asking")
    });
    std::thread::sleep(Duration::from_millis(200));
    let stopped = serving.tell(&place, "cancel box/gen");
    assert!(stopped.ok, "{}", stopped.out);
    let said = heard(listening);
    for part in [
        "job box/gen started",
        "job box/gen progress 0.100 asking",
        "job box/gen stopped",
    ] {
        assert!(said.contains(part), "{part} is not in {said}");
    }
}

#[test]
fn inputs_that_change_while_a_job_runs_ask_once_and_going_back_asks_nothing() {
    let place = Place::new("back");
    let patch = place.write("s.oj", "node gen test.free prompt=\"boat\" pause=0.1\n");
    assert!(place.oj(&["grant", "test.free", &patch]).ok);
    let serving = Serving::start(&place, &patch);
    let count = |pause: &str| {
        let results = serving.tell(&place, "results gen").out;
        results
            .lines()
            .filter(|l| l.contains(&format!("in.pause={pause} ")))
            .count()
    };
    until("gen waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    assert!(serving.tell(&place, "make gen").ok);
    until("the first picture", || count("0.1") == 1);

    // A long job, then the inputs go back to those of the picture the node
    // shows, and that is pressed: the latest press wins, so the long job
    // is stopped; nothing is asked, busy is 0 again.
    assert!(serving.tell(&place, "set gen.pause 30").ok);
    assert!(serving.tell(&place, "make gen").ok);
    until("the long job runs", || {
        serving.tell(&place, "jobs").out.contains("running gen")
    });
    let listening = serving.listen(&place, "watch gen.busy", 2.0);
    std::thread::sleep(Duration::from_millis(300));
    let back = say_all(&patch, &["set gen.pause 0.1", "make gen"]);
    assert!(back.contains("making gen done"), "{back}");
    let said = heard(listening);
    assert!(said.contains("job gen stopped"), "{said}");
    let last = said.lines().rfind(|l| l.starts_with("value gen.busy"));
    assert_eq!(last, Some("value gen.busy 0"), "{said}");
    assert!(!serving.tell(&place, "jobs").out.contains("gen"));
    assert_eq!(count("0.1"), 1);

    // Moved on while a job runs, then pressed where it came to rest: the
    // job for that runs, and none for a value it only passed through.
    assert!(serving.tell(&place, "set gen.pause 30").ok);
    assert!(serving.tell(&place, "make gen").ok);
    until("the long job runs again", || {
        serving.tell(&place, "jobs").out.contains("running gen")
    });
    for pause in ["0.25", "0.2"] {
        assert!(serving.tell(&place, &format!("set gen.pause {pause}")).ok);
    }
    assert!(serving.tell(&place, "make gen").ok);
    until("the job for 0.2", || count("0.2") == 1);
    assert_eq!(count("0.25"), 0);
    assert_eq!(count("30"), 0);
}

#[test]
fn make_runs_no_job_after_one_that_failed_and_fails_when_a_file_cannot_be_written() {
    let place = Place::new("chain");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    // Two paid jobs in a row: the first fails, the second is not run.
    place.write(
        "kinds/test.chain/kind.oj",
        "kind test.chain\nin prompt value text default=\"\" -> one.prompt\n\
         out picture value picture <- two.picture\n",
    );
    place.write(
        "kinds/test.chain/patch.oj",
        "node one test.paint pause=0\nnode two test.paint prompt=\"second\" pause=0\n\
         wire one.picture -> two.image\n",
    );
    place.write("kinds/test.chain/README.md", "Two jobs in a row.\n");
    let ran = place.oj(&["make", "test.chain", "prompt=fail", "--out", "c", "--json"]);
    assert_eq!(ran.code, Some(1), "{}", ran.out);
    assert!(
        ran.out.contains(r#""event":"failed","node":"make/one""#),
        "{}",
        ran.out
    );
    assert!(
        !ran.out.contains(r#""event":"started","node":"make/two""#),
        "{}",
        ran.out
    );
    let report = ran.out.lines().last().unwrap();
    assert!(report.contains(r#""node":"make/two","#), "{report}");
    let two = &report[report.find(r#""node":"make/two""#).unwrap()..];
    assert!(two.contains(r#""status":"not run""#), "{report}");

    // A file that cannot be written fails the make, report and all.
    std::fs::create_dir_all(place.dir.join("w/picture.png")).unwrap();
    let ran = place.oj(&[
        "make",
        "test.paint",
        "prompt=x",
        "pause=0",
        "--out",
        "w",
        "--json",
    ]);
    assert_eq!(ran.code, Some(1), "{}", ran.out);
    let report = ran.out.lines().last().unwrap();
    assert_eq!(field(report, "status"), "failed", "{report}");
    assert!(report.contains("picture.png"), "{report}");
}

#[test]
fn make_keeps_each_value_to_one_constant_and_writes_only_its_own_files() {
    let place = Place::new("values");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    // A value cannot add a line to the patch, given or from a file.
    let injected = "0.1\nnode extra test.paint";
    let ran = place.oj(&[
        "make",
        "test.paint",
        &format!("pause={injected}"),
        "--plan",
        "--json",
    ]);
    assert!(
        !ran.ok && ran.out.contains(r#""status":"refused""#),
        "{}",
        ran.out
    );
    place.write("num.txt", injected);
    let ran = place.oj(&["make", "test.paint", "pause=@num.txt", "--plan", "--json"]);
    assert!(!ran.ok && ran.out.contains("takes a number"), "{}", ran.out);
    place.write("num.txt", "0.25\n");
    let ran = place.oj(&["make", "test.paint", "pause=@num.txt", "--plan", "--json"]);
    assert!(
        ran.ok && ran.out.contains(r#""runs":1"#),
        "{} {}",
        ran.out,
        ran.err
    );
    // `@@` is a text that starts with `@`.
    let ran = place.oj(&[
        "make",
        "test.paint",
        "prompt=@@everyone",
        "pause=0",
        "--out",
        "a",
    ]);
    assert!(ran.ok, "{}", ran.err);
    let said = std::fs::read_to_string(place.dir.join("a/said.txt")).unwrap();
    assert!(said.starts_with("made @everyone take"), "{said}");

    // A link where a file goes is replaced, not written through.
    let precious = place.write("precious.txt", "mine");
    std::fs::create_dir_all(place.dir.join("o")).unwrap();
    std::os::unix::fs::symlink(&precious, place.dir.join("o/said.txt")).unwrap();
    assert!(
        place
            .oj(&["make", "test.paint", "prompt=x", "pause=0", "--out", "o"])
            .ok
    );
    assert_eq!(std::fs::read_to_string(&precious).unwrap(), "mine");
    assert!(std::fs::read_to_string(place.dir.join("o/said.txt"))
        .unwrap()
        .starts_with("made x"));
    // A run that fails leaves nothing of an earlier run under its names.
    assert!(place.dir.join("o/picture.png").exists());
    let ran = place.oj(&["make", "test.paint", "prompt=fail", "--out", "o"]);
    assert_eq!(ran.code, Some(1));
    assert!(!place.dir.join("o/picture.png").exists());
    assert!(!place.dir.join("o/said.txt").exists());
    let left: Vec<_> = std::fs::read_dir(place.dir.join("o")).unwrap().collect();
    assert!(left.is_empty(), "{left:?}");

    // Usage errors with --json still say a report.
    let ran = place.oj(&["make", "test.paint", "--out", "--json"]);
    assert!(
        !ran.ok && ran.out.contains(r#""status":"refused""#),
        "{}",
        ran.out
    );
    let ran = place.oj(&["make", "test.paint", "--takes", "x", "--json"]);
    assert!(
        !ran.ok && ran.out.contains(r#""status":"refused""#),
        "{}",
        ran.out
    );
}

#[test]
fn a_second_ctrl_c_kills_a_worker_that_does_not_stop_and_says_stopped() {
    let place = Place::new("ctrlc2");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let mut child = place
        .command(&[
            "make",
            "test.paint",
            "prompt=stubborn",
            "pause=30",
            "--out",
            "o",
            "--json",
        ])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut said = String::new();
    while !said.contains(r#""word":"asking""#) {
        let mut line = String::new();
        assert!(out.read_line(&mut line).unwrap() > 0, "{said}");
        said.push_str(&line);
    }
    let pid = child.id().to_string();
    for _ in 0..2 {
        assert!(Command::new("kill")
            .args(["-INT", &pid])
            .status()
            .unwrap()
            .success());
        std::thread::sleep(Duration::from_millis(300));
    }
    let mut rest = String::new();
    std::io::Read::read_to_string(&mut out, &mut rest).unwrap();
    assert_eq!(child.wait().unwrap().code(), Some(130), "{rest}");
    let report = rest.lines().last().unwrap_or_default();
    assert_eq!(field(report, "status"), "stopped", "{rest}");
    let until = Instant::now() + Duration::from_secs(2);
    while workers_in(&place.dir.join("kinds/test.paint")) > 0 && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(
        workers_in(&place.dir.join("kinds/test.paint")),
        0,
        "a worker is left"
    );
}

/// A sandboxed kind that is not a job and fails each time it runs, as
/// `how` says: `trap` (it panics), `time` (it runs for too long) or
/// `memory` (it asks for more than its kind may use).
fn failing_kind(place: &Place, how: &str) -> String {
    let id = format!("test.{how}");
    let (manifest, source) = match how {
        "trap" => (
            "out n value\n",
            "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    let at = p.frames as usize + 1;\n    let _ = [0u8; 1][at];\n    p.set(OUT_N, 1.0);\n}\n",
        ),
        "time" => (
            "out n value\n",
            "pub struct State { n: u32 }\npub fn process(s: &mut State, p: &Ports) {\n    for i in 0..4_000_000_000u32 {\n        s.n = s.n.wrapping_mul(31).wrapping_add(i) ^ (s.n >> 3);\n    }\n    p.set(OUT_N, 1.0);\n}\n",
        ),
        _ => (
            "limit memory 2\nout n value\nout picture value picture\n",
            "pub struct State;\npub fn process(_: &mut State, p: &Ports) {\n    p.new_picture(OUT_PICTURE, 1024, 512);\n    p.set(OUT_N, 1.0);\n}\n",
        ),
    };
    place.write(
        &format!("kinds/{id}/kind.oj"),
        &format!("kind {id}\n{manifest}"),
    );
    place.write(&format!("kinds/{id}/kind.rs"), source);
    place.write(&format!("kinds/{id}/README.md"), "Fails each time.\n");
    id
}

#[test]
fn make_fails_and_writes_nothing_when_a_node_that_is_not_a_job_fails() {
    let place = Place::new("silenced");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    // On its own: a trap, a run too long, too much memory.
    for how in ["trap", "time", "memory"] {
        let id = failing_kind(&place, how);
        let ran = place.oj(&["make", &id, "--out", how, "--json"]);
        assert_eq!(ran.code, Some(1), "{how}: {} {}", ran.out, ran.err);
        let report = ran.out.lines().last().unwrap();
        assert_eq!(field(report, "status"), "failed", "{report}");
        assert!(report.contains("node 'make' was silenced"), "{report}");
        assert!(report.contains(r#""outputs":[]"#), "{report}");
        let left = std::fs::read_dir(place.dir.join(how)).map_or(0, |d| d.count());
        assert_eq!(left, 0, "{how}: a file was written");
    }
    // Upstream of a paid job: the job does not run.
    failing_kind(&place, "trap");
    place.write(
        "kinds/test.after/kind.oj",
        "kind test.after\nout picture value picture <- paint.picture\n",
    );
    place.write(
        "kinds/test.after/patch.oj",
        "node bad test.trap\nnode paint test.paint prompt=\"x\"\nwire bad.n -> paint.pause\n",
    );
    place.write("kinds/test.after/README.md", "A job after a trap.\n");
    let ran = place.oj(&["make", "test.after", "--out", "a", "--json"]);
    assert_eq!(ran.code, Some(1), "{} {}", ran.out, ran.err);
    assert!(
        !ran.out.contains(r#""event":"started""#),
        "the paid job ran: {}",
        ran.out
    );
    let report = ran.out.lines().last().unwrap();
    assert_eq!(field(report, "status"), "failed", "{report}");
    assert!(report.contains("node 'make/bad' was silenced"), "{report}");
    let paint = &report[report.find(r#""node":"make/paint""#).expect(report)..];
    assert_eq!(field(paint, "status"), "not run", "{report}");
    assert!(report.contains(r#""outputs":[]"#), "{report}");
    assert!(!place.dir.join("a/picture.png").exists());
    // Without --json, the same: a failure, said.
    let ran = place.oj(&["make", "test.after", "--out", "a"]);
    assert_eq!(ran.code, Some(1), "{} {}", ran.out, ran.err);
    assert!(ran.out.contains("make/bad"), "{}", ran.out);
    // The plan says so too, and counts no run of the job after it.
    let plan = place.oj(&["make", "test.after", "--plan", "--json"]);
    assert_eq!(plan.code, Some(1), "{} {}", plan.out, plan.err);
    assert!(
        plan.out.contains("node 'make/bad' was silenced"),
        "{}",
        plan.out
    );
    assert!(
        plan.out.contains(r#""runs":0,"attempts":0"#),
        "{}",
        plan.out
    );
}

#[test]
fn make_clears_only_the_files_it_writes() {
    let place = Place::new("clears");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    // Files under the names of the job's own ports that `oj make` never
    // writes (`busy`, `progress`) or not with these endings.
    let others = [
        "busy.txt",
        "progress.txt",
        "picture.txt",
        "said.png",
        "said.bin",
    ];
    for name in others {
        place.write(&format!("o/{name}"), "theirs");
    }
    let ran = place.oj(&["make", "test.paint", "prompt=x", "pause=0", "--out", "o"]);
    assert!(ran.ok, "{} {}", ran.out, ran.err);
    assert!(place.dir.join("o/picture.png").exists());
    let ran = place.oj(&["make", "test.paint", "prompt=fail", "--out", "o"]);
    assert_eq!(ran.code, Some(1), "{}", ran.out);
    assert!(!place.dir.join("o/picture.png").exists());
    for name in others {
        let left = std::fs::read_to_string(place.dir.join("o").join(name));
        assert_eq!(left.ok().as_deref(), Some("theirs"), "{name} was removed");
    }
}

/// A JPEG of 32 by 16 pixels from `oj/tests/pictures`: red and green over
/// blue and white.
fn photo(name: &str) -> Vec<u8> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/pictures");
    std::fs::read(dir.join(name)).unwrap()
}

/// The JPEG with EXIF data saying it is to be turned (6: a quarter
/// clockwise, 8: anticlockwise), as a phone writes it.
fn turned(jpeg: &[u8], orientation: u8) -> Vec<u8> {
    let mut tiff = b"II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0".to_vec();
    tiff.extend_from_slice(&[orientation, 0, 0, 0, 0, 0, 0, 0]);
    let mut out = jpeg[..2].to_vec();
    out.extend_from_slice(&[0xff, 0xe1]);
    out.extend_from_slice(&((2 + 6 + tiff.len()) as u16).to_be_bytes());
    out.extend_from_slice(b"Exif\0\0");
    out.extend_from_slice(&tiff);
    out.extend_from_slice(&jpeg[2..]);
    out
}

/// Keep `bytes` beside the patch `name`, as `oj blob add` or a page's
/// `keep` does. Returns their hash.
fn keep_beside(place: &Place, name: &str, bytes: &[u8]) -> String {
    let hex = sha256_hex(bytes);
    let dir = place.dir.join(format!("{name}.blobs"));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(&hex), bytes).unwrap();
    hex
}

#[test]
fn make_reads_a_photo_upright_for_picture_file_and_for_a_generators_image() {
    let place = Place::new("photo-make");
    std::fs::write(place.dir.join("photo.jpg"), photo("baseline.jpg")).unwrap();
    std::fs::write(
        place.dir.join("turned.jpg"),
        turned(&photo("progressive.jpg"), 6),
    )
    .unwrap();
    let made = place.oj(&[
        "make",
        "picture.file",
        "file=@photo.jpg",
        "--out",
        "one",
        "--json",
    ]);
    assert!(made.ok, "{}{}", made.out, made.err);
    let report = made.out.lines().last().unwrap();
    assert!(
        report.contains(r#""port":"picture","type":"picture""#),
        "{report}"
    );
    assert_eq!(field(report, "width"), "32");
    let said = std::fs::read_to_string(place.dir.join("one/said.txt")).unwrap();
    assert_eq!(said, "JPEG 32x16");
    let png = std::fs::read(place.dir.join("one/picture.png")).unwrap();
    assert_eq!(oj::png::size(&png), Some((32, 16)));
    // A photo a phone took on its side stands upright.
    let made = place.oj(&["make", "picture.file", "file=@turned.jpg", "--out", "two"]);
    assert!(made.ok, "{}", made.err);
    let png = std::fs::read(place.dir.join("two/picture.png")).unwrap();
    assert_eq!(oj::png::size(&png), Some((16, 32)));
    let said = std::fs::read_to_string(place.dir.join("two/said.txt")).unwrap();
    assert_eq!(said, "JPEG 32x16, turned upright (EXIF 6)");
    // A generator takes the photo as its reference in one step.
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let made = place.oj(&[
        "make",
        "test.paint",
        "prompt=boat",
        "pause=0",
        "image=@turned.jpg",
        "--out",
        "gen",
    ]);
    assert!(made.ok, "{}", made.err);
    let said = std::fs::read_to_string(place.dir.join("gen/said.txt")).unwrap();
    assert_eq!(said, "made boat take 1 from a picture of 16x32");
    // A file that is not a picture: one line, and nothing runs after it.
    std::fs::write(place.dir.join("bad.jpg"), b"\xff\xd8\xff not a photo").unwrap();
    let refused = place.oj(&[
        "make",
        "test.paint",
        "prompt=boat",
        "image=@bad.jpg",
        "--out",
        "x",
    ]);
    assert!(!refused.ok);
    assert!(
        refused.err.contains("bad.jpg: this JPEG is damaged"),
        "{}",
        refused.err
    );
    let failed = place.oj(&[
        "make",
        "picture.file",
        "file=@bad.jpg",
        "--out",
        "bad",
        "--json",
    ]);
    assert!(!failed.ok);
    let report = failed.out.lines().last().unwrap();
    assert!(
        report.contains("node 'make' cannot read its file: this JPEG is damaged"),
        "{report}"
    );
    assert!(!place.dir.join("bad/picture.png").exists());
}

#[test]
fn a_photo_kept_beside_the_patch_is_a_reference_and_every_take_can_be_brought_back_for_free() {
    let place = Place::new("photo-serve");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let patch = place.write(
        "p.oj",
        "node photo picture.file\nnode gen test.paint prompt=\"boat\" pause=0.2\n\
         wire photo.picture -> gen.image\n",
    );
    // The photo kept beside the patch and set, as for a sample.
    std::fs::write(place.dir.join("photo.jpg"), photo("baseline.jpg")).unwrap();
    let added = place.oj(&["blob", "add", &patch, "photo.jpg", "photo.file"]);
    assert!(added.ok, "{}", added.err);
    let first = sha256_hex(&photo("baseline.jpg"));
    assert!(place.dir.join(format!("p.oj.blobs/{first}")).is_file());
    assert!(std::fs::read_to_string(&patch)
        .unwrap()
        .contains(&format!("blob:{first}")));
    let serving = Serving::start(&place, &patch);
    let count = |serving: &Serving| {
        let out = serving.tell(&place, "results gen 64").out;
        out.lines().filter(|l| l.starts_with("result gen ")).count()
    };
    // Pressed while the photo may still be read: the press is for the
    // inputs the node has once it is.
    let made = serving.tell(&place, "make gen");
    assert!(made.out.contains("making gen started"), "{}", made.out);
    until("the first take", || count(&serving) == 1);
    // The job waited for the photo: it ran once, with it.
    std::thread::sleep(Duration::from_millis(500));
    let results = serving.tell(&place, "results gen").out;
    assert_eq!(count(&serving), 1, "{results}");
    assert!(
        results.contains(r#"out.said="made boat take 1 from a picture of 32x16""#),
        "{results}"
    );
    assert!(
        results.contains(&format!(" via.image=photo.file:blob:{first}")),
        "{results}"
    );
    assert!(results.contains(" in.image=picture:"), "{results}");
    let said = serving.tell(&place, "watch photo.said").out;
    assert!(said.contains(r#"value photo.said "JPEG 32x16""#), "{said}");

    // Another photo, taken on its side: a second take, from it upright.
    let second = keep_beside(&place, "p.oj", &turned(&photo("progressive.jpg"), 8));
    assert!(
        serving
            .tell(&place, &format!("set photo.file blob:{second}:side.jpg"))
            .ok
    );
    // Another photo upstream runs nothing by itself.
    until("it waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    assert_eq!(count(&serving), 1);
    assert!(serving.tell(&place, "make gen").ok);
    until("the second take", || count(&serving) == 2);
    let newest = serving.tell(&place, "results gen 1").out;
    assert!(newest.contains("from a picture of 16x32"), "{newest}");
    assert!(
        newest.contains(&format!(" via.image=photo.file:blob:{second}")),
        "{newest}"
    );

    // Going back to the first photo is an ordinary op, and costs nothing:
    // the kept result answers it, and no job starts.
    let listening = serving.listen(&place, "watch gen.busy", 2.0);
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        serving
            .tell(&place, &format!("set photo.file blob:{first}:photo.jpg"))
            .ok
    );
    let heard_back = heard(listening);
    assert!(heard_back.contains("job gen done kept"), "{heard_back}");
    assert!(!heard_back.contains("job gen started"), "{heard_back}");
    assert_eq!(count(&serving), 2);

    // A take kept as a blob beside the patch, and shown by the photo node:
    // the same pixels, and the generator follows it.
    let hash = newest
        .split("out.picture=picture:")
        .nth(1)
        .unwrap()
        .split(':')
        .next()
        .unwrap()
        .to_string();
    let listening = serving.listen(&place, &format!("results keep {hash}"), 2.0);
    let kept = heard(listening);
    assert!(kept.contains(&format!("keeping {hash}")), "{kept}");
    let line = kept
        .lines()
        .find(|l| l.starts_with("kept ") && l.ends_with(&hash))
        .unwrap_or_else(|| panic!("{kept}"));
    let blob = line.split(' ').nth(1).unwrap().to_string();
    let png = std::fs::read(place.dir.join(format!("p.oj.blobs/{blob}"))).unwrap();
    assert_eq!(oj::png::size(&png), Some((3, 2)));
    let blobs = serving.tell(&place, "blobs").out;
    assert!(
        blobs.contains(&format!("stored {blob} {} here", png.len())),
        "{blobs}"
    );
    assert!(
        serving
            .tell(&place, &format!("set photo.file blob:{blob}:take.png"))
            .ok
    );
    let take_pixels = serving.tell(&place, &format!("pixels {hash} 8")).out;
    let take_pixels = take_pixels
        .lines()
        .next()
        .unwrap()
        .split(' ')
        .nth(3)
        .unwrap()
        .to_string();
    until("the photo node shows the take", || {
        let shown = serving.tell(&place, "pixels photo.picture 8").out;
        shown.starts_with(&format!("pixels photo.picture 3x2 {take_pixels}"))
    });
    assert!(serving.tell(&place, "make gen").ok);
    until("a take from the take", || count(&serving) == 3);
    assert!(serving
        .tell(&place, "results gen 1")
        .out
        .contains("from a picture of 3x2"));
    // A hash no result names is refused.
    let unknown = serving.tell(&place, &format!("results keep {}", "a".repeat(64)));
    assert!(!unknown.ok && unknown.out.contains("no result of this patch holds"));

    // A file that is not a picture: one line to everyone, `said` says why,
    // and the picture holds, so the generator is not asked again.
    let junk = keep_beside(&place, "p.oj", b"GIF89a not one we read");
    let listening = serving.listen(&place, "watch photo.said", 2.0);
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        serving
            .tell(&place, &format!("set photo.file blob:{junk}:x.gif"))
            .ok
    );
    let said = heard(listening);
    assert!(
        said.contains("failed node 'photo' cannot read its file: this is not a PNG or JPEG"),
        "{said}"
    );
    assert!(said.contains(r#"value photo.said "cannot read it: this is not a PNG or JPEG""#));
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(count(&serving), 3);
    assert!(
        serving
            .tell(&place, &format!("set photo.file blob:{blob}:take.png"))
            .ok
    );
    let index = std::fs::read_to_string(place.dir.join("p.oj.results/index")).unwrap();
    drop(serving);

    // `oj blob gc` keeps the photos a take came from, though the patch no
    // longer names them, and lets the junk go.
    let gc = place.oj(&["blob", "gc", &patch]);
    assert!(gc.ok, "{}", gc.err);
    assert!(place.dir.join(format!("p.oj.blobs/{second}")).is_file());
    assert!(place.dir.join(format!("p.oj.blobs/{first}")).is_file());
    assert!(!place.dir.join(format!("p.oj.blobs/{junk}")).exists());

    // The patch moved to another folder, on a computer whose shared
    // results are empty: its takes travel with it, and going back to one
    // still costs nothing.
    let moved = place.dir.join("elsewhere");
    std::fs::create_dir_all(&moved).unwrap();
    for name in ["p.oj", "p.oj.blobs", "p.oj.results"] {
        std::fs::rename(place.dir.join(name), moved.join(name)).unwrap();
    }
    let _ = std::fs::remove_file(place.dir.join("p.oj.sock"));
    let _ = std::fs::remove_dir_all(place.dir.join("store"));
    let patch = moved.join("p.oj").display().to_string();
    let serving = Serving::start(&place, &patch);
    until("the moved patch answers", || {
        serving.tell(&place, "check").ok
    });
    assert_eq!(
        std::fs::read_to_string(moved.join("p.oj.results/index")).unwrap(),
        index
    );
    let listening = serving.listen(&place, "watch gen.busy", 2.0);
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        serving
            .tell(&place, &format!("set photo.file blob:{second}:side.jpg"))
            .ok
    );
    let heard_back = heard(listening);
    assert!(heard_back.contains("job gen done kept"), "{heard_back}");
    assert!(!heard_back.contains("job gen started"), "{heard_back}");
    // A result the history beside the patch gave back is not written into
    // the shared results: a line of one patch answers for that patch only.
    let shared: Vec<_> = std::fs::read_dir(place.dir.join("store"))
        .map(|d| d.filter_map(|e| e.ok()).collect())
        .unwrap_or_default();
    assert!(shared.is_empty(), "{shared:?}");
}

#[test]
fn hash_names_what_an_output_holds_now_as_a_take_names_its_input() {
    let place = Place::new("hash-serve");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let patch = place.write(
        "p.oj",
        "node up test.paint prompt=\"hill\" pause=0.05\n\
         node gen test.paint prompt=\"boat\" pause=0.05\n\
         wire up.picture -> gen.image\nnode lone picture.file\n",
    );
    let serving = Serving::start(&place, &patch);
    let take = || {
        let out = serving.tell(&place, "results gen 1").out;
        out.lines()
            .find(|l| l.starts_with("result gen ") && l.contains("from a picture"))
            .map(str::to_string)
    };
    // `test.paint` costs a run: each node is pressed, `up` first.
    until("up waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting up press")
    });
    assert!(serving.tell(&place, "make up").ok);
    until("a take of up", || takes_of(&serving, &place, "up") == 1);
    assert!(serving.tell(&place, "make gen").ok);
    until("a take of gen made from up's picture", || take().is_some());
    let line = take().unwrap();
    let was = line
        .split(" in.image=picture:")
        .nth(1)
        .unwrap()
        .split(':')
        .next()
        .unwrap()
        .to_string();
    // The picture up holds now is the one gen's take was made from, exactly.
    let now = serving.tell(&place, "hash up.picture");
    assert!(now.ok, "{}", now.err);
    assert_eq!(
        now.out.lines().next().unwrap(),
        format!("hash up.picture {was}")
    );
    // A text output: the hash of its words.
    let said = serving.tell(&place, "hash gen.said").out;
    let words = line
        .split(" out.said=\"")
        .nth(1)
        .unwrap()
        .split('"')
        .next()
        .unwrap();
    assert_eq!(
        said.lines().next().unwrap(),
        format!("hash gen.said {}", sha256_hex(words.as_bytes()))
    );
    // Asked again, the same.
    let again = serving.tell(&place, "hash up.picture").out;
    assert_eq!(
        again.lines().next().unwrap(),
        format!("hash up.picture {was}")
    );
    // A picture never made is none; a number is refused.
    let lone = serving.tell(&place, "hash lone.picture");
    assert!(lone.ok, "{}", lone.err);
    assert_eq!(lone.out.lines().next().unwrap(), "hash lone.picture -");
    let busy = serving.tell(&place, "hash gen.busy");
    assert!(!busy.ok, "{}", busy.out);
}

#[test]
fn a_job_waits_for_the_bytes_of_a_photo_that_are_not_here_yet_and_runs_once_they_come() {
    let place = Place::new("photo-late");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    assert!(place.oj(&["grant", "test.free"]).ok);
    let jpeg = photo("baseline.jpg");
    let hex = sha256_hex(&jpeg);
    // The patch names a photo whose bytes are on another computer: here
    // they are not. `free` is made from nothing missing.
    let patch = place.write(
        "late.oj",
        &format!(
            "node photo picture.file file=blob:{hex}:photo.jpg\n\
             node gen test.paint prompt=\"boat\" pause=0.1\n\
             node free test.free prompt=\"sky\" pause=0.1\n\
             wire photo.picture -> gen.image\n"
        ),
    );
    let serving = Serving::start(&place, &patch);
    let takes = |serving: &Serving, node: &str| {
        let out = serving.tell(&place, &format!("results {node} 64")).out;
        let head = format!("result {node} ");
        out.lines().filter(|l| l.starts_with(&head)).count()
    };
    // A blob that does not come holds no other node: `free` waits for a
    // press, and runs once pressed.
    until("free waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting free press")
    });
    assert!(serving.tell(&place, "make free").ok);
    until("the job made from nothing missing", || {
        takes(&serving, "free") == 1
    });
    until("the job says it waits for bytes", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen missing")
    });
    let missing = serving.tell(&place, "missing").out;
    assert!(
        missing.contains(&format!("missing blob:{hex}")),
        "{missing}"
    );
    // Pressed while they are missing: the press waits for them.
    let made = serving.tell(&place, "make gen");
    assert!(
        made.ok && made.out.contains("making gen waiting missing"),
        "{}",
        made.out
    );
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(takes(&serving, "gen"), 0, "no job from the words alone");
    let busy = serving.tell(&place, "watch gen.busy").out;
    assert!(busy.contains("value gen.busy 0"), "{busy}");

    // The bytes come, as another computer sends them: the job pressed for
    // runs once, with the photo.
    let listening = serving.listen(&place, "watch gen.busy", 3.0);
    std::thread::sleep(Duration::from_millis(300));
    let piece = format!("blob {hex} {} 0 {}", jpeg.len(), oj::ws::base64(&jpeg));
    let sent = serving.tell(&place, &piece);
    assert!(sent.ok, "{}", sent.out);
    until("the take with the photo", || takes(&serving, "gen") == 1);
    let heard_then = heard(listening);
    assert_eq!(
        heard_then.matches("job gen started").count(),
        1,
        "{heard_then}"
    );
    let results = serving.tell(&place, "results gen").out;
    assert!(
        results.contains(r#"out.said="made boat take 1 from a picture of 32x16""#),
        "{results}"
    );
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(takes(&serving, "gen"), 1);
    assert!(!serving.tell(&place, "jobs").out.contains("missing"));

    // Set to bytes that are not here again, the job waits, and says so once.
    let other = "b".repeat(64);
    let listening = serving.listen(&place, "watch gen.busy", 1.5);
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        serving
            .tell(&place, &format!("set photo.file blob:{other}:far.jpg"))
            .ok
    );
    let heard_then = heard(listening);
    assert_eq!(
        heard_then.matches("job gen waiting missing").count(),
        1,
        "{heard_then}"
    );
    assert_eq!(takes(&serving, "gen"), 1);
    // Back to the photo that is here: the wait is taken back, and the kept
    // result answers without a job.
    let listening = serving.listen(&place, "watch gen.busy", 1.5);
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        serving
            .tell(&place, &format!("set photo.file blob:{hex}:photo.jpg"))
            .ok
    );
    let heard_then = heard(listening);
    assert!(!heard_then.contains("job gen started"), "{heard_then}");
    assert!(heard_then.contains("job gen stopped"), "{heard_then}");
    assert!(!serving.tell(&place, "jobs").out.contains("gen"));
}

#[test]
fn a_served_patch_plays_on_while_a_large_photo_is_read_and_its_job_is_asked() {
    let place = Place::new("photo-large");
    assert!(place.oj(&["grant", "test.free"]).ok);
    // A photo 4096 pixels square (the largest that is not made smaller):
    // 64 MiB of pixels, read, hashed into the job's key and looked up.
    // On the engine's thread each of these holds it up for a long while
    // (the hash alone is about a quarter of a second in a release build).
    let side = 4096u32;
    let rgba: Vec<u8> = (0..side * side * 4)
        .map(|i| (i.wrapping_mul(2_654_435_761) >> 13) as u8)
        .collect();
    let file = place.dir.join("big.png");
    oj::png::write(&file, side, side, &rgba).unwrap();
    drop(rgba);
    let bytes = std::fs::read(&file).unwrap();
    let hex = keep_beside(&place, "big.oj", &bytes);
    drop(bytes);
    let wide = include_str!("../../examples/wide.oj");
    let patch = place.write(
        "big.oj",
        &format!(
            "{wide}\nnode photo picture.file\nnode gen test.free prompt=\"boat\" pause=0\n\
             wire photo.picture -> gen.image\n"
        ),
    );
    let child = place
        .command(&["serve", &patch, "--device", "null"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let serving = Serving {
        child,
        patch: patch.clone(),
    };
    until("the engine's socket", || {
        Path::new(&format!("{patch}.sock")).exists() && serving.tell(&place, "check").ok
    });
    let underruns = || -> u64 {
        let said = serving.tell(&place, "audio").out;
        let line = said.lines().find(|l| l.starts_with("audio ")).unwrap();
        let word = line.split(' ').find_map(|w| w.strip_prefix("underruns="));
        word.unwrap().parse().unwrap()
    };
    let takes = || {
        let out = serving.tell(&place, "results gen 4").out;
        out.lines().filter(|l| l.starts_with("result gen ")).count()
    };
    // The take from no photo yet.
    until("gen waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    assert!(serving.tell(&place, "make gen").ok);
    until("the first take", || takes() == 1);
    std::thread::sleep(Duration::from_millis(500));
    let before = underruns();
    // The photo is set and pressed: the press is for the photo once read.
    let set = format!("set photo.file blob:{hex}:big.png");
    let made = say_at_once(&patch, &[&set, "make photo"], "making gen");
    assert!(made.contains("making gen "), "{made}");
    let mut slowest = Duration::ZERO;
    until("the take from the large photo", || {
        let at = Instant::now();
        let done = takes() == 2;
        slowest = slowest.max(at.elapsed());
        done
    });
    let results = serving.tell(&place, "results gen 1").out;
    assert!(results.contains("from a picture of 4096x4096"), "{results}");
    assert_eq!(underruns(), before, "the card was given silence");
    assert!(
        slowest < Duration::from_millis(1500),
        "an answer took {slowest:?} while the photo was read"
    );
}

#[test]
fn the_hash_of_a_large_photo_is_made_beside_the_engine_and_said_in_its_turn() {
    use std::io::Write;
    let place = Place::new("hash-large");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    // A photo 4096 pixels square: 64 MiB of pixels, a quarter of a second
    // to hash in a release build and seconds in a debug one.
    let side = 4096u32;
    let rgba: Vec<u8> = (0..side * side * 4)
        .map(|i| (i.wrapping_mul(2_654_435_761) >> 11) as u8)
        .collect();
    let file = place.dir.join("big.png");
    oj::png::write(&file, side, side, &rgba).unwrap();
    drop(rgba);
    let bytes = std::fs::read(&file).unwrap();
    let hex = keep_beside(&place, "big.oj", &bytes);
    drop(bytes);
    let wide = include_str!("../../examples/wide.oj");
    let patch = place.write(
        "big.oj",
        &format!(
            "{wide}\nnode photo picture.file file=blob:{hex}:big.png\n\
             node gen test.paint prompt=\"boat\" pause=0\nwire photo.picture -> gen.image\n"
        ),
    );
    let child = place
        .command(&["serve", &patch, "--device", "null"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let serving = Serving {
        child,
        patch: patch.clone(),
    };
    until("the engine's socket", || {
        Path::new(&format!("{patch}.sock")).exists() && serving.tell(&place, "check").ok
    });
    let underruns = || -> u64 {
        let said = serving.tell(&place, "audio").out;
        let line = said.lines().find(|l| l.starts_with("audio ")).unwrap();
        let word = line.split(' ').find_map(|w| w.strip_prefix("underruns="));
        word.unwrap().parse().unwrap()
    };
    // A worker's job waits for a press (step 5c3): pressed once, it makes the take.
    assert!(serving.tell(&place, "make gen").ok);
    // The take from the photo names the hash of its picture.
    let take = || {
        let out = serving.tell(&place, "results gen 1").out;
        out.lines()
            .find(|l| l.starts_with("result gen ") && l.contains("from a picture of 4096x4096"))
            .map(str::to_string)
    };
    until("the take from the large photo", || take().is_some());
    let line = take().unwrap();
    let was = (line.split(" in.image=picture:").nth(1).unwrap())
        .split(':')
        .next()
        .unwrap()
        .to_string();
    std::thread::sleep(Duration::from_millis(500));
    let before = underruns();
    // One client asks the hash, then watches a port: the answers come in
    // the order they were asked for.
    let mut stream = std::os::unix::net::UnixStream::connect(format!("{patch}.sock")).unwrap();
    let read = std::io::BufReader::new(stream.try_clone().unwrap());
    let (tx, heard) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in read.lines() {
            let Ok(line) = line else { return };
            if tx.send(line).is_err() {
                return;
            }
        }
    });
    let next = |heard: &std::sync::mpsc::Receiver<String>| {
        heard
            .recv_timeout(Duration::from_secs(60))
            .expect("an answer")
    };
    stream.write_all(b"hello oj 1\n").unwrap();
    assert_eq!(next(&heard), "ok oj 1");
    stream
        .write_all(b"hash photo.picture\nwatch gen.busy\n")
        .unwrap();
    // Meanwhile the engine answers others at once.
    let mut slowest = Duration::ZERO;
    let mut first = None;
    while first.is_none() {
        let at = Instant::now();
        assert!(serving.tell(&place, "check").ok);
        slowest = slowest.max(at.elapsed());
        first = heard.try_recv().ok();
    }
    let said = [first.unwrap(), next(&heard), next(&heard), next(&heard)];
    assert_eq!(
        said,
        [
            format!("hash photo.picture {was}"),
            "ok".to_string(),
            "value gen.busy 0".to_string(),
            "ok".to_string()
        ]
    );
    assert_eq!(underruns(), before, "the card was given silence");
    assert!(
        slowest < Duration::from_millis(1500),
        "an answer took {slowest:?} while the photo was hashed"
    );
    // Asked again, it is known: the same, at once.
    let at = Instant::now();
    let again = serving.tell(&place, "hash photo.picture");
    assert!(again.ok, "{}", again.err);
    assert_eq!(
        again.out.lines().next().unwrap(),
        format!("hash photo.picture {was}")
    );
    assert!(at.elapsed() < Duration::from_millis(1500));
    assert_eq!(underruns(), before, "the card was given silence");
}

#[test]
fn a_large_file_read_beside_the_engine_that_is_damaged_is_said_missing_and_holds_its_job() {
    let place = Place::new("photo-damaged");
    assert!(place.oj(&["grant", "test.free"]).ok);
    // It starts from a photo that is here.
    let first = keep_beside(&place, "d.oj", &photo("baseline.jpg"));
    let patch = place.write(
        "d.oj",
        &format!(
            "node photo picture.file file=blob:{first}:photo.jpg\n\
             node gen test.free prompt=\"boat\" pause=0\nwire photo.picture -> gen.image\n"
        ),
    );
    // A file of 2 MiB under a name its bytes do not hash to: read beside
    // the engine (it is larger than 1 MiB), and found damaged there.
    let hex = "c".repeat(64);
    let dir = place.dir.join("d.oj.blobs");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(&hex), vec![7u8; 2 << 20]).unwrap();
    let serving = Serving::start(&place, &patch);
    let takes = || {
        let out = serving.tell(&place, "results gen 4").out;
        out.lines().filter(|l| l.starts_with("result gen ")).count()
    };
    until("gen waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    assert!(serving.tell(&place, "make gen").ok);
    until("the take from the photo", || takes() == 1);
    let listening = serving.listen(&place, "watch gen.busy", 2.0);
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        serving
            .tell(&place, &format!("set photo.file blob:{hex}:big.jpg"))
            .ok
    );
    let heard_then = heard(listening);
    assert!(
        heard_then.contains(&format!("missing blob:{hex}:big.jpg")),
        "{heard_then}"
    );
    assert!(
        heard_then.contains("job gen waiting missing"),
        "{heard_then}"
    );
    let missing = serving.tell(&place, "missing").out;
    assert!(
        missing.contains(&format!("missing blob:{hex}")),
        "{missing}"
    );
    assert_eq!(takes(), 1);
}

/// The line of `kinds` for one kind, as the served engine answers it.
fn kind_line(serving: &Serving, place: &Place, id: &str) -> String {
    let said = serving.tell(place, "kinds");
    assert!(said.ok, "{}", said.err);
    let wanted = format!("kind {{\"id\":\"{id}\",");
    (said.out.lines())
        .find(|l| l.starts_with(&wanted))
        .unwrap_or_else(|| panic!("{id} is not in {}", said.out))
        .to_string()
}

#[test]
fn the_kinds_a_served_engine_keeps_follow_a_grant_a_pin_and_an_edit() {
    let place = Place::new("kept-kinds");
    let patch = place.write("k.oj", "node gen test.paint prompt=\"boat\"\n");
    let serving = Serving::start(&place, &patch);
    let line = kind_line(&serving, &place, "test.paint");
    assert_eq!(field(&line, "allowed"), "false", "{line}");
    assert!(!line.contains("\"pinned\":true"), "{line}");
    // The answer is kept between requests, and is the same each time.
    for _ in 0..3 {
        assert_eq!(kind_line(&serving, &place, "test.paint"), line);
    }

    // Allowed while it is served: the kept answer says so.
    assert!(place.oj(&["grant", "test.paint", &patch]).ok);
    until("kinds says it is allowed", || {
        field(&kind_line(&serving, &place, "test.paint"), "allowed") == "true"
    });

    // Pinned from outside the engine: the kept answer says so.
    let pinned = place.oj(&["pin", &patch]);
    assert!(pinned.ok, "{} {}", pinned.out, pinned.err);
    until("kinds says it is pinned", || {
        kind_line(&serving, &place, "test.paint").contains("\"pinned\":true")
    });

    // Edited: the new port is in the answer. The edit is a new version,
    // so it is no longer the one allowed.
    let manifest = place.dir.join("kinds/test.paint/kind.oj");
    let edited = MANIFEST.replace("out said", "out other value text\nout said");
    std::fs::write(&manifest, edited).unwrap();
    until("kinds says the new port", || {
        kind_line(&serving, &place, "test.paint").contains("\"name\":\"other\"")
    });
    let line = kind_line(&serving, &place, "test.paint");
    assert_eq!(field(&line, "allowed"), "false", "{line}");
}

/// The `result` lines of a node, as `results` gives them.
fn takes_of(serving: &Serving, place: &Place, node: &str) -> usize {
    let out = serving.tell(place, &format!("results {node} 64")).out;
    let head = format!("result {node} ");
    out.lines().filter(|l| l.starts_with(&head)).count()
}

/// Say `lines` to the engine on one connection, one after another without
/// waiting, and read until `last` begins a line: what it answered.
fn say_at_once(patch: &str, lines: &[&str], last: &str) -> String {
    use std::io::Write;
    let (read, mut write) = oj::serve::connect(Path::new(patch)).unwrap();
    for line in lines {
        writeln!(write, "{line}").unwrap();
    }
    write.flush().unwrap();
    let mut said = String::new();
    for line in BufReader::new(read).lines() {
        let line = line.unwrap();
        said.push_str(&line);
        said.push('\n');
        if line.starts_with(last) {
            break;
        }
    }
    said
}

#[test]
fn a_kind_that_costs_a_run_runs_only_when_pressed() {
    let place = Place::new("press");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    assert!(place.oj(&["grant", "test.free"]).ok);
    // `gen` costs a run and takes its words from a text node upstream;
    // `free` says no `costs`, and is run by a worker all the same.
    let patch = place.write(
        "p.oj",
        "node words text.join a=\"boat\" b=\"\"\nnode gen test.paint pause=0.3\n\
         wire words.text -> gen.prompt\nnode free test.free prompt=\"sky\" pause=0.1\n\
         node plasma picture.plasma width=2 height=2\nnode tone ctl.lfo rate=2\n",
    );
    let serving = Serving::start(&place, &patch);
    let takes = |node: &str| takes_of(&serving, &place, node);

    // Loaded, nothing kept answers it: it waits for a press and runs
    // nothing. So does every job a worker runs, `costs` or not; a job of
    // the sandbox (`plasma`) runs by itself.
    until("gen and free wait for a press", || {
        let jobs = serving.tell(&place, "jobs").out;
        jobs.contains("waiting gen press") && jobs.contains("waiting free press")
    });
    until("the sandbox's job ran by itself", || {
        !serving
            .tell(&place, "pixels plasma.picture 8")
            .out
            .contains(" 0 0 ")
    });
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(takes("gen"), 0);
    assert_eq!(takes("free"), 0);
    let busy = serving.tell(&place, "watch gen.busy").out;
    assert!(busy.contains("value gen.busy 0"), "{busy}");

    // Pressed: one job, for the inputs it has.
    let listening = serving.listen(&place, "jobs", 4.0);
    std::thread::sleep(Duration::from_millis(300));
    let made = serving.tell(&place, "make gen");
    assert!(
        made.ok && made.out.starts_with("making gen started\nok"),
        "{}",
        made.out
    );
    // Pressed again while it runs: answered, and nothing more begins.
    let again = serving.tell(&place, "make gen");
    assert!(
        again.ok && again.out.starts_with("making gen running\nok"),
        "{}",
        again.out
    );
    until("the first take", || takes("gen") == 1);
    // Pressed once more, its picture made for these inputs: nothing begins.
    let done = serving.tell(&place, "make gen");
    assert!(
        done.ok && done.out.starts_with("making gen done\nok"),
        "{}",
        done.out
    );
    let said = heard(listening);
    assert_eq!(said.matches("job gen started").count(), 1, "{said}");
    assert_eq!(takes("gen"), 1);

    // The words change upstream: nothing runs, it waits for a press, and
    // its picture stays.
    let picture = serving.tell(&place, "pixels gen.picture 8").out;
    let listening = serving.listen(&place, "jobs", 1.5);
    std::thread::sleep(Duration::from_millis(300));
    assert!(serving.tell(&place, "set words.a \"ship\"").ok);
    let said = heard(listening);
    assert_eq!(said.matches("job gen waiting press").count(), 1, "{said}");
    assert!(!said.contains("job gen started"), "{said}");
    assert_eq!(takes("gen"), 1);
    assert_eq!(serving.tell(&place, "pixels gen.picture 8").out, picture);
    let busy = serving.tell(&place, "watch gen.busy").out;
    assert!(busy.contains("value gen.busy 0"), "{busy}");
    // Back to the words it was made from: the wait is taken back, and
    // nothing is asked.
    let listening = serving.listen(&place, "jobs", 1.5);
    std::thread::sleep(Duration::from_millis(300));
    assert!(serving.tell(&place, "set words.a \"boat\"").ok);
    let said = heard(listening);
    assert!(said.contains("job gen stopped"), "{said}");
    assert!(!said.contains("job gen started"), "{said}");
    assert!(!serving.tell(&place, "jobs").out.contains("gen"));

    // An edit and a press said together: the press is for the inputs after
    // the edit, and makes one job of them.
    let said = say_at_once(&patch, &["set gen.take 2", "make gen"], "making gen");
    assert!(said.contains("making gen started"), "{said}");
    until("the take of take 2", || takes("gen") == 2);
    let newest = serving.tell(&place, "results gen 1").out;
    assert!(newest.contains("in.take=2 "), "{newest}");

    // Going back, as an undo does: the kept result answers at once, with
    // no press, and the history does not grow.
    let listening = serving.listen(&place, "jobs", 1.5);
    std::thread::sleep(Duration::from_millis(300));
    assert!(serving.tell(&place, "set gen.take 1").ok);
    let said = heard(listening);
    assert!(said.contains("job gen done kept"), "{said}");
    assert!(!said.contains("job gen started"), "{said}");
    assert_eq!(takes("gen"), 2);

    // A job that failed is not run again by itself; a press runs it again.
    let listening = serving.listen(&place, "jobs", 4.0);
    std::thread::sleep(Duration::from_millis(300));
    assert!(serving.tell(&place, "set words.a \"fail\"").ok);
    until("it waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    assert!(serving
        .tell(&place, "make gen")
        .out
        .contains("making gen started"));
    until("it failed", || {
        !serving.tell(&place, "jobs").out.contains("gen")
    });
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(takes("gen"), 2);
    let retried = serving.tell(&place, "make gen");
    assert!(
        retried.out.contains("making gen started"),
        "{}",
        retried.out
    );
    std::thread::sleep(Duration::from_millis(1000));
    let said = heard(listening);
    assert_eq!(said.matches("job gen failed").count(), 2, "{said}");
    assert_eq!(said.matches("job gen started").count(), 2, "{said}");

    // A worker's kind with no `costs` line waits for a press too, and a
    // press runs it.
    assert!(serving.tell(&place, "set free.take 2").ok);
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(takes("free"), 0);
    let made = serving.tell(&place, "make free").out;
    assert!(made.starts_with("making free started\nok"), "{made}");
    until("the free job ran once pressed", || takes("free") == 1);

    // A press at a node with no worker's job below it makes nothing, and
    // says so with no `making` line.
    for line in ["make tone", "make plasma"] {
        let said = serving.tell(&place, line);
        assert!(said.ok && said.out == "ok\n", "{line}: {}", said.out);
    }
    // What is not there, or not said right, is refused, with why.
    for (line, why) in [
        ("make nobody", "there is no node 'nobody'"),
        ("make", "make <node>"),
        ("make gen tone", "make <node>"),
        ("live tone on", "only such a job waits for a press"),
        ("live gen maybe", "live <node> on|off"),
    ] {
        let said = serving.tell(&place, line);
        assert!(!said.ok && said.out.contains(why), "{line}: {}", said.out);
    }
}

/// Say `lines` to the engine on one connection, one after another without
/// waiting, and read until each was answered (`ok` or `refused`).
fn say_all(patch: &str, lines: &[&str]) -> String {
    use std::io::Write;
    let (read, mut write) = oj::serve::connect(Path::new(patch)).unwrap();
    for line in lines {
        writeln!(write, "{line}").unwrap();
    }
    write.flush().unwrap();
    let (mut said, mut answered) = (String::new(), 0);
    for line in BufReader::new(read).lines() {
        let line = line.unwrap();
        said.push_str(&line);
        said.push('\n');
        if line == "ok" || line == "refused" {
            answered += 1;
            if answered == lines.len() {
                break;
            }
        }
    }
    said
}

/// The lines of `said` that start with `head`.
fn count(said: &str, head: &str) -> usize {
    said.lines().filter(|l| l.starts_with(head)).count()
}

#[test]
fn a_press_at_a_text_node_runs_each_job_below_it_once_and_typing_runs_nothing() {
    let place = Place::new("flow");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    assert!(place.oj(&["grant", "test.free"]).ok);
    // One prompt feeds two generators, one of each kind: `test.free` says
    // no `costs`, and waits for a press all the same.
    let patch = place.write(
        "w.oj",
        "node words text.join a=\"b\" b=\"\"\nnode one test.paint pause=0.3\n\
         node two test.free pause=0.3\nwire words.text -> one.prompt\n\
         wire words.text -> two.prompt\n",
    );
    let serving = Serving::start(&place, &patch);
    let takes = |node: &str| takes_of(&serving, &place, node);
    until("both wait for a press", || {
        let jobs = serving.tell(&place, "jobs").out;
        jobs.contains("waiting one press") && jobs.contains("waiting two press")
    });
    // Typing: each word is an edit, saved at once, and runs nothing.
    let listening = serving.listen(&place, "jobs", 8.0);
    std::thread::sleep(Duration::from_millis(300));
    for word in ["bo", "boa", "boat"] {
        assert!(serving.tell(&place, &format!("set words.a \"{word}\"")).ok);
        std::thread::sleep(Duration::from_millis(100));
    }
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!((takes("one"), takes("two")), (0, 0));
    // The confirm at the text node: both jobs below it run, once each.
    let made = serving.tell(&place, "make words");
    assert!(made.ok, "{}", made.out);
    assert_eq!(count(&made.out, "making one started"), 1, "{}", made.out);
    assert_eq!(count(&made.out, "making two started"), 1, "{}", made.out);
    assert!(made.out.ends_with("ok\n"), "{}", made.out);
    until("both takes", || takes("one") == 1 && takes("two") == 1);
    // Pressed again, nothing changed: nothing begins.
    let again = serving.tell(&place, "make words").out;
    assert!(
        again.contains("making one done") && again.contains("making two done"),
        "{again}"
    );
    // An edit made after a press is never in it: the press is for "boat",
    // and "boat!" waits for a press of its own.
    let said = say_all(
        &patch,
        &["set words.b \"!\"", "make words", "set words.b \"?\""],
    );
    assert!(said.contains("making one "), "{said}");
    until("both wait for a press for ?", || {
        let jobs = serving.tell(&place, "jobs").out;
        jobs.contains("waiting one press") && jobs.contains("waiting two press")
    });
    std::thread::sleep(Duration::from_millis(800));
    let said = heard(listening);
    for node in ["one", "two"] {
        let results = serving.tell(&place, &format!("results {node} 8")).out;
        assert!(!results.contains("boat?"), "{node}: {results}");
        assert!(
            count(&said, &format!("job {node} started")) <= 2,
            "{node}: {said}"
        );
    }
}

#[test]
fn a_press_above_a_chain_runs_each_job_once_in_order_and_lets_go_below_a_job_that_did_not_make() {
    let place = Place::new("chain");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    assert!(place.oj(&["grant", "test.free"]).ok);
    // `a` makes words that `b` takes as its prompt.
    let patch = place.write(
        "c.oj",
        "node words text.join a=\"boat\" b=\"\"\nnode a test.paint pause=0.4\n\
         node b test.free pause=0.2\nwire words.text -> a.prompt\nwire a.said -> b.prompt\n",
    );
    let serving = Serving::start(&place, &patch);
    let takes = |node: &str| takes_of(&serving, &place, node);
    until("a waits for a press", || {
        serving.tell(&place, "jobs").out.contains("waiting a press")
    });
    // Pressed at the words: `a` runs, `b` waits for it, then runs once
    // with what `a` made. `b` is not let go when its prompt changes as `a`
    // finishes, and does not run twice.
    let listening = serving.listen(&place, "jobs", 4.0);
    std::thread::sleep(Duration::from_millis(300));
    let made = serving.tell(&place, "make words").out;
    assert!(made.contains("making a started"), "{made}");
    assert!(made.contains("making b started"), "{made}");
    until("both takes", || takes("a") == 1 && takes("b") == 1);
    std::thread::sleep(Duration::from_millis(500));
    let said = heard(listening);
    assert_eq!(count(&said, "job a started"), 1, "{said}");
    assert_eq!(count(&said, "job b started"), 1, "{said}");
    let waits = said.find("job b waiting\n").expect(&said);
    let a_done = said.find("job a done ran").expect(&said);
    let b_started = said.find("job b started").expect(&said);
    assert!(waits < a_done && a_done < b_started, "{said}");
    let b = serving.tell(&place, "results b 1").out;
    assert!(
        b.contains(r#"in.prompt="made boat take 1 from no picture""#),
        "{b}"
    );

    // Kept: the words go to "ship" and back, `b` takes another take: `a`
    // is answered from what it kept, and `b` goes on with it.
    assert!(serving.tell(&place, "set words.a \"ship\"").ok);
    assert!(serving.tell(&place, "make words").ok);
    until("ship made", || takes("a") == 2 && takes("b") == 2);
    let said = say_all(
        &patch,
        &["set words.a \"boat\"", "set b.take 2", "make words"],
    );
    assert!(said.contains("making a kept"), "{said}");
    assert!(said.contains("making b started"), "{said}");
    until("b's take 2", || takes("b") == 3);
    assert_eq!(takes("a"), 2);
    let b = serving.tell(&place, "results b 1").out;
    assert!(
        b.contains("made boat take 1") && b.contains("in.take=2 "),
        "{b}"
    );

    // Failed: `a` fails, and `b`, whose own take changed too, is let go:
    // it waits for a press, and runs nothing.
    let listening = serving.listen(&place, "jobs", 3.0);
    std::thread::sleep(Duration::from_millis(300));
    let said = say_all(
        &patch,
        &["set words.a \"fail\"", "set b.take 3", "make words"],
    );
    assert!(said.contains("making a started"), "{said}");
    assert!(said.contains("making b waiting press"), "{said}");
    std::thread::sleep(Duration::from_millis(500));
    let said = heard(listening);
    assert!(said.contains("job a failed"), "{said}");
    assert!(said.contains("job b waiting press"), "{said}");
    assert!(!said.contains("job b started"), "{said}");
    assert!(serving.tell(&place, "jobs").out.contains("waiting b press"));

    // Stopped: `a` is cancelled while it runs, and `b` is let go the same
    // way.
    let listening = serving.listen(&place, "jobs", 4.0);
    std::thread::sleep(Duration::from_millis(300));
    let press = std::thread::spawn({
        let patch = patch.clone();
        move || {
            say_all(
                &patch,
                &[
                    "set words.a \"slow\"",
                    "set a.pause 3",
                    "set b.take 4",
                    "make words",
                ],
            )
        }
    });
    until("a runs", || {
        serving.tell(&place, "jobs").out.contains("running a ")
    });
    assert!(serving.tell(&place, "cancel a").ok);
    let answer = press.join().unwrap();
    assert!(answer.contains("making b waiting press"), "{answer}");
    std::thread::sleep(Duration::from_millis(500));
    let said = heard(listening);
    assert!(said.contains("job a stopped"), "{said}");
    assert!(said.contains("job b waiting press"), "{said}");
    assert!(!said.contains("job b started"), "{said}");
    assert_eq!(takes("b"), 3);
}

#[test]
fn a_press_follows_the_wires_through_sound_whose_buffers_are_used_again() {
    let place = Place::new("streams");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    // `two`'s sound goes in the buffer the sine's sound was in once `one`
    // had read it: the envelope reads `two`, not the sine.
    let patch = place.write(
        "s.oj",
        "node sine audio.sine\nnode one audio.gain\nnode two audio.gain\n\
         node env audio.envelope\nnode num text.number\nnode gen test.paint pause=0.1\n\
         wire sine.audio -> one.audio\nwire one.audio -> two.audio\n\
         wire two.audio -> env.audio\nwire env.level -> num.value\n\
         wire num.text -> gen.prompt\n",
    );
    let serving = Serving::start(&place, &patch);
    until("gen waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    for at in ["two", "one", "sine", "env"] {
        let made = serving.tell(&place, &format!("make {at}"));
        assert!(made.ok, "{at}: {}", made.out);
        assert!(made.out.contains("making gen "), "{at}: {}", made.out);
    }
}

#[test]
fn a_job_that_waited_behind_one_above_hears_its_wait_end_when_its_inputs_did_not_change() {
    let place = Place::new("waitend");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    // `b` reads what `a` says. `a`'s pause is not in what it says, so a run
    // of `a` for another pause gives `b` the inputs it was made from.
    let patch = place.write(
        "c.oj",
        "node words text.join a=\"boat\" b=\"\"\nnode a test.paint pause=0.4\n\
         node b test.paint pause=0.2\nwire words.text -> a.prompt\nwire a.said -> b.prompt\n",
    );
    let serving = Serving::start(&place, &patch);
    let takes = |node: &str| takes_of(&serving, &place, node);
    until("a waits for a press", || {
        serving.tell(&place, "jobs").out.contains("waiting a press")
    });
    assert!(serving.tell(&place, "make words").ok);
    until("both takes", || takes("a") == 1 && takes("b") == 1);
    let queued = |place: &Place| {
        let jobs = serving.tell(place, "jobs").out;
        jobs.lines().any(|l| l.starts_with("waiting b"))
    };

    // Its kept result answers its inputs: `a` made what it made before.
    let listening = serving.listen(&place, "jobs", 3.0);
    std::thread::sleep(Duration::from_millis(300));
    let said = say_all(&patch, &["set a.pause 0.5", "make words"]);
    assert!(said.contains("making a started"), "{said}");
    std::thread::sleep(Duration::from_millis(1200));
    let said = heard(listening);
    let waits = said.find("job b waiting\n").expect(&said);
    let a_done = said.find("job a done ran").expect(&said);
    let b_ends = said.find("job b stopped").expect(&said);
    assert!(waits < a_done && a_done < b_ends, "{said}");
    assert!(!said.contains("job b started"), "{said}");
    assert!(!queued(&place));
    assert_eq!(takes("b"), 1);

    // `a` fails, and `b`'s inputs are those it was made from.
    let listening = serving.listen(&place, "jobs", 3.0);
    std::thread::sleep(Duration::from_millis(300));
    let said = say_all(&patch, &["set words.a \"fail\"", "make words"]);
    assert!(said.contains("making a started"), "{said}");
    std::thread::sleep(Duration::from_millis(800));
    let said = heard(listening);
    let a_failed = said.find("job a failed").expect(&said);
    let b_ends = said.find("job b stopped").expect(&said);
    assert!(
        said.find("job b waiting\n").expect(&said) < a_failed,
        "{said}"
    );
    assert!(a_failed < b_ends, "{said}");
    assert!(!said.contains("job b started"), "{said}");
    assert!(!queued(&place));

    // `a` is stopped while it runs.
    let listening = serving.listen(&place, "jobs", 4.0);
    std::thread::sleep(Duration::from_millis(300));
    let press = std::thread::spawn({
        let patch = patch.clone();
        move || {
            say_all(
                &patch,
                &["set words.a \"boat\"", "set a.pause 3", "make words"],
            )
        }
    });
    until("a runs", || {
        serving.tell(&place, "jobs").out.contains("running a ")
    });
    assert!(serving.tell(&place, "cancel a").ok);
    press.join().unwrap();
    std::thread::sleep(Duration::from_millis(800));
    let said = heard(listening);
    let a_stopped = said.find("job a stopped").expect(&said);
    let b_ends = said.rfind("job b stopped").expect(&said);
    assert!(
        said.find("job b waiting\n").expect(&said) < a_stopped,
        "{said}"
    );
    assert!(a_stopped < b_ends, "{said}");
    assert!(!said.contains("job b started"), "{said}");
    assert!(!queued(&place));
    assert_eq!(takes("b"), 1);
}

#[test]
fn a_live_node_is_made_when_its_inputs_rest_and_only_this_computer_makes_it_live() {
    let place = Place::new("live");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let patch = place.write(
        "l.oj",
        "node words text.join a=\"b\" b=\"\"\nnode gen test.paint pause=1.5\n\
         wire words.text -> gen.prompt\n",
    );
    let serving = Serving::start(&place, &patch);
    let takes = || takes_of(&serving, &place, "gen");
    until("gen waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    let on = serving.tell(&place, "live gen on");
    assert!(on.ok && on.out == "live gen on\nok\n", "{}", on.out);
    assert!(serving.tell(&place, "jobs").out.contains("live gen\n"));
    // Not in the patch: on this computer only.
    let text = std::fs::read_to_string(&patch).unwrap();
    assert!(!text.contains("live"), "{text}");
    // The words it waited for rest already: it is made, once.
    until("the take of b", || takes() == 1);
    // Typing, each key well within the pause: nothing asked until the
    // words rest; then one job, for the last words.
    let listening = serving.listen(&place, "jobs", 10.0);
    std::thread::sleep(Duration::from_millis(300));
    for word in ["bo", "boa", "boat"] {
        assert!(serving.tell(&place, &format!("set words.a \"{word}\"")).ok);
        std::thread::sleep(Duration::from_millis(100));
    }
    until("the take of boat", || takes() == 2);
    // The latest change wins: a job runs for "ship"; "shop" rests, and the
    // job for "ship" is stopped for it.
    assert!(serving.tell(&place, "set words.a \"ship\"").ok);
    until("ship runs", || {
        serving.tell(&place, "jobs").out.contains("running gen ")
    });
    assert!(serving.tell(&place, "set words.a \"shop\"").ok);
    until("the take of shop", || takes() == 3);
    std::thread::sleep(Duration::from_millis(300));
    let said = heard(listening);
    assert_eq!(count(&said, "job gen started"), 3, "{said}");
    assert_eq!(count(&said, "job gen stopped"), 1, "{said}");
    let newest = serving.tell(&place, "results gen 3").out;
    assert!(!newest.contains(r#"in.prompt="bo""#), "{newest}");
    assert!(!newest.contains(r#"in.prompt="ship""#), "{newest}");
    assert!(newest.contains(r#"in.prompt="shop""#), "{newest}");
    // The engine starts again: still live, as this computer wrote down.
    drop(serving);
    let serving = Serving::start(&place, &patch);
    until("still live", || {
        serving.tell(&place, "jobs").out.contains("live gen\n")
    });
    // Turned off: what follows waits for a press.
    let off = serving.tell(&place, "live gen off");
    assert!(off.ok && off.out == "live gen off\nok\n", "{}", off.out);
    assert!(serving.tell(&place, "set words.a \"sail\"").ok);
    until("waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(takes_of(&serving, &place, "gen"), 3);
    drop(serving);

    // The same patch on a computer that never made it live: on again
    // here, and copied to another computer, it arrives not live, and
    // nothing runs there.
    let serving = Serving::start(&place, &patch);
    assert!(serving.tell(&place, "live gen on").ok);
    drop(serving);
    let other = Place::new("live-other");
    assert!(other.oj(&["grant", "test.paint"]).ok);
    let copy = other.write("l.oj", &std::fs::read_to_string(&patch).unwrap());
    let there = Serving::start(&other, &copy);
    until("it waits for a press there", || {
        there.tell(&other, "jobs").out.contains("waiting gen press")
    });
    std::thread::sleep(Duration::from_millis(1500));
    let jobs = there.tell(&other, "jobs").out;
    assert!(!jobs.contains("live gen"), "{jobs}");
    assert_eq!(takes_of(&there, &other, "gen"), 0);
}

#[test]
fn another_persons_edits_never_press() {
    let place = Place::new("peer");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let patch = place.write(
        "m.oj",
        "node words text.join a=\"boat\" b=\"\"\nnode gen test.paint pause=0.1\n\
         wire words.text -> gen.prompt\n",
    );
    let child = place
        .command(&["serve", &patch])
        .env("OJ_PEER", "anna")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let serving = Serving {
        child,
        patch: patch.clone(),
    };
    until("the engine listens", || {
        Path::new(&format!("{patch}.sock")).exists() && serving.tell(&place, "check").ok
    });
    assert!(serving.tell(&place, "make gen").ok);
    until("the take of boat", || {
        takes_of(&serving, &place, "gen") == 1
    });
    let synced = serving.tell(&place, "sync").out;
    let stamp = (synced.lines())
        .find(|l| l.contains(" node words text.join"))
        .and_then(|l| l.split(' ').nth(1))
        .expect(&synced)
        .to_string();
    // Another person's edit of the words comes as a merge: saved, and it
    // presses nothing. A `make` dressed as their edit is refused.
    let listening = serving.listen(&place, "jobs", 2.0);
    std::thread::sleep(Duration::from_millis(300));
    let far = format!("merge 9000000000000.0@zed {stamp} set words.a \"ship\"");
    let merged = serving.tell(&place, &far);
    assert!(merged.ok, "{}", merged.out);
    let far = format!("merge 9000000000001.0@zed {stamp} make gen");
    assert!(!serving.tell(&place, &far).ok);
    // Nor can they latch it live: the latch is this computer's own choice.
    let far = format!("merge 9000000000002.0@zed {stamp} live gen on");
    assert!(!serving.tell(&place, &far).ok);
    assert!(!serving.tell(&place, "jobs").out.contains("live gen"));
    std::thread::sleep(Duration::from_millis(800));
    let said = heard(listening);
    assert!(said.contains("job gen waiting press"), "{said}");
    assert!(!said.contains("job gen started"), "{said}");
    assert_eq!(takes_of(&serving, &place, "gen"), 1);
}

#[test]
fn a_pressed_job_runs_to_its_end_when_its_inputs_change_and_then_waits_for_a_press() {
    let place = Place::new("press-finish");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    assert!(place.oj(&["grant", "test.free"]).ok);
    // `gen` costs a run and takes its words from a text node upstream; a
    // job of either kind takes a second and a half.
    let patch = place.write(
        "f.oj",
        "node words text.join a=\"boat\" b=\"\"\nnode gen test.paint pause=1.5\n\
         wire words.text -> gen.prompt\nnode free test.free prompt=\"sky\" pause=1.5\n",
    );
    let serving = Serving::start(&place, &patch);
    let takes = |node: &str| takes_of(&serving, &place, node);
    until("gen waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });

    // Pressed for "boat"; someone types upstream while it runs: the job
    // the person paid for is not stopped. It finishes, its result is kept
    // under "boat", its picture and words are on the node's outputs, and
    // then, nothing kept answering "ship", the node waits for a press.
    let listening = serving.listen(&place, "jobs", 4.5);
    std::thread::sleep(Duration::from_millis(300));
    assert!(serving
        .tell(&place, "make gen")
        .out
        .contains("making gen started"));
    std::thread::sleep(Duration::from_millis(300));
    assert!(serving.tell(&place, "set words.a \"ship\"").ok);
    until("the take of boat", || takes("gen") == 1);
    until("gen waits for a press for ship", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    let said = heard(listening);
    assert!(!said.contains("job gen stopped"), "{said}");
    assert_eq!(said.matches("job gen started").count(), 1, "{said}");
    let done = said.find("job gen done ran").expect(&said);
    let waits = said.rfind("job gen waiting press").expect(&said);
    assert!(done < waits, "done, then waiting press: {said}");
    let newest = serving.tell(&place, "results gen 1").out;
    assert!(newest.contains(r#"in.prompt="boat""#), "{newest}");
    let shown = serving.tell(&place, "watch gen.said").out;
    assert!(shown.contains("made boat take 1"), "{shown}");
    let busy = serving.tell(&place, "watch gen.busy").out;
    assert!(busy.contains("value gen.busy 0"), "{busy}");
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(takes("gen"), 1, "nothing ran for ship without a press");

    // Back to "boat", the words its picture was made for: the wait is
    // taken back (`job gen stopped`), and nothing is asked.
    assert!(serving.tell(&place, "set words.a \"boat\"").ok);
    until("no wait left", || {
        !serving.tell(&place, "jobs").out.contains("gen")
    });
    std::thread::sleep(Duration::from_millis(200));
    // Pressed for "boat" again with take 2, then "ship" typed and pressed
    // while that job runs: the latest press wins. The job for "boat" take
    // 2 is stopped, and one job runs, for "ship".
    let listening = serving.listen(&place, "jobs", 6.0);
    std::thread::sleep(Duration::from_millis(300));
    let said = say_at_once(
        &patch,
        &["hello oj 1", "set gen.take 2", "make gen"],
        "making gen",
    );
    assert!(said.contains("making gen started"), "{said}");
    std::thread::sleep(Duration::from_millis(300));
    let said = say_at_once(
        &patch,
        &["hello oj 1", "set words.a \"ship\"", "make gen"],
        "making gen",
    );
    assert!(said.contains("making gen started"), "{said}");
    // Pressed again for the very inputs it runs for: nothing more begins.
    let again = serving.tell(&place, "make gen");
    assert!(
        again.out.starts_with("making gen running\nok"),
        "{}",
        again.out
    );
    until("the take of ship", || takes("gen") == 2);
    std::thread::sleep(Duration::from_millis(500));
    let said = heard(listening);
    assert_eq!(said.matches("job gen stopped").count(), 1, "{said}");
    assert_eq!(said.matches("job gen started").count(), 2, "{said}");
    let results = serving.tell(&place, "results gen 2").out;
    assert!(results.contains(r#"in.prompt="ship""#), "{results}");
    assert!(
        !results.contains(r#"in.prompt="boat" in.take=2 "#),
        "the stopped job left no take: {results}"
    );

    // `cancel` still stops a pressed job, inputs changed or not; nothing
    // runs after it by itself.
    assert!(serving.tell(&place, "set gen.take 3").ok);
    assert!(serving
        .tell(&place, "make gen")
        .out
        .contains("making gen started"));
    assert!(serving.tell(&place, "set gen.take 4").ok);
    std::thread::sleep(Duration::from_millis(200));
    let listening = serving.listen(&place, "jobs", 1.5);
    std::thread::sleep(Duration::from_millis(300));
    assert!(serving.tell(&place, "cancel gen").ok);
    let said = heard(listening);
    assert!(said.contains("job gen stopped"), "{said}");
    assert!(!said.contains("job gen started"), "{said}");
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(takes("gen"), 2);

    // A worker's kind with no `costs` line is pressed the same way now:
    // new inputs do not stop its job, and nothing runs for them by itself.
    let made = serving.tell(&place, "make free").out;
    assert!(made.contains("making free started"), "{made}");
    let listening = serving.listen(&place, "jobs", 3.5);
    std::thread::sleep(Duration::from_millis(300));
    assert!(serving.tell(&place, "set free.take 2").ok);
    until("the free job ran", || takes("free") == 1);
    until("free waits for a press for take 2", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting free press")
    });
    let said = heard(listening);
    assert!(!said.contains("job free stopped"), "{said}");
    let newest = serving.tell(&place, "results free 1").out;
    assert!(newest.contains("in.take=1 "), "{newest}");
}

#[test]
fn a_pressed_job_whose_photo_changes_while_it_runs_names_the_photo_it_was_made_from() {
    let place = Place::new("press-via");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let patch = place.write(
        "v.oj",
        "node photo picture.file\nnode gen test.paint prompt=\"boat\" pause=1.5\n\
         wire photo.picture -> gen.image\n",
    );
    std::fs::write(place.dir.join("photo.jpg"), photo("baseline.jpg")).unwrap();
    let added = place.oj(&["blob", "add", &patch, "photo.jpg", "photo.file"]);
    assert!(added.ok, "{}", added.err);
    let first = sha256_hex(&photo("baseline.jpg"));
    let second = keep_beside(&place, "v.oj", &photo("progressive.jpg"));
    let serving = Serving::start(&place, &patch);
    until("gen waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    assert!(serving
        .tell(&place, "make gen")
        .out
        .contains("making gen started"));
    // Another photo while the job runs: the job runs on, for the first.
    std::thread::sleep(Duration::from_millis(300));
    assert!(
        serving
            .tell(&place, &format!("set photo.file blob:{second}:other.jpg"))
            .ok
    );
    until("the take", || takes_of(&serving, &place, "gen") == 1);
    // Its take says the photo it was made from, for going back to it.
    let results = serving.tell(&place, "results gen 1").out;
    assert!(
        results.contains(&format!(" via.image=photo.file:blob:{first}")),
        "{results}"
    );
    assert!(
        results.contains(r#"out.said="made boat take 1 from a picture of 32x16""#),
        "{results}"
    );
}

/// [`say_at_once`], giving up after `seconds`: what was answered by then,
/// and whether `last` came.
fn say_within(patch: &str, lines: &[&str], last: &str, seconds: u64) -> (String, bool) {
    let (patch, lines, last) = (
        patch.to_string(),
        lines.iter().map(|l| l.to_string()).collect::<Vec<_>>(),
        last.to_string(),
    );
    let (tx, rx) = std::sync::mpsc::channel();
    let ends = last.clone();
    std::thread::spawn(move || {
        use std::io::Write;
        let (read, mut write) = oj::serve::connect(Path::new(&patch)).unwrap();
        for line in &lines {
            writeln!(write, "{line}").unwrap();
        }
        write.flush().unwrap();
        for line in BufReader::new(read).lines() {
            let Ok(line) = line else { break };
            let done = line.starts_with(&ends);
            if tx.send(line).is_err() || done {
                break;
            }
        }
    });
    let until = Instant::now() + Duration::from_secs(seconds);
    let mut said = String::new();
    while let Some(left) = until.checked_duration_since(Instant::now()) {
        match rx.recv_timeout(left) {
            Ok(line) => {
                said.push_str(&line);
                said.push('\n');
                if line.starts_with(&last) {
                    return (said, true);
                }
            }
            Err(_) => break,
        }
    }
    (said, false)
}

#[test]
fn a_press_that_cannot_come_to_anything_yet_is_answered_and_holds_nobody() {
    let place = Place::new("press-late");
    assert!(place.oj(&["grant", "test.free"]).ok);
    // `free` is made from a photo whose bytes are not here: its job cannot
    // begin until they come, so a press of it cannot come to anything yet.
    // (Not an LFO into `take`: its value stands still between two runs at
    // the start, and the same values come back each cycle, so a press
    // there can find its key made and begin.)
    let hex = sha256_hex(&photo("baseline.jpg"));
    let patch = place.write(
        "l.oj",
        &format!(
            "node photo picture.file file=blob:{hex}:photo.jpg\n\
             node free test.free prompt=\"sky\" pause=0.1\n\
             wire photo.picture -> free.image\n"
        ),
    );
    let _serving = Serving::start(&place, &patch);
    // Its answer comes all the same, and so do the answers asked after it.
    let (said, came) = say_within(&patch, &["make free", "jobs"], "ok", 15);
    assert!(came, "no answer: {said}");
    assert!(said.contains("making free waiting"), "{said}");
    // Twenty presses of it: the requests of others are not held a quarter
    // of a second for each.
    let flood = vec!["make free"; 20];
    let flooding = {
        let patch = patch.clone();
        let flood: Vec<String> = flood.iter().map(|l| l.to_string()).collect();
        std::thread::spawn(move || {
            let lines: Vec<&str> = flood.iter().map(String::as_str).collect();
            say_within(&patch, &lines, "never", 4)
        })
    };
    std::thread::sleep(Duration::from_millis(100));
    let asked = Instant::now();
    let (said, came) = say_within(&patch, &["jobs"], "ok", 15);
    assert!(came, "no answer: {said}");
    assert!(
        asked.elapsed() < Duration::from_millis(1500),
        "another client waited {:?} behind the presses",
        asked.elapsed()
    );
    let _ = flooding.join();
}

#[test]
fn a_press_is_let_go_when_the_inputs_change_before_its_job_begins() {
    let place = Place::new("press-change");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let jpeg = photo("baseline.jpg");
    let hex = sha256_hex(&jpeg);
    // `one` and `two` share a worker; `gen` is made from a photo whose
    // bytes are not here.
    let patch = place.write(
        "c.oj",
        &format!(
            "node one test.paint prompt=\"one\" pause=20\n\
             node two test.paint prompt=\"two\" pause=0.1\n\
             node photo picture.file file=blob:{hex}:photo.jpg\n\
             node gen test.paint prompt=\"boat\" pause=0.1\nwire photo.picture -> gen.image\n"
        ),
    );
    let serving = Serving::start(&place, &patch);
    let takes = |node: &str| takes_of(&serving, &place, node);
    until("both wait for a press", || {
        let jobs = serving.tell(&place, "jobs").out;
        jobs.contains("waiting one press") && jobs.contains("waiting two press")
    });

    // Two waits for its worker, pressed; its inputs change before its turn:
    // the press is let go, and it waits for another.
    assert!(serving
        .tell(&place, "make one")
        .out
        .contains("making one started"));
    let made = serving.tell(&place, "make two");
    assert!(made.out.contains("making two waiting"), "{}", made.out);
    assert!(serving.tell(&place, "jobs").out.contains("waiting two\n"));
    assert!(serving.tell(&place, "set two.pause 0.2").ok);
    until("two waits for a press again", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting two press")
    });
    assert!(serving.tell(&place, "cancel one").ok);
    std::thread::sleep(Duration::from_millis(1000));
    assert_eq!(takes("two"), 0, "a press let go ran");
    assert_eq!(takes("one"), 0);

    // Pressed while the photo's bytes are missing, then the words change:
    // when the bytes come, nothing runs.
    until("gen waits for the bytes", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen missing")
    });
    let made = serving.tell(&place, "make gen");
    assert!(
        made.out.contains("making gen waiting missing"),
        "{}",
        made.out
    );
    assert!(serving.tell(&place, "set gen.prompt \"ship\"").ok);
    let piece = format!("blob {hex} {} 0 {}", jpeg.len(), oj::ws::base64(&jpeg));
    assert!(serving.tell(&place, &piece).ok);
    until("gen waits for a press", || {
        serving
            .tell(&place, "jobs")
            .out
            .contains("waiting gen press")
    });
    std::thread::sleep(Duration::from_millis(800));
    assert_eq!(takes("gen"), 0, "a press let go ran");
    // Pressed now: it runs, with the photo and the new words.
    assert!(serving
        .tell(&place, "make gen")
        .out
        .contains("making gen started"));
    until("gen's take", || takes("gen") == 1);
    let results = serving.tell(&place, "results gen").out;
    assert!(
        results.contains(r#"out.said="made ship take 1 from a picture of 32x16""#),
        "{results}"
    );
}

#[test]
fn render_and_make_are_the_press_and_plan_what_they_would_run() {
    // The command line presses for itself: every job a render needs runs,
    // and the plan says what would run and what is kept.
    let place = Place::new("press-render");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let patch = place.write(
        "r.oj",
        "node gen test.paint prompt=\"boat\" pause=0\nnode out picture.out\n\
         wire gen.picture -> out.picture\n",
    );
    let rendered = place.oj(&["render", &patch, "--seconds", "0.1"]);
    assert!(rendered.ok, "{} {}", rendered.out, rendered.err);
    let said = format!("{}{}", rendered.out, rendered.err);
    assert!(said.contains("1 ran"), "{said}");
    let again = place.oj(&["render", &patch, "--seconds", "0.1"]);
    let said = format!("{}{}", again.out, again.err);
    assert!(said.contains("0 ran"), "{said}");
    let out = place.path("made");
    let made = place.oj(&[
        "make",
        "test.paint",
        "prompt=ship",
        "pause=0",
        "--out",
        &out,
        "--json",
    ]);
    assert!(made.ok, "{} {}", made.out, made.err);
    assert!(made.out.contains(r#""status":"ran""#), "{}", made.out);
    let plan = place.oj(&[
        "make",
        "test.paint",
        "prompt=ship",
        "pause=0",
        "--plan",
        "--json",
    ]);
    assert!(plan.out.contains(r#""kept":true"#), "{}", plan.out);
    let plan = place.oj(&[
        "make",
        "test.paint",
        "prompt=sea",
        "pause=0",
        "--plan",
        "--json",
    ]);
    assert!(plan.out.contains(r#""kept":false"#), "{}", plan.out);
}

/// Whether `jobs` has the line `line`, whole.
fn jobs_line(serving: &Serving, place: &Place, line: &str) -> bool {
    serving.tell(place, "jobs").out.lines().any(|l| l == line)
}

#[test]
fn a_press_below_a_job_is_let_go_when_another_input_on_the_way_changes() {
    let place = Place::new("mixed");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    assert!(place.oj(&["grant", "test.free"]).ok);
    // `b`'s words join what `a` says to words of their own: those may
    // change only by a press.
    let patch = place.write(
        "m.oj",
        "node words text.join a=\"boat\" b=\"\"\nnode a test.paint pause=3\n\
         node join text.join a=\"\" b=\" old\"\nnode b test.free pause=0.1\n\
         wire words.text -> a.prompt\nwire a.said -> join.a\nwire join.text -> b.prompt\n",
    );
    let serving = Serving::start(&place, &patch);
    let takes = |node: &str| takes_of(&serving, &place, node);
    until("a waits for a press", || {
        jobs_line(&serving, &place, "waiting a press")
    });
    let listening = serving.listen(&place, "jobs", 6.0);
    std::thread::sleep(Duration::from_millis(300));
    // The edit comes once the press is bound, while `a` runs.
    let said = say_all(&patch, &["make words", "set join.b \" new\""]);
    assert!(said.contains("making a started"), "{said}");
    until("a's take", || takes("a") == 1);
    std::thread::sleep(Duration::from_millis(800));
    let said = heard(listening);
    assert!(!said.contains("job b started"), "{said}");
    assert!(said.contains("job b stopped"), "{said}");
    assert_eq!(takes("b"), 0);
    // Confirmed: it runs, with both.
    assert!(serving.tell(&place, "make join").ok);
    until("b's take", || takes("b") == 1);
    let b = serving.tell(&place, "results b 1").out;
    assert!(
        b.contains("from no picture") && b.contains(" new\" in.take"),
        "{b}"
    );
}

#[test]
fn a_press_below_a_job_that_is_taken_away_is_let_go_and_runs_nothing() {
    let place = Place::new("gone");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    assert!(place.oj(&["grant", "test.free"]).ok);
    let patch = place.write(
        "g.oj",
        "node words text.join a=\"boat\" b=\"\"\nnode a test.paint pause=3\n\
         node b test.free pause=0.1 prompt=\"x\"\nwire words.text -> a.prompt\n\
         wire a.picture -> b.image\n",
    );
    let serving = Serving::start(&place, &patch);
    until("a waits for a press", || {
        jobs_line(&serving, &place, "waiting a press")
    });
    let listening = serving.listen(&place, "jobs", 5.0);
    std::thread::sleep(Duration::from_millis(300));
    let press = std::thread::spawn({
        let patch = patch.clone();
        move || say_all(&patch, &["make words"])
    });
    until("a runs and b waits", || {
        let jobs = serving.tell(&place, "jobs").out;
        jobs.contains("running a ") && jobs.lines().any(|l| l == "waiting b")
    });
    assert!(serving.tell(&place, "del a").ok);
    let answer = press.join().unwrap();
    assert!(!answer.contains("making b started"), "{answer}");
    std::thread::sleep(Duration::from_millis(800));
    let said = heard(listening);
    assert!(!said.contains("job b started"), "{said}");
    assert!(said.contains("job b stopped"), "{said}");
    assert_eq!(takes_of(&serving, &place, "b"), 0);
}

#[test]
fn a_press_below_a_job_taken_out_of_its_workers_line_is_let_go() {
    let place = Place::new("line");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    assert!(place.oj(&["grant", "test.free"]).ok);
    // `z` holds the worker `a` needs.
    let patch = place.write(
        "l.oj",
        "node z test.paint prompt=\"z\" pause=4\nnode words text.join a=\"boat\" b=\"\"\n\
         node a test.paint pause=0.2\nnode b test.free pause=0.1\n\
         wire words.text -> a.prompt\nwire a.picture -> b.image\n",
    );
    let serving = Serving::start(&place, &patch);
    until("a waits for a press", || {
        jobs_line(&serving, &place, "waiting a press")
    });
    assert!(serving
        .tell(&place, "make z")
        .out
        .starts_with("making z started"));
    let listening = serving.listen(&place, "jobs", 7.0);
    std::thread::sleep(Duration::from_millis(300));
    let press = std::thread::spawn({
        let patch = patch.clone();
        move || say_all(&patch, &["make words"])
    });
    until("a and b wait", || {
        jobs_line(&serving, &place, "waiting a") && jobs_line(&serving, &place, "waiting b")
    });
    // `a`'s words change before it gets its worker: it leaves the line.
    assert!(serving.tell(&place, "set words.a \"ship\"").ok);
    press.join().unwrap();
    until("z's take", || takes_of(&serving, &place, "z") == 1);
    std::thread::sleep(Duration::from_millis(800));
    let said = heard(listening);
    assert!(!said.contains("job a started"), "{said}");
    assert!(!said.contains("job b started"), "{said}");
    assert!(said.contains("job b stopped"), "{said}");
    assert_eq!(takes_of(&serving, &place, "b"), 0);
}

#[test]
fn a_job_that_runs_for_the_inputs_a_press_comes_to_is_not_stopped_and_begun_again() {
    let place = Place::new("keeprun");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    assert!(place.oj(&["grant", "test.free"]).ok);
    // `a`'s pause is not in what it says: run again, it says the same.
    let patch = place.write(
        "k.oj",
        "node words text.join a=\"boat\" b=\"\"\nnode a test.paint pause=0.2\n\
         node b test.free pause=0.2\nwire words.text -> a.prompt\nwire a.said -> b.prompt\n",
    );
    let serving = Serving::start(&place, &patch);
    let takes = |node: &str| takes_of(&serving, &place, node);
    until("a waits for a press", || {
        jobs_line(&serving, &place, "waiting a press")
    });
    assert!(serving.tell(&place, "make words").ok);
    until("both takes", || takes("a") == 1 && takes("b") == 1);
    let listening = serving.listen(&place, "jobs", 5.0);
    std::thread::sleep(Duration::from_millis(300));
    let said = say_all(&patch, &["set b.pause 3", "make b"]);
    assert!(said.contains("making b started"), "{said}");
    let said = say_all(&patch, &["set a.pause 0.3", "make words"]);
    assert!(said.contains("making a started"), "{said}");
    until("b's second take", || takes("b") == 2);
    std::thread::sleep(Duration::from_millis(800));
    let said = heard(listening);
    assert_eq!(count(&said, "job b started"), 1, "{said}");
    assert_eq!(count(&said, "job b stopped"), 0, "{said}");
    assert_eq!(takes("b"), 2);
}

#[test]
fn live_off_takes_back_what_the_engine_pressed_and_did_not_begin() {
    let place = Place::new("liveoff");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let patch = place.write(
        "o.oj",
        "node z test.paint prompt=\"z\" pause=5\nnode words text.join a=\"b\" b=\"\"\n\
         node gen test.paint pause=0.1\nwire words.text -> gen.prompt\n",
    );
    let serving = Serving::start(&place, &patch);
    until("gen waits for a press", || {
        jobs_line(&serving, &place, "waiting gen press")
    });
    assert!(serving
        .tell(&place, "make z")
        .out
        .starts_with("making z started"));
    // Live, its words at rest: the engine presses it, and it waits for
    // the worker `z` holds.
    assert!(serving.tell(&place, "live gen on").ok);
    until("gen waits for its worker", || {
        jobs_line(&serving, &place, "waiting gen")
    });
    assert!(serving.tell(&place, "live gen off").ok);
    until("gen waits for a press again", || {
        jobs_line(&serving, &place, "waiting gen press")
    });
    until("z's take", || takes_of(&serving, &place, "z") == 1);
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(takes_of(&serving, &place, "gen"), 0);
}

#[test]
fn a_press_right_behind_a_refused_edit_makes_nothing() {
    let place = Place::new("ifok");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let patch = place.write("i.oj", "node gen test.paint prompt=\"boat\" pause=0.1\n");
    let serving = Serving::start(&place, &patch);
    until("gen waits for a press", || {
        jobs_line(&serving, &place, "waiting gen press")
    });
    // The edit is refused: the press for it makes nothing, not the inputs
    // the node had before.
    let said = say_all(&patch, &["set gen.nothing 1", "make gen if-ok"]);
    assert!(
        said.contains("why the edit before it was refused: nothing was made\nrefused\n"),
        "{said}"
    );
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(takes_of(&serving, &place, "gen"), 0);
    // Taken: made, with no answer waited for between them.
    let said = say_all(&patch, &["set gen.prompt \"ship\"", "make gen if-ok"]);
    assert!(said.contains("making gen started"), "{said}");
    until("ship made", || takes_of(&serving, &place, "gen") == 1);
}

#[test]
fn each_press_is_answered_by_its_own_time_however_often_its_jobs_are_pressed_again() {
    let place = Place::new("deadline");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    assert!(place.oj(&["grant", "test.free"]).ok);
    // `b` waits for `a`, which takes far longer than a press is held.
    let patch = place.write(
        "d.oj",
        "node words text.join a=\"boat\" b=\"\"\nnode a test.paint pause=30\n\
         node b test.free pause=0.1\nwire words.text -> a.prompt\nwire a.said -> b.prompt\n",
    );
    let serving = Serving::start(&place, &patch);
    until("a waits for a press", || {
        jobs_line(&serving, &place, "waiting a press")
    });
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let first = std::thread::spawn({
        let patch = patch.clone();
        move || say_within(&patch, &["make words"], "ok", 10)
    });
    until("a runs", || {
        serving.tell(&place, "jobs").out.contains("running a ")
    });
    // Others press the words again and again meanwhile.
    let again = std::thread::spawn({
        let (patch, stop) = (patch.clone(), stop.clone());
        move || {
            use std::io::Write;
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                let (_read, mut write) = oj::serve::connect(Path::new(&patch)).unwrap();
                writeln!(write, "make words").unwrap();
                write.flush().unwrap();
                std::thread::sleep(Duration::from_millis(200));
            }
        }
    });
    let (said, answered) = first.join().unwrap();
    stop.store(true, std::sync::atomic::Ordering::Relaxed);
    again.join().unwrap();
    assert!(answered, "{said}");
    assert!(said.contains("making b waiting"), "{said}");
    assert!(serving.tell(&place, "cancel a").ok);
}

#[test]
fn a_live_file_that_cannot_be_read_is_not_written_over_and_live_off_holds_for_the_run() {
    let place = Place::new("liveread");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let patch = place.write(
        "r.oj",
        "node words text.join a=\"b\" b=\"\"\nnode gen test.paint pause=0.1\n\
         wire words.text -> gen.prompt\n",
    );
    // Another patch's live node, in a file that is not text.
    let mut bytes = vec![0xff, 0xfe];
    bytes.extend_from_slice(b"\ngen\t/elsewhere/other.oj\n");
    std::fs::write(place.path("live"), &bytes).unwrap();
    let serving = Serving::start(&place, &patch);
    until("gen waits for a press", || {
        jobs_line(&serving, &place, "waiting gen press")
    });
    let on = serving.tell(&place, "live gen on");
    assert!(on.ok, "{}", on.out);
    assert!(on.out.contains("live gen on unkept\n"), "{}", on.out);
    assert!(jobs_line(&serving, &place, "live gen"));
    let off = serving.tell(&place, "live gen off");
    assert!(off.ok, "{}", off.out);
    assert!(off.out.contains("live gen off unkept\n"), "{}", off.out);
    // Off for this run all the same, and the file is as it was.
    assert!(!jobs_line(&serving, &place, "live gen"));
    assert!(serving.tell(&place, "set words.a \"boat\"").ok);
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(takes_of(&serving, &place, "gen"), 0);
    assert_eq!(std::fs::read(place.path("live")).unwrap(), bytes);
}

#[test]
fn the_live_file_is_written_beside_the_engine_which_answers_meanwhile() {
    let place = Place::new("livewait");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let patch = place.write("w.oj", "node gen test.paint prompt=\"b\" pause=0.1\n");
    let serving = Serving::start(&place, &patch);
    until("gen waits for a press", || {
        jobs_line(&serving, &place, "waiting gen press")
    });
    // Another engine holds the turn of the live file.
    let turn = oj::turn(Path::new(&place.path("live"))).unwrap();
    let asking = std::thread::spawn({
        let patch = patch.clone();
        move || say_within(&patch, &["live gen on"], "ok", 20)
    });
    // Answered meanwhile: the engine does not wait for the turn.
    let (jobs, answered) = say_within(&patch, &["jobs"], "ok", 5);
    drop(turn);
    assert!(answered, "{jobs}");
    let (said, answered) = asking.join().unwrap();
    assert!(answered && said.contains("live gen on\n"), "{said}");
    assert!(std::fs::read_to_string(place.path("live"))
        .unwrap()
        .starts_with("gen\t"));
}

#[test]
fn a_live_node_taken_away_is_no_longer_live_and_a_new_one_of_its_name_is_not() {
    let place = Place::new("livedel");
    assert!(place.oj(&["grant", "test.paint"]).ok);
    let patch = place.write("d.oj", "node gen test.paint prompt=\"b\" pause=0.1\n");
    let serving = Serving::start(&place, &patch);
    until("gen waits for a press", || {
        jobs_line(&serving, &place, "waiting gen press")
    });
    assert!(serving.tell(&place, "live gen on").ok);
    until("written down", || {
        std::fs::read_to_string(place.path("live")).is_ok_and(|t| t.starts_with("gen\t"))
    });
    let listening = serving.listen(&place, "jobs", 2.0);
    std::thread::sleep(Duration::from_millis(300));
    // A refused edit takes nothing away.
    assert!(!serving.tell(&place, "del nobody").ok);
    assert!(jobs_line(&serving, &place, "live gen"));
    assert!(serving.tell(&place, "del gen").ok);
    let said = heard(listening);
    assert!(said.contains("live gen off\n"), "{said}");
    until("taken off the file", || {
        std::fs::read_to_string(place.path("live")).is_ok_and(|t| !t.contains("gen\t"))
    });
    // A new node of the same name, after a restart: not live.
    assert!(
        serving
            .tell(&place, "node gen test.paint prompt=\"other\" pause=0.1")
            .ok
    );
    drop(serving);
    let serving = Serving::start(&place, &patch);
    until("gen waits for a press", || {
        jobs_line(&serving, &place, "waiting gen press")
    });
    std::thread::sleep(Duration::from_millis(1500));
    assert!(!jobs_line(&serving, &place, "live gen"));
    assert_eq!(takes_of(&serving, &place, "gen"), 0);
}

#[test]
fn picture_sheet_keeps_reference_order_and_fits_without_enlarging() {
    let place = Place::new("reference-sheet");
    let red = [255, 0, 0, 255];
    let blue = [0, 0, 255, 255];
    let white = [255; 4];
    oj::png::write(&place.dir.join("small.png"), 1, 1, &red).unwrap();
    oj::png::write(&place.dir.join("tall.png"), 2, 6, &blue.repeat(12)).unwrap();
    let make = |inputs: &[&str]| {
        let mut args = vec!["make", "picture.sheet", "--out", "sheet", "--json"];
        args.extend(inputs);
        let made = place.oj(&args);
        assert!(made.ok, "{}{}", made.out, made.err);
        let count = std::fs::read_to_string(place.dir.join("sheet/count.txt")).unwrap();
        let file = place.dir.join("sheet/picture.png");
        if file.exists() {
            let (w, h, pixels) = oj::png::read(&std::fs::read(file).unwrap()).unwrap();
            (count, w, h, pixels)
        } else {
            (count, 0, 0, vec![])
        }
    };
    let (count, w, h, pixels) =
        make(&["image4=@tall.png", "gap=1", "height=3", "image=@small.png"]);
    assert_eq!(count, "2\n");
    assert_eq!((w, h), (3, 3));
    assert_eq!(
        pixels,
        [white, white, blue, red, white, blue, white, white, blue].concat()
    );

    // A transparent blue pixel contributes no colour when reduced.
    oj::png::write(
        &place.dir.join("alpha.png"),
        1,
        2,
        &[red, [0, 0, 255, 0]].concat(),
    )
    .unwrap();
    let (_, w, h, pixels) = make(&["image2=@alpha.png", "height=1"]);
    assert_eq!((w, h), (1, 1));
    assert_eq!(pixels, [255, 0, 0, 128]);

    // A flat picture reduced to one pixel keeps its colour: the sums of a
    // million samples are kept in f64, where f32 drifts brighter.
    let grey = [128, 128, 128, 255];
    oj::png::write(
        &place.dir.join("grey.png"),
        1024,
        1024,
        &grey.repeat(1024 * 1024),
    )
    .unwrap();
    let (_, w, h, pixels) = make(&["image=@grey.png", "height=1"]);
    assert_eq!((w, h), (1, 1));
    assert_eq!(pixels, grey);

    oj::png::write(&place.dir.join("wide.png"), 4096, 1, &red.repeat(4096)).unwrap();
    let (count, w, h, _) = make(&[
        "image=@wide.png",
        "image2=@wide.png",
        "image3=@wide.png",
        "image4=@wide.png",
    ]);
    assert_eq!(count, "4\n");
    assert_eq!((w, h), (4096, 1));
    // No pictures: don't leave the old sheet behind.
    assert_eq!(make(&[]), ("0\n".into(), 0, 0, vec![]));
}

#[test]
fn picture_same_separates_exact_copies_from_similar_or_missing_photos() {
    let place = Place::new("picture-same");
    let white = [255; 4];
    let black = [0, 0, 0, 255];
    oj::png::write(&place.dir.join("small.png"), 1, 1, &white).unwrap();
    oj::png::write(&place.dir.join("white.png"), 2, 1, &white.repeat(2)).unwrap();
    oj::png::write(&place.dir.join("half.png"), 2, 1, &[white, black].concat()).unwrap();
    oj::png::write(
        &place.dir.join("transparent.png"),
        1,
        1,
        &[255, 255, 255, 0],
    )
    .unwrap();

    let compare = |left: &str, right: &str| {
        let mut args = vec!["make", "picture.same", "--out", "score", left];
        if !right.is_empty() {
            args.push(right);
        }
        let made = place.oj(&args);
        assert!(made.ok, "{}{}", made.out, made.err);
        ["valid", "same", "similarity"].map(|key| {
            std::fs::read_to_string(place.dir.join(format!("score/{key}.txt")))
                .unwrap()
                .trim()
                .parse::<f32>()
                .unwrap()
        })
    };
    assert_eq!(compare("a=@small.png", ""), [0.0, 0.0, 0.0]);
    assert_eq!(compare("a=@white.png", "b=@white.png"), [1.0, 1.0, 1.0]);
    assert_eq!(compare("a=@white.png", "b=@small.png"), [1.0, 0.0, 1.0]);
    assert_eq!(compare("a=@white.png", "b=@half.png"), [1.0, 0.0, 0.5]);
    assert_eq!(
        compare("a=@small.png", "b=@transparent.png"),
        [1.0, 0.0, 0.0]
    );
}

fn make_picture(place: &Place, kind: &str, inputs: &[&str]) -> (u32, u32, Vec<u8>) {
    let mut args = vec!["make", kind, "picture=@in.png", "--out", "out"];
    args.extend(inputs);
    let made = place.oj(&args);
    assert!(made.ok, "{}{}", made.out, made.err);
    let file = if kind == "picture.mask" {
        "out/mask.png"
    } else {
        "out/picture.png"
    };
    let png = std::fs::read(place.dir.join(file)).unwrap_or_else(|_| panic!("{}", made.out));
    oj::png::read(&png).unwrap()
}

#[test]
fn picture_crop_copies_rows_clips_edges_and_clears_an_empty_result() {
    let place = Place::new("crop");
    let pixels: Vec<u8> = (0..64).collect();
    oj::png::write(&place.dir.join("in.png"), 4, 4, &pixels).unwrap();
    let crop = |args: &[&str]| make_picture(&place, "picture.crop", args);
    assert_eq!(crop(&[]), (4, 4, pixels.clone()));
    assert_eq!(
        crop(&["x=0.25", "y=0.25", "w=0.5", "h=0.5"]),
        (2, 2, [&pixels[20..28], &pixels[36..44]].concat())
    );
    assert_eq!(
        crop(&["x=0.5", "y=0.75", "w=0.75", "h=0.5"]),
        (2, 1, pixels[56..].to_vec())
    );

    for empty in ["x=1", "h=0", "w=0.01"] {
        let made = place.oj(&[
            "make",
            "picture.crop",
            "picture=@in.png",
            empty,
            "--out",
            "out",
        ]);
        assert!(made.ok && made.out.contains("empty crop"), "{}", made.out);
        assert!(!place.dir.join("out/picture.png").exists());
    }
}

#[test]
fn picture_resize_keeps_proportions_pads_or_crops_and_limits_the_inferred_side() {
    let place = Place::new("resize-fit");
    let row = [
        [10, 20, 30, 0],
        [40, 50, 60, 255],
        [70, 80, 90, 255],
        [100, 110, 120, 255],
    ]
    .concat();
    oj::png::write(&place.dir.join("in.png"), 4, 2, &row.repeat(2)).unwrap();
    let resize = |args: &[&str]| make_picture(&place, "picture.resize", args);
    assert_eq!(resize(&[]), (4, 2, row.repeat(2)));
    let clear = [0u8; 16];
    assert_eq!(
        resize(&["width=4", "height=4", "fit=contain"]),
        (4, 4, [&clear[..], &row, &row, &clear].concat())
    );
    assert_eq!(
        resize(&["width=2", "height=2", "fit=cover"]),
        (2, 2, row[4..12].repeat(2))
    );
    let (w, h, _) = resize(&["width=6", "height=0"]);
    assert_eq!((w, h), (6, 3));
    let (w, h, _) = resize(&["width=0", "height=4", "fit=stretch"]);
    assert_eq!((w, h), (8, 4));
    oj::png::write(&place.dir.join("in.png"), 1024, 1, &row.repeat(256)).unwrap();
    let (w, h, _) = resize(&["height=5"]);
    assert_eq!((w, h), (4096, 4));
}

#[test]
fn picture_resize_weights_partial_pixels_and_interpolates_in_linear_light() {
    let place = Place::new("resize-pixels");
    let input = place.dir.join("in.png");
    let red = [255, 0, 0, 255];
    let blue = [0, 0, 255, 255];
    let clear = [0, 255, 0, 0];
    oj::png::write(&input, 3, 1, &[red, clear, blue].concat()).unwrap();
    // Each pixel spans one opaque pixel and half the transparent one.
    let resize = |args: &[&str]| make_picture(&place, "picture.resize", args);
    assert_eq!(
        resize(&["width=2", "height=1", "fit=stretch"]),
        (2, 1, vec![255, 0, 0, 170, 0, 0, 255, 170])
    );
    oj::png::write(&input, 2, 2, &[red, blue, blue, red].concat()).unwrap();
    let purple = [188, 0, 188, 255];
    assert_eq!(resize(&["width=1"]), (1, 1, purple.to_vec()));
    assert_eq!(
        resize(&["width=3", "height=3"]),
        (
            3,
            3,
            [red, purple, blue, purple, purple, purple, blue, purple, red].concat()
        )
    );
    assert_eq!(
        resize(&["width=1", "height=3", "fit=stretch"]),
        (1, 3, purple.repeat(3))
    );
}

#[test]
fn picture_mask_keeps_the_size_and_draws_opaque_boxes_and_ellipses() {
    let place = Place::new("mask");
    oj::png::write(&place.dir.join("in.png"), 4, 4, &[0; 64]).unwrap();
    let mask = |args: &[&str]| make_picture(&place, "picture.mask", args);
    let b = [0, 0, 0, 255];
    let w = [255; 4];
    assert_eq!(
        mask(&["shape=box", "x=0.5", "y=0.25", "w=1", "h=0.5"]),
        (
            4,
            4,
            [b, b, b, b, b, b, w, w, b, b, w, w, b, b, b, b].concat()
        )
    );
    assert_eq!(mask(&["w=0"]), (4, 4, b.repeat(16)));
    assert_eq!(
        mask(&["shape=ellipse"]),
        (
            4,
            4,
            [b, w, w, b, w, w, w, w, w, w, w, w, b, w, w, b].concat()
        )
    );
}

#[test]
fn picture_mask_fades_to_black_over_a_fraction_of_the_shorter_side() {
    let place = Place::new("feather");
    oj::png::write(&place.dir.join("in.png"), 16, 8, &[0; 512]).unwrap();
    for shape in ["shape=box", "shape=ellipse"] {
        let (w, h, pixels) = make_picture(
            &place,
            "picture.mask",
            &[shape, "x=0.25", "w=0.5", "feather=0.25"],
        );
        assert_eq!((w, h), (16, 8));
        for p in pixels.as_chunks::<4>().0 {
            assert_eq!(*p, [p[0], p[0], p[0], 255]);
        }
        let grey = |x: usize| pixels[(4 * 16 + x) * 4];
        assert_eq!((grey(9), grey(12)), (255, 0));
        assert!(grey(9) > grey(10) && grey(10) > grey(11) && grey(11) > grey(12));
        if shape == "shape=box" {
            assert_eq!((grey(10), grey(11)), (191, 64));
        }
    }
}

#[test]
fn picture_jobs_explain_missing_inputs_and_unknown_choices() {
    let place = Place::new("picture-inputs");
    oj::png::write(&place.dir.join("in.png"), 1, 1, &[255; 4]).unwrap();
    for (kind, args, hint) in [
        ("picture.crop", &[][..], "connect a picture"),
        ("picture.resize", &[], "connect a picture"),
        ("picture.mask", &[], "connect a picture"),
        (
            "picture.resize",
            &["picture=@in.png", "fit=fill"],
            "stretch, contain or cover",
        ),
        (
            "picture.mask",
            &["picture=@in.png", "shape=circle"],
            "box or ellipse",
        ),
    ] {
        let mut command = vec!["make", kind, "--out", "out"];
        command.extend(args);
        let made = place.oj(&command);
        assert!(made.ok, "{}{}", made.out, made.err);
        let said = std::fs::read_to_string(place.dir.join("out/said.txt")).unwrap();
        assert!(said.contains(hint) && said.lines().count() == 1, "{said}");
        assert!(!place.dir.join("out/picture.png").exists());
        assert!(!place.dir.join("out/mask.png").exists());
    }
}
