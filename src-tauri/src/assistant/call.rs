//! The line of a voice call with the assistant: what the microphone of the
//! patch hears goes there, and what it says comes back, both all the time, so
//! that either may speak while the other does.
//!
//! Codex makes the call, on the sign-in it has, and hands over an offer and
//! an answer (`thread/realtime/start`); between the two the sound goes
//! straight from here to OpenAI, over WebRTC. Nothing of who calls is seen
//! here. The page brings the sound from the patch and back into it.

use std::collections::VecDeque;
use std::io::ErrorKind;
use std::net::{SocketAddr, UdpSocket};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use base64::prelude::{Engine as _, BASE64_STANDARD};
use ropus::{Application, Channels, DecodeMode, Decoder, Encoder};
use serde_json::{json, Value};
use str0m::change::{SdpAnswer, SdpPendingOffer};
use str0m::media::{Direction, Frequency, MediaKind, MediaTime, Mid};
use str0m::net::{Protocol, Receive};
use str0m::{Candidate, Event, IceConnectionState, Input, Output, Rtc};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter};

use super::{lock, Assistants};

/// What the page hears of the line: a piece of the voice, or that it is over.
const EVENT: &str = "assistant-call";

const RATE: u32 = 48_000;
/// 20 milliseconds, one packet of it.
const PIECE: usize = 960;
const EACH: Duration = Duration::from_millis(20);
/// Of the microphone no more than this waits, in samples: what is later than
/// that is not heard late, but left out.
const MOST: usize = RATE as usize / 4;
/// How long it may take until both hear each other.
const UP_WITHIN: Duration = Duration::from_secs(20);
/// Quieter than this it does not speak, and after so many quiet pieces they
/// are kept back: the two clocks never agree, and a pause is where that is
/// made good.
const QUIET: i16 = 12;
const PAUSE: u32 = 25;

enum Say {
    Answer(String),
    End,
}

struct Line {
    say: mpsc::Sender<Say>,
    microphone: Arc<Mutex<VecDeque<i16>>>,
}

impl Drop for Line {
    fn drop(&mut self) {
        let _ = self.say.send(Say::End);
    }
}

/// The one line there is, or none.
#[derive(Default)]
pub struct Call(Mutex<Option<Line>>, AtomicU64);

/// What the page is told of a line it took up.
#[derive(serde::Serialize)]
pub struct Offered {
    /// Which one it is: what comes from there names it.
    line: u64,
    sdp: String,
}

impl Call {
    pub fn close(&self) {
        lock(&self.0).take();
    }

    /// Take up the line. Returns what is offered to the other side; `hear` is
    /// told what comes from there, at `rate`.
    fn open(&self, rate: u32, hear: impl Fn(Value) + Send + 'static) -> Result<String, String> {
        self.close();
        let (say, told) = mpsc::channel();
        let microphone = Arc::new(Mutex::new(VecDeque::new()));
        let (tell, offered) = mpsc::channel();
        let from = microphone.clone();
        std::thread::Builder::new()
            .name("oj-call".into())
            .spawn(move || {
                let mut end = match End::new(from, rate) {
                    Ok((end, offer)) => {
                        let _ = tell.send(Ok(offer));
                        end
                    }
                    Err(why) => return drop(tell.send(Err(why))),
                };
                let why = end.run(&told, &hear).err().unwrap_or_default();
                hear(json!({ "ended": why }));
            })
            .map_err(|e| e.to_string())?;
        let offer = offered.recv().map_err(|e| e.to_string())??;
        *lock(&self.0) = Some(Line { say, microphone });
        Ok(offer)
    }

    fn answer(&self, sdp: String) -> Result<(), String> {
        let line = lock(&self.0);
        let line = line.as_ref().ok_or("There is no call.")?;
        line.say.send(Say::Answer(sdp)).map_err(|e| e.to_string())
    }

    fn hear(&self, sound: &[u8]) {
        let line = lock(&self.0);
        let Some(line) = line.as_ref() else { return };
        let mut waits = lock(&line.microphone);
        let (samples, _) = sound.as_chunks::<2>();
        waits.extend(samples.iter().map(|b| i16::from_le_bytes(*b)));
        let late = waits.len().saturating_sub(MOST);
        waits.drain(..late);
    }
}

/// Our end of it.
struct End {
    rtc: Rtc,
    socket: UdpSocket,
    here: SocketAddr,
    mid: Mid,
    offered: Option<SdpPendingOffer>,
    up: bool,
    microphone: Arc<Mutex<VecDeque<i16>>>,
    encoder: Encoder,
    decoder: Decoder,
    sent: u64,
    voice: Voice,
}

