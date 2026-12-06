//! `oj-plughost`: the process a plugin runs in, beside the `oj` engine.
//!
//! A plugin is native code from someone else. It runs here and not in the
//! engine, so that when it crashes or hangs only this process goes, and the
//! engine plays on with the node stopped.
//!
//! Two ways to start it:
//!
//! - `oj-plughost probe <file>` loads one plugin file and prints what is in
//!   it, one line per plugin and one per parameter, then `end`. A scan starts
//!   one of these per file, so a file that crashes on loading takes only its
//!   own probe down.
//! - `oj-plughost serve` hosts plugins for an engine. Requests come on
//!   standard input and answers go to standard output, one line each with
//!   tab-separated fields; bytes follow a line that says how many. Audio and
//!   events never pass through here: each instance has a region of shared
//!   memory (`oj-wire`) and a thread of its own that waits on it.
//!
//! | Request | Answer |
//! |---|---|
//! | `open <n> <rate> <max block> <region> <plugin id> <file>` | `opened <n> <latency>` or `failed <n> <reason>` |
//! | `state-get <n>` | `state <n> <length>`, the bytes and a new line |
//! | `state-set <n> <length>`, the bytes and a new line | `ok <n>` or `failed <n> <reason>` |
//! | `close <n>` | `closed <n>` |
//!
//! When standard input closes, the engine has gone, and so does this.

use oj_wire::{kind, Region};
use ojhost::{HostedEvent, HostedPlugin, PluginDescriptor};
use std::collections::HashMap;
use std::io::{BufRead, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = match args
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .as_slice()
    {
        ["probe", file] => probe(Path::new(file)),
        ["serve"] => serve(),
        _ => {
            eprintln!("usage: oj-plughost probe <file> | oj-plughost serve");
            2
        }
    };
    std::process::exit(code);
}

/// A field of a line: tabs and new lines would split it, so they become
/// spaces.
fn field(text: &str) -> String {
    text.replace(['\t', '\n', '\r'], " ")
}

/// Print every plugin in a file, with its ports and parameters.
fn probe(file: &Path) -> i32 {
    let found = match ojhost::probe_candidate(file) {
        Ok(found) => found,
        Err(e) => {
            println!("failed\t{}", field(&e.to_string()));
            return 1;
        }
    };
    let mut out = String::new();
    for desc in &found {
        let main = |input: bool| -> u32 {
            let ports = desc.audio_ports.iter().filter(|p| p.is_input == input);
            let mut ports = ports.peekable();
            if ports.peek().is_none() {
                return match input {
                    true => desc.ports.audio_in as u32,
                    false => desc.ports.audio_out as u32,
                };
            }
            let ports: Vec<_> = ports.collect();
            let main = ports.iter().find(|p| p.is_main).unwrap_or(&ports[0]);
            main.channel_count
        };
        out.push_str(&format!(
            "plugin\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
            field(&desc.uid),
            field(&desc.name),
            field(&desc.vendor),
            u8::from(desc.is_instrument),
            main(true),
            main(false),
            desc.ports.audio_in,
            desc.ports.audio_out,
            desc.note_ports.audio_in,
            field(&desc.features.join(" ")),
        ));
        for (index, param) in desc.params.iter().enumerate() {
            out.push_str(&format!(
                "param\t{index}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
                param.id,
                param.flags,
                param.min,
                param.max,
                param.default,
                field(&param.unit),
                field(&param.name),
            ));
        }
    }
    out.push_str("end\n");
    print!("{out}");
    0
}

