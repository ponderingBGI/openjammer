//! Light over the network in a served patch (`light.show`, `light.out`),
//! with this test in the lamps' place.
//!
//! The clients here meet the engine at its socket file, which Windows has not.
#![cfg(unix)]

use std::net::UdpSocket;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

struct Stage {
    dir: PathBuf,
    patch: String,
    engine: std::process::Child,
}

impl Stage {
    fn new(patch: &str) -> Stage {
        let dir = std::env::temp_dir().join(format!("oj-light-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("live.oj");
        std::fs::write(&file, patch).unwrap();
        let engine = Command::new(env!("CARGO_BIN_EXE_oj"))
            .arg("serve")
            .arg(&file)
            .env("OJ_STORE", "")
            .stdout(std::process::Stdio::null())
            .spawn()
            .expect("oj serve starts");
        let patch = file.display().to_string();
        let since = Instant::now();
        while !Path::new(&format!("{patch}.sock")).exists() {
            assert!(since.elapsed() < Duration::from_secs(60), "it listens");
            std::thread::sleep(Duration::from_millis(30));
        }
        Stage { dir, patch, engine }
    }

    fn tell(&self, line: &str) -> String {
        let told = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(["tell", &self.patch, line])
            .output()
            .expect("oj tell runs");
        String::from_utf8_lossy(&told.stdout).into_owned()
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        let _ = self.engine.kill();
        let _ = self.engine.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// Wait for a packet that `is` right.
fn until(what: &str, socket: &UdpSocket, mut is: impl FnMut(&[u8]) -> bool) {
    let mut packet = [0; 1500];
    let since = Instant::now();
    while since.elapsed() < Duration::from_secs(60) {
        if let Ok(size) = socket.recv(&mut packet) {
            if is(&packet[..size]) {
                return;
            }
        }
    }
    panic!("never: {what}");
}

fn lamp(port: u16) -> UdpSocket {
    let socket = UdpSocket::bind(("127.0.0.1", port)).expect("nobody else takes light here");
    let wait = Some(Duration::from_secs(1));
    socket.set_read_timeout(wait).unwrap();
    socket
}

#[test]
fn lamps_on_the_network_show_what_the_patch_shows() {
    let (sacn, art_net) = (lamp(5568), lamp(6454));
    // Red and its opposite, on two lamps, from the third channel on.
    let stage = Stage::new(
        "node show light.show look=0 hue=0 spread=0.5 change=0 lamps=2 fade=0\n\
         node out light.out first=3 universe=7 to=\"127.0.0.1\"\n\
         wire show.picture -> out.picture\n",
    );
    until("the look", &sacn, |packet| {
        packet.len() == 638
            && packet[113..115] == [0, 7]
            && packet[126..135] == [0, 0, 255, 0, 0, 0, 255, 255, 0]
    });
    // A look that stands is said again before the lamps take it for gone.
    let mut last = Instant::now();
    for _ in 0..6 {
        until("the same look", &sacn, |packet| packet[128] == 255);
        assert!(last.elapsed() < Duration::from_millis(2400));
        last = Instant::now();
    }

    // One lamp stays with the singer when the show goes down.
    stage.tell("set show.singer 1");
    stage.tell("set show.level 0");
    until("the singer alone", &sacn, |packet| {
        packet[128..134] == [255, 184, 107, 0, 0, 0]
    });
    stage.tell("set out.level 0");
    until("dark", &sacn, |packet| packet[128..134] == [0; 6]);
    stage.tell("set out.level 1");

    stage.tell("set out.over 1");
    until("the end over sACN", &sacn, |packet| packet[112] == 0x40);
    until("the look over Art-Net", &art_net, |packet| {
        packet[..8] == *b"Art-Net\0"
            && packet[14..16] == [6, 0]
            && packet[20..23] == [255, 184, 107]
    });

    stage.tell("set out.to \"stage\"");
    let since = Instant::now();
    while !stage.tell("watch out.said").contains("is no address") {
        assert!(since.elapsed() < Duration::from_secs(60), "it says why");
    }
    stage.tell("set out.to \"127.0.0.1\"");
    until("the look again", &art_net, |packet| packet[20] == 255);

    // Without the node the lamps keep their look for a while.
    let gone = Instant::now();
    stage.tell("del out");
    until("dark once it is gone", &art_net, |packet| packet[20] == 0);
    assert!(gone.elapsed() >= Duration::from_secs(4));
}
