//! `oj` as another program runs it: unpacked from the headless download,
//! with no `OJ_HOME`, and locked, with the grants and pins that program
//! wrote itself (`oj make --pins`). The worker is a small Python program
//! written here, run confined as any worker is.

use std::path::{Path, PathBuf};
use std::process::Command;

struct Ran {
    ok: bool,
    code: Option<i32>,
    out: String,
    err: String,
}

impl Ran {
    fn of(command: &mut Command) -> Ran {
        let output = command.output().expect("oj runs");
        Ran {
            ok: output.status.success(),
            code: output.status.code(),
            out: String::from_utf8_lossy(&output.stdout).into_owned(),
            err: String::from_utf8_lossy(&output.stderr).into_owned(),
        }
    }
}

/// A worker that makes a picture of 3 by 2 and says what it was asked.
const WORKER: &str = r#"import struct, sys
stdin = sys.stdin.buffer
while True:
    if not stdin.readline():
        break
    inputs = {}
    while True:
        words = stdin.readline().split()
        if words == [b"end"]:
            break
        _, port, kind, size = words
        inputs[port.decode()] = stdin.read(int(size) + 1)[:-1]
    image = inputs["image"]
    given = "no picture" if not image else "a picture of %dx%d" % struct.unpack("<II", image[:8])
    pic = struct.pack("<IIII", 3, 2, 1, 0) + bytes([90, 0, 0, 255]) * 6
    said = ("made %s from %s" % (inputs["prompt"].decode(), given)).encode()
    out = sys.stdout.buffer
    out.write(b"progress 0.5 making\n")
    out.write(b"out picture picture %d\n" % len(pic) + pic + b"\n")
    out.write(b"out said text %d\n" % len(said) + said + b"\n")
    out.write(b"done\n"); out.flush()
"#;

const MANIFEST: &str = "kind test.paint\nclock job\nworker python3 -B -E -s worker.py\n\
sends example\ncosts attempt\n\
in  prompt value text default=\"\"\nin  image  value picture\n\
out picture value picture\nout said    value text\n";

/// A folder of its own for one test, under the build's own folder so that
/// `oj` can be linked into it.
struct Place {
    dir: PathBuf,
}

