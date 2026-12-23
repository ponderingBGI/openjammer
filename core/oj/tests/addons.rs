//! Add-ons on a served patch and in a terminal: one file says which are on,
//! every client hears of a change, and a patch never needs one to be on.
//!
//! The clients here meet the engine at its socket file, which Windows has not.
#![cfg(unix)]

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

const PATCH: &str =
    "node osc audio.sine freq=440\nnode out audio.out\nwire osc.audio -> out.audio\n";

/// A home of its own with a patch in it, and the engine that serves it.
struct Place {
    dir: PathBuf,
    engine: Option<Child>,
}

impl Place {
    fn new(name: &str) -> Place {
        let dir = std::env::temp_dir().join(format!("oj-addons-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("p.oj"), PATCH).unwrap();
        Place { dir, engine: None }
    }

    fn command(&self, args: &[&str], trust: &str) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_oj"));
        command
            .args(args)
            .current_dir(&self.dir)
            .env("HOME", &self.dir)
            .env("OJ_STORE", "")
            .env("OJ_TRUST", trust)
            .env_remove("OJ_ADDONS");
        command
    }

    fn oj(&self, args: &[&str]) -> (bool, String) {
        let out = self.command(args, "open").output().unwrap();
        let said = [out.stdout, out.stderr].concat();
        (out.status.success(), String::from_utf8(said).unwrap())
    }

    fn serve(&mut self, trust: &str) {
        let mut serve = self.command(&["serve", "p.oj"], trust);
        self.engine = Some(serve.stdout(Stdio::null()).spawn().unwrap());
    }

    fn file(&self) -> PathBuf {
        self.dir.join(".config/openjammer/addons")
    }

    fn join(&self) -> Client {
        let began = Instant::now();
        let (read, write) = loop {
            match oj::serve::connect(&self.dir.join("p.oj")) {
                Ok(joined) => break joined,
                Err(e) => assert!(began.elapsed().as_secs() < 60, "{e}"),
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        let (tx, heard) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            for line in read.lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    return;
                }
            }
        });
        Client {
            heard,
            write: Box::new(write),
        }
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        if let Some(mut engine) = self.engine.take() {
            let _ = engine.kill();
            let _ = engine.wait();
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Write the file in one go: written in place it is empty for a moment, and an
/// engine that looks then tells of one change more.
fn put(file: &Path, text: &str) {
    let new = file.with_extension("new");
    std::fs::write(&new, text).unwrap();
    std::fs::rename(new, file).unwrap();
}

struct Client {
    heard: Receiver<String>,
    write: Box<dyn Write>,
}

impl Client {
    /// Say a line and take what is heard up to the end of its answer.
    fn ask(&mut self, line: &str) -> Vec<String> {
        writeln!(self.write, "{line}").unwrap();
        let mut heard = Vec::new();
        while !matches!(heard.last().map(String::as_str), Some("ok" | "refused")) {
            heard.push(self.next().expect("an answer"));
        }
        heard
    }

    fn next(&self) -> Option<String> {
        self.heard.recv_timeout(Duration::from_secs(10)).ok()
    }

    fn quiet(&self) -> bool {
        (self.heard.recv_timeout(Duration::from_millis(500))).is_err()
    }
}

#[test]
fn every_client_hears_an_addon_added_wherever_it_was_added() {
    let mut place = Place::new("told");
    place.serve("open");
    let (mut a, b) = (place.join(), place.join());
    let list = a.ask("addons");
    assert!(
        list[0].starts_with("addon {\"id\":\"core\","),
        "{}",
        list[0]
    );
    assert_eq!(list[list.len() - 2..], ["always no", "ok"]);
    let soundfonts = "addon {\"id\":\"soundfonts\",\"title\":\"SoundFonts\",\"says\":\"Play SoundFont instruments\",\"on\":false,\"start\":false,\"stays\":false,\"desktop\":false,\"kinds\":[\"audio.soundfont\"],\"plugins\":[],\"surface\":null,\"opens\":[{\"ending\":\".sf2\",\"into\":\"audio.soundfont.font\",\"like\":null}],\"needs\":[]}";
    assert!(list.iter().any(|l| l == soundfonts), "{list:#?}");
    // Its patch uses an add-on that is off, and runs.
    assert_eq!(a.ask("check"), ["ok"]);

    assert_eq!(a.ask("addon add soundfonts"), ["ok"]);
    assert_eq!(a.next().as_deref(), Some("addons changed"));
    assert_eq!(b.next().as_deref(), Some("addons changed"));
    assert_eq!(a.ask("addon add soundfonts"), ["ok"]);
    assert_eq!(a.ask("addon remove clap"), ["ok"]);
    assert_eq!(a.ask("addon always on"), ["ok"]);
    assert_eq!(a.next().as_deref(), Some("addons changed"));
    assert_eq!(b.next().as_deref(), Some("addons changed"));
    let on = soundfonts.replace("\"on\":false", "\"on\":true");
    let list = a.ask("addons");
    assert!(list.contains(&on) && list.contains(&"always yes".to_string()));
    for refused in ["addon add nope", "addon remove core", "addon add", "addon"] {
        let said = a.ask(refused);
        assert!(
            said.len() == 2 && said[0].starts_with("why "),
            "{refused}: {said:?}"
        );
    }
    assert!(b.quiet(), "told of what changed nothing");
    // Not an edit: the patch and its log hold nothing of it.
    assert_eq!(
        std::fs::read_to_string(place.dir.join("p.oj")).unwrap(),
        PATCH
    );

    // In a terminal, while the patch is served; what this `oj` does not know stays.
    let file = place.file();
    let text = std::fs::read_to_string(&file).unwrap();
    assert_eq!(text, "add soundfonts\nalways\n");
    put(&file, &format!("{text}add from-a-newer-oj\n"));
    assert_eq!(b.next().as_deref(), Some("addons changed"));
    assert!(place.oj(&["addon", "remove", "timeline"]).0);
    assert_eq!(b.next().as_deref(), Some("addons changed"));
    let text = std::fs::read_to_string(&file).unwrap();
    assert!(text.contains("add from-a-newer-oj\nremove timeline\n"));

    // A file that does not read is said, and never taken for an empty one.
    put(&file, "add\n");
    let why = b.next().unwrap();
    assert!(
        why.starts_with("problem ") && why.contains("line 1"),
        "{why}"
    );
    assert_eq!(b.next().as_deref(), Some("addons changed"));
    let (ok, said) = place.oj(&["addon", "add", "clap"]);
    assert!(!ok && said.contains("line 1"), "{said}");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "add\n");
}

#[test]
fn a_change_made_right_after_another_is_heard_too() {
    let mut place = Place::new("at-once");
    place.serve("open");
    let mut a = place.join();
    a.ask("addons");
    assert_eq!(a.ask("addon add clap"), ["ok"]);
    put(&place.file(), "");
    assert_eq!(a.next().as_deref(), Some("addons changed"));
    assert_eq!(a.next().as_deref(), Some("addons changed"));
    let list = a.ask("addons");
    let clap = list.iter().find(|l| l.contains("\"id\":\"clap\""));
    assert!(clap.unwrap().contains("\"on\":false"), "{list:#?}");
}

#[test]
fn always_leaves_an_addon_of_the_same_name_as_its_word() {
    let place = Place::new("always");
    std::fs::create_dir_all(place.file().parent().unwrap()).unwrap();
    std::fs::write(place.file(), "add on\nremove off\n").unwrap();
    let kept = || std::fs::read_to_string(place.file()).unwrap();
    assert!(place.oj(&["addon", "always", "on"]).0);
    assert_eq!(kept(), "add on\nremove off\nalways\n");
    assert!(place.oj(&["addon", "always", "off"]).0);
    assert_eq!(kept(), "add on\nremove off\n");
}

#[test]
fn the_locked_mode_changes_no_addon() {
    let place = Place::new("locked");
    let out = (place.command(&["addon", "add", "clap"], "locked").output()).unwrap();
    assert!(!out.status.success());
    assert!(!Path::new(&place.file()).exists());
}

#[test]
fn a_kind_names_its_addon_unless_it_is_the_projects_own() {
    let place = Place::new("kinds");
    let own = place.dir.join("kinds/audio.saw");
    std::fs::create_dir_all(&own).unwrap();
    std::fs::write(own.join("kind.oj"), "kind audio.saw\nout v value\n").unwrap();
    std::fs::write(own.join("kind.rs"), "pub struct State;\n").unwrap();
    std::fs::write(own.join("README.md"), "The project's own.\n").unwrap();
    let (ok, said) = place.oj(&["kinds", "p.oj", "--json"]);
    assert!(ok, "{said}");
    let line = |id: &str| {
        let head = format!("{{\"id\":\"{id}\"");
        said.lines().find(|l| l.contains(&head)).unwrap()
    };
    assert!(line("audio.soundfont").contains("\"addon\":\"soundfonts\""));
    assert!(line("timeline.track").contains("\"addon\":\"timeline\""));
    assert!(!line("audio.saw").contains("\"addon\""));
}