/// One plugin instance and the thread that runs its blocks.
struct Instance {
    region: Arc<Region>,
    plugin: Arc<Mutex<HostedPlugin>>,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Instance {
    fn close(mut self) {
        self.stop.store(true, Ordering::Relaxed);
        self.region.nudge();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        let mut plugin = self.plugin.lock().unwrap_or_else(|e| e.into_inner());
        plugin.stop_processing();
        plugin.deactivate();
    }
}

/// Run blocks of one instance as the engine posts them, until told to stop.
fn run(region: Arc<Region>, plugin: Arc<Mutex<HostedPlugin>>, stop: Arc<AtomicBool>) {
    let shape = region.shape();
    let block = shape.max_block as usize;
    let mut ins = vec![vec![0.0f32; block]; shape.ins as usize];
    let mut outs = vec![vec![0.0f32; block]; shape.outs as usize];
    let (n_ins, n_outs) = (ins.len(), outs.len());
    // A new region starts at block 0: the engine may post the first block
    // before this thread looks.
    let mut last = 0;
    while !stop.load(Ordering::Relaxed) {
        let Some(seq) = region.wait_request(last, Duration::from_millis(100)) else {
            continue;
        };
        last = seq;
        let frames = region.frames() as usize;
        let mut plugin = plugin.lock().unwrap_or_else(|e| e.into_inner());
        for i in 0..region.events() {
            let e = region.event(i);
            let at_frame = e.frame.min(frames.saturating_sub(1) as u32);
            let note = |on: bool| {
                let (port, channel, key, note_id) =
                    (0, e.b.min(15) as i16, e.a.min(127) as i16, -1);
                let velocity = e.value.clamp(0.0, 1.0);
                match on {
                    true => HostedEvent::NoteOn {
                        at_frame,
                        port,
                        channel,
                        key,
                        note_id,
                        velocity,
                    },
                    false => HostedEvent::NoteOff {
                        at_frame,
                        port,
                        channel,
                        key,
                        note_id,
                        velocity,
                    },
                }
            };
            let event = match e.kind {
                kind::PARAM if e.a <= u16::MAX as u32 && e.value.is_finite() => {
                    HostedEvent::Param {
                        at_frame,
                        id: e.a as u16,
                        value: e.value,
                    }
                }
                kind::NOTE_ON => note(true),
                kind::NOTE_OFF => note(false),
                _ => continue,
            };
            plugin.queue_event(event);
        }
        for (channel, buffer) in ins.iter_mut().enumerate() {
            region.read_in(channel, &mut buffer[..frames]);
        }
        {
            let mut in_refs: [&[f32]; oj_wire::MAX_CHANNELS as usize] =
                [&[]; oj_wire::MAX_CHANNELS as usize];
            for (slot, buffer) in in_refs.iter_mut().zip(&ins) {
                *slot = &buffer[..frames];
            }
            let mut out_refs: [&mut [f32]; oj_wire::MAX_CHANNELS as usize] =
                std::array::from_fn(|_| &mut [][..]);
            for (slot, buffer) in out_refs.iter_mut().zip(outs.iter_mut()) {
                *slot = &mut buffer[..frames];
            }
            plugin.process(&in_refs[..n_ins], &mut out_refs[..n_outs], frames);
        }
        drop(plugin);
        for (channel, buffer) in outs.iter().enumerate() {
            region.write_out(channel, &buffer[..frames]);
        }
        region.finish(seq);
    }
}

/// The host proper: take requests until the engine goes.
fn serve() -> i32 {
    let regions: Arc<Mutex<Vec<Arc<Region>>>> = Arc::default();
    // The engine tells a hung host from a busy one by this beat.
    let beating = Arc::clone(&regions);
    std::thread::spawn(move || loop {
        for region in beating.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            region.beat();
        }
        std::thread::sleep(Duration::from_millis(10));
    });
    let mut known: HashMap<(String, String), PluginDescriptor> = HashMap::new();
    let mut instances: HashMap<u32, Instance> = HashMap::new();
    let stdin = std::io::stdin();
    let mut input = stdin.lock();
    let stdout = std::io::stdout();
    let mut line = String::new();
    loop {
        line.clear();
        match input.read_line(&mut line) {
            Ok(0) | Err(_) => break,
            Ok(_) => {}
        }
        let words: Vec<&str> = line.trim_end_matches(['\n', '\r']).split('\t').collect();
        let answer = match words.as_slice() {
            ["open", n, rate, block, region, id, file] => {
                let n: u32 = n.parse().unwrap_or(0);
                match open(&mut known, rate, block, region, id, file) {
                    Ok(instance) => {
                        let latency = instance.region.latency();
                        regions
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .push(Arc::clone(&instance.region));
                        if let Some(old) = instances.insert(n, instance) {
                            old.close();
                        }
                        format!("opened\t{n}\t{latency}\n").into_bytes()
                    }
                    Err(why) => format!("failed\t{n}\t{}\n", field(&why)).into_bytes(),
                }
            }
            ["state-get", n] => match instances.get(&n.parse().unwrap_or(u32::MAX)) {
                Some(instance) => {
                    let plugin = instance.plugin.lock().unwrap_or_else(|e| e.into_inner());
                    let bytes = plugin.save_state_blob().bytes;
                    let mut answer = format!("state\t{n}\t{}\n", bytes.len()).into_bytes();
                    answer.extend_from_slice(&bytes);
                    answer.push(b'\n');
                    answer
                }
                None => format!("failed\t{n}\tno such instance\n").into_bytes(),
            },
            ["state-set", n, len] => {
                let len: usize = len.parse().unwrap_or(0);
                let mut bytes = vec![0u8; len + 1];
                if input.read_exact(&mut bytes).is_err() {
                    break;
                }
                bytes.pop();
                match instances.get(&n.parse().unwrap_or(u32::MAX)) {
                    Some(instance) => {
                        let mut plugin = instance.plugin.lock().unwrap_or_else(|e| e.into_inner());
                        match plugin.restore_state_checked(&bytes) {
                            true => format!("ok\t{n}\n").into_bytes(),
                            false => {
                                format!("failed\t{n}\tthe plugin refused the state\n").into_bytes()
                            }
                        }
                    }
                    None => format!("failed\t{n}\tno such instance\n").into_bytes(),
                }
            }
            ["close", n] => {
                if let Some(instance) = instances.remove(&n.parse().unwrap_or(u32::MAX)) {
                    let region = Arc::clone(&instance.region);
                    instance.close();
                    regions
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .retain(|r| !Arc::ptr_eq(r, &region));
                }
                format!("closed\t{n}\n").into_bytes()
            }
            _ => format!("failed\t0\tunknown request '{}'\n", field(line.trim())).into_bytes(),
        };
        let mut out = stdout.lock();
        if out.write_all(&answer).and_then(|()| out.flush()).is_err() {
            break;
        }
    }
    for (_, instance) in instances.drain() {
        instance.close();
    }
    0
}

