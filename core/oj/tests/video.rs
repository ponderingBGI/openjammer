//! Live video in a served patch (`video.in`, `video.out`), with a program
//! that speaks as `oj-video` does in its place, so that no test needs a
//! camera. That program itself is tested where it is.
//!
//! The clients here meet the engine at its socket file, which Windows has not.
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

/// A stand-in for `oj-video`: it notes what it was started with, gives one
/// frame of two pixels whose first red byte is the length of the name, and
/// keeps what it is sent.
const STAND_IN: &str = r#"#!/bin/sh
echo "$*" >> "$OJ_TEST_DIR/started"
case "$1" in
look) printf 'sources 2\nCam one\nOBS Virtual Camera\n' ;;
in)
    [ "$3" = broken ] && { echo "said no such camera"; exit 1; }
    printf 'said %s 2x1\nframe 2 1\n' "$3"
    printf "\\$(printf %03o ${#3})\002\003\377\004\005\006\377"
    ;;
out)
    echo 'seen 1'
    head -c 18 > "$OJ_TEST_DIR/sent"
    # The first one crashes.
    [ -e "$OJ_TEST_DIR/crashed" ] || { touch "$OJ_TEST_DIR/crashed"; exit 1; }
    touch "$OJ_TEST_DIR/again" ;;
esac
# Its output stays open for as long as its input is.
exec 3>&1
exec cat > /dev/null
"#;

struct Stage {
    dir: PathBuf,
    patch: String,
    engine: std::process::Child,
}

impl Stage {
    fn new(name: &str, patch: &str) -> Stage {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("oj-video-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let helper = dir.join("oj-video");
        std::fs::write(&helper, STAND_IN).unwrap();
        std::fs::set_permissions(&helper, std::fs::Permissions::from_mode(0o755)).unwrap();
        let file = dir.join("live.oj");
        std::fs::write(&file, patch).unwrap();
        let engine = Command::new(env!("CARGO_BIN_EXE_oj"))
            .arg("serve")
            .arg(&file)
            .env("OJ_STORE", "")
            .env("OJ_VIDEO", &helper)
            .env("OJ_TEST_DIR", &dir)
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("oj serve starts");
        let patch = file.display().to_string();
        let stage = Stage { dir, patch, engine };
        stage.until("the engine listens", || {
            Path::new(&format!("{}.sock", stage.patch)).exists()
        });
        stage
    }

    fn tell(&self, line: &str) -> String {
        let told = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(["tell", &self.patch, line])
            .output()
            .expect("oj tell runs");
        String::from_utf8_lossy(&told.stdout).into_owned()
    }

    fn read(&self, name: &str) -> Vec<u8> {
        std::fs::read(self.dir.join(name)).unwrap_or_default()
    }

    fn until(&self, what: &str, mut is: impl FnMut() -> bool) {
        let since = Instant::now();
        while !is() {
            assert!(since.elapsed() < Duration::from_secs(60), "never: {what}");
            std::thread::sleep(Duration::from_millis(30));
        }
    }

    /// Wait until an answer to `line` holds `part`.
    fn hears(&self, line: &str, part: &str) {
        self.until(&format!("{line}: {part}"), || {
            self.tell(line).contains(part)
        });
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        let _ = self.engine.kill();
        let _ = self.engine.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn a_camera_is_a_picture_and_a_picture_reaches_another_program() {
    let stage = Stage::new(
        "through",
        "node cam video.in from=\"Cam\"\nnode out video.out name=\"Stage left\"\n\
         wire cam.picture -> out.picture\n",
    );
    // 3, 2, 3, 255 and 4, 5, 6, 255.
    stage.hears("pixels cam.picture", "2x1 AwID/wQFBv8=");
    stage.hears("watch cam.said", "Cam 2x1");
    stage.hears("watch out.seen", "out.seen 1");
    let sent = b"frame 2 1\n\x03\x02\x03\xff\x04\x05\x06\xff";
    stage.until("the picture is sent", || stage.read("sent") == sent);
    // The program ended after that frame, and the next one is given it again:
    // a picture that stands still is seen by who comes later too.
    stage.until("it is sent again", || stage.dir.join("again").exists());
    assert_eq!(stage.read("sent"), sent);
    let started = String::from_utf8(stage.read("started")).unwrap();
    assert!(started.contains("in 1280 Cam\n"), "{started}");
    assert!(started.contains("out Stage left\n"), "{started}");
}

#[test]
fn another_source_is_taken_and_a_frame_held() {
    let stage = Stage::new("change", "node cam video.in from=\"Cam\"\n");
    stage.hears("pixels cam.picture", "2x1 AwID");
    stage.tell("set cam.from \"Another\"");
    stage.hears("pixels cam.picture", "2x1 BwID");
    // Held: the next source comes in only once it is live again.
    stage.tell("set cam.live 0");
    stage.tell("set cam.from \"Cam\"");
    stage.until("the first is started again", || {
        String::from_utf8_lossy(&stage.read("started"))
            .matches("in 1280 Cam\n")
            .count()
            == 2
    });
    std::thread::sleep(Duration::from_millis(200));
    assert!(stage.tell("pixels cam.picture").contains("2x1 BwID"));
    stage.tell("set cam.live 1");
    stage.hears("pixels cam.picture", "2x1 AwID");
}

#[test]
fn a_source_that_fails_says_why_and_keeps_the_last_frame() {
    let stage = Stage::new("fails", "node cam video.in from=\"Cam\"\n");
    stage.hears("pixels cam.picture", "2x1 AwID");
    stage.tell("set cam.from \"broken\"");
    stage.hears("watch cam.said", "no such camera");
    assert!(stage.tell("pixels cam.picture").contains("2x1 AwID"));
    // It is tried again, and what the node says stays.
    stage.until("it is tried again", || {
        String::from_utf8_lossy(&stage.read("started"))
            .matches("broken")
            .count()
            >= 2
    });
    assert!(stage.tell("watch cam.said").contains("no such camera"));
}

#[test]
fn the_sources_are_listed_once_asked_for() {
    let stage = Stage::new("list", "node cam video.in\n");
    stage.hears("videos", "video Cam one\nvideo OBS Virtual Camera\n");
}
