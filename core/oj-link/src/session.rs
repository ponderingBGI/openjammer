//! One place in a Link session, and the lines that speak of it.

use rusty_link::{AblLink, SessionState};
use std::io::{BufRead, Write};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::time::Duration;

/// How often the session is looked at for a change.
const LOOK: Duration = Duration::from_millis(5);

/// The session's beat is counted round this many beats: a whole number of
/// bars for every meter there is, and longer than any set (30 hours at 120).
const ROUND: f64 = 221_760.0;

/// Two ways to say where the beat falls that differ by less are the same.
const HAIR: f64 = 1e-4;

/// Something the engine asks for.
enum Ask {
    Clock(u64),
    Tempo(f64, i64),
    Place(f64, i64, f64),
    Playing(bool, i64),
}

fn read(line: &str) -> Option<Ask> {
    let words: Vec<&str> = line.split_whitespace().collect();
    let number = |word: &str| word.parse::<f64>().ok().filter(|n| n.is_finite());
    Some(match words.as_slice() {
        ["clock", n] => Ask::Clock(n.parse().ok()?),
        ["tempo", bpm, at] => Ask::Tempo(number(bpm)?, at.parse().ok()?),
        ["place", beat, at, bar] => Ask::Place(
            number(beat)?,
            at.parse().ok()?,
            number(bar).filter(|bar| *bar > 0.0)?,
        ),
        ["play", at] => Ask::Playing(true, at.parse().ok()?),
        ["stop", at] => Ask::Playing(false, at.parse().ok()?),
        _ => return None,
    })
}

/// What everyone in the session shares, at one moment.
struct Shared {
    now: i64,
    peers: u64,
    bpm: f64,
    beat: f64,
    playing: bool,
    since: i64,
}

impl Shared {
    fn of(link: &AblLink, state: &mut SessionState) -> Shared {
        link.capture_app_session_state(state);
        let now = link.clock_micros();
        Shared {
            now,
            peers: link.num_peers(),
            bpm: state.tempo(),
            beat: state.phase_at_time(now, ROUND),
            playing: state.is_playing(),
            since: state.time_for_is_playing(),
        }
    }

    /// Whether `next` says no more than that time went on.
    fn goes_on_as(&self, next: &Shared) -> bool {
        let passed = (next.now - self.now) as f64 / 60e6 * self.bpm;
        let off = next.beat - self.beat - passed;
        (off - (off / ROUND).round() * ROUND).abs() < HAIR
            && (self.peers, self.bpm, self.playing, self.since)
                == (next.peers, next.bpm, next.playing, next.since)
    }

    fn say(&self, clock: u64) -> std::io::Result<()> {
        let mut out = std::io::stdout().lock();
        writeln!(
            out,
            "session clock={clock} now={} peers={} bpm={} beat={} playing={} since={}",
            self.now, self.peers, self.bpm, self.beat, self.playing as u8, self.since
        )?;
        out.flush()
    }
}

/// Be in the session until the standard input ends.
pub fn run(bpm: f64) -> Result<(), String> {
    let link = AblLink::new(bpm);
    let mut state = SessionState::new();
    link.enable_start_stop_sync(true);
    link.enable(true);
    let (tell, asks) = channel();
    std::thread::spawn(move || {
        for line in std::io::stdin().lock().lines().map_while(Result::ok) {
            let Some(ask) = read(&line) else { continue };
            if tell.send(ask).is_err() {
                return;
            }
        }
    });
    let mut said = Shared::of(&link, &mut state);
    let mut wrote = said.say(0);
    while wrote.is_ok() {
        let mut clock = 0;
        match asks.recv_timeout(LOOK) {
            Ok(Ask::Clock(n)) => clock = n,
            Ok(ask) => {
                link.capture_app_session_state(&mut state);
                match ask {
                    Ask::Tempo(bpm, at) => state.set_tempo(bpm, at),
                    // With others there it would put them off their beat, or
                    // us on another one than they are on.
                    Ask::Place(..) if link.num_peers() > 0 => {}
                    Ask::Place(beat, at, bar) => state.request_beat_at_time(beat, at, bar),
                    Ask::Playing(playing, at) => state.set_is_playing(playing, at),
                    Ask::Clock(_) => {}
                }
                link.commit_app_session_state(&state);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        let now = Shared::of(&link, &mut state);
        if clock > 0 || !said.goes_on_as(&now) {
            wrote = now.say(clock);
            said = now;
        }
    }
    link.enable(false);
    Ok(())
}
