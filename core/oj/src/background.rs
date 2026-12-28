//! Work beside the sound: a scan, an export, a compiler. On a busy computer
//! it is what waits.

use std::process::{Child, Command};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};

/// Have the calling thread, and every thread and process it starts from now
/// on, give way to everything else that wants the processor. Call it first
/// thing on a thread of the work's own: it cannot be taken back.
///
/// Linux only. There a priority is a thread's own; on macOS this call would
/// slow down the whole engine, the sound with it.
pub fn give_way() {
    #[cfg(target_os = "linux")]
    if std::env::var_os("OJ_FOREGROUND").is_none() {
        let _ = rustix::process::setpriority_process(None, 19);
    }
}

/// Start a program beside the sound, a worker or a compiler, so that it gives
/// way ([`give_way`]), from one thread that lasts as long as the engine. A
/// confined one asks the system to tell it to stop when the thread that
/// started it ends (Linux's parent-death signal), and that is meant to be when
/// the engine ends, not when a thread that ran a job does.
pub(crate) fn spawn(mut command: Command) -> std::io::Result<Child> {
    type Ask = (Command, Sender<std::io::Result<Child>>);
    type Starter = Mutex<Sender<Ask>>;
    static STARTER: OnceLock<Option<Starter>> = OnceLock::new();
    let starter = STARTER.get_or_init(|| {
        let (ask, asked) = channel::<Ask>();
        std::thread::Builder::new()
            .name("oj-starter".to_string())
            .spawn(move || {
                give_way();
                for (mut command, answer) in asked {
                    let _ = answer.send(command.spawn());
                }
            })
            .ok()
            .map(|_| Mutex::new(ask))
    });
    if let Some(starter) = starter {
        let (answer, answered) = channel();
        let sent = starter
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .send((command, answer));
        match sent {
            Ok(()) => {
                return answered
                    .recv()
                    .unwrap_or_else(|_| Err(std::io::Error::other("the starter stopped")))
            }
            Err(back) => command = back.0 .0,
        }
    }
    // No thread could be made for it: started from this one.
    command.spawn()
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    #[test]
    fn what_is_started_in_the_background_gives_way_and_its_starter_does_not() {
        // The tests may be run in the background themselves.
        let before = rustix::process::getpriority_process(None).unwrap();
        let mut nice = std::process::Command::new("nice");
        nice.stdout(std::process::Stdio::piped());
        let said = super::spawn(nice).unwrap().wait_with_output().unwrap();
        assert_eq!(String::from_utf8_lossy(&said.stdout).trim(), "19");
        let mine = rustix::process::getpriority_process(None).unwrap();
        assert_eq!(mine, before);
    }
}