/// The address this computer has on its way to the world. Nothing is sent.
fn address() -> std::io::Result<SocketAddr> {
    let socket = UdpSocket::bind("0.0.0.0:0")?;
    if socket.connect("1.1.1.1:443").is_err() {
        // On no network it reaches itself, and the call says why it fails.
        return Ok(([127, 0, 0, 1], 0).into());
    }
    socket.local_addr()
}

impl End {
    fn new(microphone: Arc<Mutex<VecDeque<i16>>>, rate: u32) -> Result<(End, String), String> {
        let said = |e: &dyn std::fmt::Display| format!("The call did not start: {e}");
        let ip = address().map_err(|e| said(&e))?.ip();
        let socket = UdpSocket::bind((ip, 0)).map_err(|e| said(&e))?;
        let here = socket.local_addr().map_err(|e| said(&e))?;
        let mut rtc = Rtc::builder()
            .clear_codecs()
            .enable_opus(true, false)
            .build(Instant::now());
        rtc.add_local_candidate(Candidate::host(here, "udp").map_err(|e| said(&e))?);
        let mut change = rtc.sdp_api();
        let mid = change.add_media(MediaKind::Audio, Direction::SendRecv, None, None, None);
        // Where it says what happens in the call. Codex hears that too, so it
        // is not read here, but no call is taken without it.
        change.add_channel("oai-events".into());
        let (offer, offered) = change.apply().ok_or("The call did not start.")?;
        let encoder = Encoder::builder(RATE, Channels::Mono, Application::Voip)
            .build()
            .map_err(|e| said(&e))?;
        let decoder = Decoder::new(RATE, Channels::Mono).map_err(|e| said(&e))?;
        let end = End {
            rtc,
            socket,
            here,
            mid,
            offered: Some(offered),
            up: false,
            microphone,
            encoder,
            decoder,
            sent: 0,
            voice: Voice::new(rate),
        };
        Ok((end, offer.to_sdp_string()))
    }

    /// Until one of the two ends it. An error says why it broke off.
    fn run(&mut self, told: &mpsc::Receiver<Say>, hear: &impl Fn(Value)) -> Result<(), String> {
        let lost = |e: &dyn std::fmt::Display| format!("The call broke off: {e}");
        let began = Instant::now();
        let mut next = began;
        let mut packet = vec![0; 2000];
        loop {
            // All it wants done before anything else is asked of it.
            let due = loop {
                match self.rtc.poll_output().map_err(|e| lost(&e))? {
                    Output::Timeout(due) => break due,
                    Output::Transmit(out) => {
                        // One that is lost is one that is lost: it is sent anew where that matters.
                        let _ = self.socket.send_to(&out.contents, out.destination);
                    }
                    Output::Event(Event::Connected) => {
                        self.up = true;
                        next = Instant::now();
                        hear(json!({ "up": true }));
                    }
                    Output::Event(Event::IceConnectionStateChange(
                        IceConnectionState::Disconnected,
                    )) => return Err("The call broke off.".into()),
                    Output::Event(Event::MediaData(data)) => {
                        let mut heard = [0; PIECE * 6];
                        // A packet that is broken is passed over.
                        if let Ok(n) =
                            (self.decoder).decode(&data.data, &mut heard, DecodeMode::Normal)
                            && let Some(sound) = self.voice.piece(&heard[..n])
                        {
                            hear(json!({ "sound": sound }));
                        }
                    }
                    Output::Event(_) => {}
                }
            };
            match told.try_recv() {
                Ok(Say::Answer(sdp)) => {
                    let answer = SdpAnswer::from_sdp_string(&sdp).map_err(|e| lost(&e))?;
                    let offered = self.offered.take().ok_or("It was answered twice.")?;
                    (self.rtc.sdp_api().accept_answer(offered, answer)).map_err(|e| lost(&e))?;
                    continue;
                }
                Ok(Say::End) | Err(mpsc::TryRecvError::Disconnected) => {
                    return Ok(());
                }
                Err(mpsc::TryRecvError::Empty) => {}
            }
            if !self.rtc.is_alive() {
                return Ok(());
            }
            let now = Instant::now();
            if !self.up && now - began > UP_WITHIN {
                return Err("The call did not come through.".into());
            }
            if self.up && now >= next {
                next = (next + EACH).max(now - EACH * 5);
                self.speak(now).map_err(|e| lost(&e))?;
                continue;
            }
            let wait = due.saturating_duration_since(now).min(match self.up {
                true => next - now,
                false => EACH,
            });
            let wait = wait.max(Duration::from_millis(1));
            self.socket
                .set_read_timeout(Some(wait))
                .map_err(|e| lost(&e))?;
            let input = match self.socket.recv_from(&mut packet) {
                Ok((n, source)) => {
                    let Ok(contents) = packet[..n].try_into() else {
                        continue;
                    };
                    Input::Receive(
                        Instant::now(),
                        Receive {
                            proto: Protocol::Udp,
                            source,
                            destination: self.here,
                            contents,
                        },
                    )
                }
                // On Windows a port that is closed over there is told here.
                Err(e)
                    if matches!(
                        e.kind(),
                        ErrorKind::WouldBlock | ErrorKind::TimedOut | ErrorKind::ConnectionReset
                    ) =>
                {
                    Input::Timeout(Instant::now())
                }
                Err(e) => return Err(lost(&e)),
            };
            self.rtc.handle_input(input).map_err(|e| lost(&e))?;
        }
    }