impl Place {
    fn new(name: &str) -> Place {
        let dir = Path::new(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("oj-headless-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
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

    /// The test kind, in `folder` under this place.
    fn kind(&self, folder: &str) {
        self.write(&format!("{folder}/test.paint/kind.oj"), MANIFEST);
        self.write(&format!("{folder}/test.paint/worker.py"), WORKER);
        self.write(&format!("{folder}/test.paint/README.md"), "A worker.\n");
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// `program` with nothing of this computer's own setup: no home folder of
/// the person's, no kinds named, no trust mode but the one given.
fn bare(program: &Path, place: &Place) -> Command {
    let mut run = Command::new(program);
    run.current_dir(&place.dir)
        .env_remove("OJ_HOME")
        .env_remove("OJ_PREBUILT")
        .env_remove("OJ_KINDS")
        .env_remove("OJ_TRUST")
        .env_remove("OJ_GRANTS")
        .env("HOME", place.path("home"))
        .env("OJ_STORE", "")
        .env("OJ_LIVE", place.path("live"))
        .env("OJ_PLUGINS", place.path("plugins"))
        .env("TMPDIR", &place.dir);
    run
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

#[test]
fn an_unpacked_oj_finds_its_kinds_beside_itself_and_oj_home_still_wins() {
    let place = Place::new("beside");
    // oj-<version>/bin/oj with share/kinds beside bin, as the download
    // unpacks. A hard link keeps the name it is run by, as a copy would.
    let bin = place.dir.join("oj-1/bin");
    std::fs::create_dir_all(&bin).unwrap();
    let oj = bin.join("oj");
    if std::fs::hard_link(env!("CARGO_BIN_EXE_oj"), &oj).is_err() {
        std::fs::copy(env!("CARGO_BIN_EXE_oj"), &oj).unwrap();
    }
    let listed = |run: &mut Command| {
        let ran = Ran::of(run.args(["kinds", "--json"]));
        assert!(ran.ok, "{}", ran.err);
        ran.out
    };
    // With no share/kinds beside it, it uses the source it was built from.
    let source = listed(&mut bare(&oj, &place));
    assert!(source.contains(r#""id":"audio.sine""#), "{source}");
    assert!(!source.contains(r#""id":"test.paint""#));

    place.kind("oj-1/share/kinds");
    let beside = listed(&mut bare(&oj, &place));
    assert!(beside.contains(r#""id":"test.paint""#), "{beside}");
    let dir = std::fs::canonicalize(place.dir.join("oj-1/share/kinds/test.paint")).unwrap();
    assert!(
        beside.contains(&format!(r#""dir":"{}""#, dir.display())),
        "{beside}"
    );
    assert!(!beside.contains(r#""id":"audio.sine""#), "{beside}");

    // So do the sounds of its instruments, in share/sounds.
    let bytes = b"a sound";
    let hex = oj::hash::hex(&oj::hash::of(bytes));
    place.write(&format!("oj-1/share/sounds/{hex}"), "a sound");
    let patch = place.write("song.oj", &format!("node p test.paint image=blob:{hex}\n"));
    let ran = Ran::of(bare(&oj, &place).args(["blob", "list", &patch]));
    assert!(
        ran.out.contains("7 bytes, shipped"),
        "{}{}",
        ran.out,
        ran.err
    );

    // OJ_HOME still wins over what lies beside it.
    let home = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
    let named = listed(bare(&oj, &place).env("OJ_HOME", &home));
    assert!(named.contains(r#""id":"audio.sine""#), "{named}");
    assert!(!named.contains(r#""id":"test.paint""#), "{named}");
}

#[test]
fn a_program_runs_oj_make_locked_with_the_grants_and_pins_it_wrote() {
    let place = Place::new("locked");
    place.kind("kinds");
    let oj = Path::new(env!("CARGO_BIN_EXE_oj"));
    let run = |trust: &str, args: &[&str]| {
        Ran::of(
            bare(oj, &place)
                .env("OJ_KINDS", place.path("kinds"))
                .env("OJ_TRUST", trust)
                .env("OJ_GRANTS", place.path("run/grants"))
                .args(args),
        )
    };
    let reference = place.dir.join("ref.png");
    oj::png::write(&reference, 5, 4, &[200u8; 5 * 4 * 4]).unwrap();
    let image = format!("image=@{}", reference.display());
    let make = |pins: Option<&str>, plan: bool| {
        let mut args = vec!["make", "test.paint", "prompt=a boat", &image, "--json"];
        if let Some(pins) = pins {
            args.extend(["--pins", pins]);
        }
        match plan {
            true => args.push("--plan"),
            false => args.extend(["--out", "run/out"]),
        }
        run("locked", &args)
    };
    let refused = |ran: &Ran, why: &str| {
        assert_eq!(ran.code, Some(1), "{} {}", ran.out, ran.err);
        let report = ran.out.lines().last().unwrap_or("");
        assert!(report.contains(r#""status":"refused""#), "{report}");
        assert!(report.contains(why), "{why} is not in {report}");
    };

    // The version the program pins: what it read from a plan, elsewhere.
    let open = run("open", &["make", "test.paint", "--plan", "--json"]);
    assert!(open.ok, "{}", open.err);
    let version = field(open.out.trim(), "version").to_string();
    assert_eq!(version.len(), 64);
    let grants = place.write("run/grants", &format!("allow test.paint {version}\n"));
    let pins = place.write("run/pins", &format!("pin test.paint {version}\n"));

    // Locked, with the pins it wrote: the plan, then the make itself. The
    // picture from a file needs no pin: the host reads it.
    let plan = make(Some(&pins), true);
    assert!(plan.ok, "{} {}", plan.out, plan.err);
    let plan = plan.out.trim();
    for part in [
        r#""plan":true"#,
        r#""allowed":true"#,
        r#""sends":["example"]"#,
        r#""costs":"attempt""#,
        r#""attempts":1"#,
    ] {
        assert!(plan.contains(part), "{part} is not in {plan}");
    }
    assert_eq!(field(plan, "version"), version);
    let made = make(Some(&pins), false);
    assert!(made.ok, "{} {}", made.out, made.err);
    let report = made.out.lines().last().unwrap();
    assert!(report.contains(r#""status":"done""#), "{report}");
    assert!(report.contains(r#""status":"ran""#), "{report}");
    let said = std::fs::read_to_string(place.dir.join("run/out/said.txt")).unwrap();
    assert_eq!(said, "made a boat from a picture of 5x4");
    assert!(place.dir.join("run/out/picture.png").is_file());
    // The pins are read, never written: not into --out, not into the file.
    assert!(!place.dir.join("run/out/make.oj.pins").exists());
    assert_eq!(
        std::fs::read_to_string(&pins).unwrap(),
        format!("pin test.paint {version}\n")
    );

    // Without the pin, the same is refused before anything runs.
    for plan in [true, false] {
        refused(&make(None, plan), "is not pinned in");
        let empty = place.write("run/empty", "");
        refused(&make(Some(&empty), plan), "is not pinned in");
        let other = place.write("run/other", &format!("pin test.paint {}\n", "0".repeat(64)));
        refused(&make(Some(&other), plan), "is not the version");
    }
    refused(
        &make(Some(&place.path("run/missing")), true),
        "there is no such file",
    );
    // Pins inside the folder the run writes could be replaced by an output
    // of the same name (`said.txt` here), so they are refused there.
    let inside = place.write("run/out/said.txt", &format!("pin test.paint {version}\n"));
    refused(&make(Some(&inside), false), "keep the pins outside");
    assert_eq!(
        std::fs::read_to_string(&inside).unwrap(),
        format!("pin test.paint {version}\n")
    );
    std::fs::remove_file(&inside).unwrap();
    // The same through links: pins named by a link inside the folder, and
    // pins in a folder that a take's folder is a link to.
    #[cfg(unix)]
    {
        let link = place.path("run/out/said.txt");
        std::os::unix::fs::symlink(&pins, &link).unwrap();
        refused(&make(Some(&link), false), "keep the pins outside");
        std::fs::remove_file(&link).unwrap();
        let aside = place.write("aside/said.txt", &format!("pin test.paint {version}\n"));
        let take = place.path("run/out/take-1");
        std::os::unix::fs::symlink(place.path("aside"), &take).unwrap();
        let mut args = vec!["make", "test.paint", "prompt=a boat", &image, "--json"];
        args.extend(["--pins", aside.as_str(), "--takes", "1", "--out", "run/out"]);
        refused(&run("locked", &args), "keep the pins outside");
        assert!(std::fs::read_to_string(&aside)
            .unwrap()
            .starts_with("pin test.paint"));
        std::fs::remove_file(&take).unwrap();
    }
    // Pinned but not allowed: a worker runs only when the grants say so.
    std::fs::write(&grants, "").unwrap();
    refused(&make(Some(&pins), false), "is not allowed yet");
    std::fs::write(&grants, format!("allow test.paint {version}\n")).unwrap();

    // A locked computer neither allows nor pins: oj grant and oj pin stay
    // refused, and the program's files are as it wrote them.
    let grant = run("locked", &["grant", "test.paint", "--version", &version]);
    assert!(!grant.ok);
    assert!(grant.err.contains("locked mode"), "{}", grant.err);
    let patch = place.write("run/song.oj", "node p test.paint\n");
    let pin = run("locked", &["pin", &patch]);
    assert!(!pin.ok);
    assert!(pin.err.contains("locked mode"), "{}", pin.err);
    assert!(!place.dir.join("run/song.oj.pins").exists());
    assert_eq!(
        std::fs::read_to_string(&grants).unwrap(),
        format!("allow test.paint {version}\n")
    );
}