/// Load a plugin, activate it and start the thread that runs its blocks.
fn open(
    known: &mut HashMap<(String, String), PluginDescriptor>,
    rate: &str,
    block: &str,
    region: &str,
    id: &str,
    file: &str,
) -> Result<Instance, String> {
    let rate: f32 = rate.parse().map_err(|_| "bad rate".to_string())?;
    let block: usize = block.parse().map_err(|_| "bad block".to_string())?;
    let key = (file.to_string(), id.to_string());
    if !known.contains_key(&key) {
        let found = ojhost::probe_candidate(Path::new(file)).map_err(|e| e.to_string())?;
        for desc in found {
            known.insert((file.to_string(), desc.uid.clone()), desc);
        }
    }
    let desc = known
        .get(&key)
        .ok_or_else(|| format!("{file} holds no plugin '{id}'"))?;
    let region = Region::open(Path::new(region)).map_err(|e| format!("{region}: {e}"))?;
    let shape = region.shape();
    if shape.ins != desc.ports.audio_in as u32 || shape.outs != desc.ports.audio_out as u32 {
        return Err(format!(
            "the plugin has {} channels in and {} out, not {} and {}: scan the plugins again",
            desc.ports.audio_in, desc.ports.audio_out, shape.ins, shape.outs
        ));
    }
    let mut plugin = HostedPlugin::load(desc, rate, block).map_err(|e| e.to_string())?;
    plugin.activate(rate, block);
    region.set_latency(plugin.latency_samples());
    let region = Arc::new(region);
    let plugin = Arc::new(Mutex::new(plugin));
    let stop = Arc::new(AtomicBool::new(false));
    let thread = {
        let (region, plugin, stop) = (Arc::clone(&region), Arc::clone(&plugin), Arc::clone(&stop));
        std::thread::Builder::new()
            .name("oj-plughost-audio".into())
            .spawn(move || run(region, plugin, stop))
            .map_err(|e| e.to_string())?
    };
    Ok(Instance {
        region,
        plugin,
        stop,
        thread: Some(thread),
    })
}