    /// Send the next 20 milliseconds of the microphone, or of silence.
    fn speak(&mut self, now: Instant) -> Result<(), String> {
        let mut piece = [0; PIECE];
        {
            let mut waits = lock(&self.microphone);
            for (to, from) in piece
                .iter_mut()
                .zip(std::iter::from_fn(|| waits.pop_front()))
            {
                *to = from;
            }
        }
        let mut packet = [0; 1200];
        let n = (self.encoder.encode(&piece, &mut packet)).map_err(|e| e.to_string())?;
        let time = MediaTime::new(self.sent * PIECE as u64, Frequency::FORTY_EIGHT_KHZ);
        self.sent += 1;
        let writer = self.rtc.writer(self.mid).ok_or("nobody listens")?;
        let how = writer.payload_params().next().map(|params| params.pt());
        writer
            .write(how.ok_or("nobody listens")?, now, time, &packet[..n])
            .map_err(|e| e.to_string())
    }
}

/// What comes from there, as the patch takes it.
struct Voice {
    /// How many samples of the line one of the patch lasts.
    step: f64,
    at: f64,
    last: f32,
    quiet: u32,
}

impl Voice {
    fn new(rate: u32) -> Voice {
        Voice {
            step: f64::from(RATE) / f64::from(rate.max(8000)),
            at: 0.0,
            last: 0.0,
            quiet: PAUSE,
        }
    }

    /// The piece as 32-bit floats in base64, or nothing in a pause.
    fn piece(&mut self, heard: &[i16]) -> Option<String> {
        self.quiet = match heard
            .iter()
            .all(|s| s.unsigned_abs() < QUIET.unsigned_abs())
        {
            true => self.quiet.saturating_add(1),
            false => 0,
        };
        if self.quiet > PAUSE {
            self.last = 0.0;
            return None;
        }
        // Between two samples it is a straight line: plenty for a voice.
        let sample = |n: usize| match n {
            0 => self.last,
            n => f32::from(heard[n - 1]) / 32_768.0,
        };
        let mut made = Vec::with_capacity(heard.len() * 4);
        while self.at < heard.len() as f64 {
            let first = self.at as usize;
            let (a, b) = (sample(first), sample(first + 1));
            let between = (self.at - first as f64) as f32;
            made.extend_from_slice(&(a + (b - a) * between).to_le_bytes());
            self.at += self.step;
        }
        self.at -= heard.len() as f64;
        self.last = heard.last().map_or(0.0, |s| f32::from(*s) / 32_768.0);
        Some(BASE64_STANDARD.encode(made))
    }
}

/// Take up the line for a call, and get what is offered to the other side.
/// `rate` is what the patch runs at.
#[tauri::command(async)]
pub fn assistant_call_open(
    app: AppHandle,
    state: tauri::State<'_, Assistants>,
    rate: u32,
) -> Result<Offered, String> {
    let line = state.call.1.fetch_add(1, Ordering::Relaxed) + 1;
    let sdp = state.call.open(rate, move |mut heard| {
        heard["line"] = json!(line);
        let _ = app.emit(EVENT, heard);
    })?;
    Ok(Offered { line, sdp })
}

/// What the other side answered.
#[tauri::command(async)]
pub fn assistant_call_answer(
    state: tauri::State<'_, Assistants>,
    sdp: String,
) -> Result<(), String> {
    state.call.answer(sdp)
}

/// What the microphone hears: 16-bit samples, one channel, 48 kHz.
#[tauri::command]
pub fn assistant_call_hear(
    state: tauri::State<'_, Assistants>,
    request: Request<'_>,
) -> Result<(), String> {
    match request.body() {
        InvokeBody::Raw(sound) => state.call.hear(sound),
        InvokeBody::Json(_) => return Err("a sound is sent as its bytes".into()),
    }
    Ok(())
}

#[tauri::command(async)]
pub fn assistant_call_close(state: tauri::State<'_, Assistants>) {
    state.call.close();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn floats(sound: &str) -> Vec<f32> {
        let bytes = BASE64_STANDARD.decode(sound).unwrap();
        let (each, _) = bytes.as_chunks::<4>();
        each.iter().map(|b| f32::from_le_bytes(*b)).collect()
    }

    #[test]
    fn a_voice_comes_at_the_rate_of_the_patch_without_a_seam() {
        for rate in [44_100, 48_000, 96_000] {
            let mut voice = Voice::new(rate);
            // A slope: any seam between two pieces is a step in it.
            let all: Vec<i16> = (0..PIECE as i16 * 10).map(|n| n + 100).collect();
            let made: Vec<f32> = all
                .chunks(PIECE)
                .flat_map(|piece| floats(&voice.piece(piece).unwrap()))
                .collect();
            let wanted = all.len() as f64 * f64::from(rate) / f64::from(RATE);
            assert!((made.len() as f64 - wanted).abs() < 2.0, "{rate}");
            let slope = RATE as f32 / rate as f32 / 32_768.0;
            for two in made[3..].windows(2) {
                assert!((two[1] - two[0] - slope).abs() < slope * 0.05, "{rate}");
            }
        }
    }

    #[test]
    fn a_long_pause_is_kept_back_and_a_short_one_is_not() {
        let mut voice = Voice::new(RATE);
        assert!(voice.piece(&[0; PIECE]).is_none(), "before the first word");
        assert!(voice.piece(&[900; PIECE]).is_some());
        let pause = (0..60).filter(|_| voice.piece(&[1; PIECE]).is_some());
        assert_eq!(pause.count(), PAUSE as usize);
        assert!(voice.piece(&[900; PIECE]).is_some());
    }

    /// Both ends on this computer: what is said at one is heard at the other.
    #[test]
    fn two_ends_hear_each_other() {
        use str0m::change::SdpOffer;
        let call = Call::default();
        let (tell, heard) = mpsc::channel();
        let offer = call.open(RATE, move |what| drop(tell.send(what))).unwrap();

        let microphone = Arc::new(Mutex::new(VecDeque::new()));
        let (mut far, _) = End::new(microphone.clone(), RATE).unwrap();
        // The far end takes the offer and makes none.
        far.rtc = Rtc::builder()
            .clear_codecs()
            .enable_opus(true, false)
            .build(Instant::now());
        far.rtc
            .add_local_candidate(Candidate::host(far.here, "udp").unwrap());
        let named = offer.lines().find_map(|line| line.strip_prefix("a=mid:"));
        far.mid = named.unwrap().trim().into();
        let offer = SdpOffer::from_sdp_string(&offer).unwrap();
        let answer = far.rtc.sdp_api().accept_offer(offer).unwrap();
        call.answer(answer.to_sdp_string()).unwrap();
        let (end, told) = mpsc::channel();
        let there = std::thread::spawn(move || {
            let loudest = Mutex::new(0.0_f32);
            let ran = far.run(&told, &|what: Value| {
                if let Some(sound) = what["sound"].as_str() {
                    let mut most = lock(&loudest);
                    *most = floats(sound).iter().fold(*most, |m, s| m.max(s.abs()));
                }
            });
            ran.unwrap();
            loudest.into_inner().unwrap()
        });
        let tone = |n: usize| if n % 100 < 50 { 9000 } else { -9000 };
        let began = Instant::now();
        let (mut up, mut loud) = (false, 0.0_f32);
        let mut n = 0;
        while began.elapsed() < Duration::from_secs(8) && !(up && loud > 0.1 && n > 40 * PIECE) {
            if let Ok(what) = heard.recv_timeout(EACH) {
                up |= what["up"] == true;
                if let Some(sound) = what["sound"].as_str() {
                    loud = floats(sound).iter().fold(loud, |m, s| m.max(s.abs()));
                }
            }
            let piece: Vec<i16> = (n..n + PIECE).map(tone).collect();
            n += PIECE;
            lock(&microphone).extend(&piece);
            call.hear(
                &piece
                    .iter()
                    .flat_map(|s| s.to_le_bytes())
                    .collect::<Vec<_>>(),
            );
        }
        assert!(up && loud > 0.1, "up: {up}, loud: {loud}");
        end.send(Say::End).unwrap();
        assert!(there.join().unwrap() > 0.1, "the far end hears it too");
        call.close();
    }
}
