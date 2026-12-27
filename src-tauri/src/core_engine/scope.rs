//! A unit of its own for the engine (Linux).
//!
//! Desktops start each app in a unit of the person's systemd, and what the app
//! starts is in that unit too. Two things then end the engine though nothing
//! is wrong with it: the system runs out of memory and kills one process, the
//! page or a plugin with large sounds, on which systemd stops all the others
//! of the unit; and an app that was started as a plain service crashes, on
//! which systemd ends what is left of it. So the engine, and the plugin hosts
//! it starts, are put in a scope beside the app's unit, one in which a process
//! that is killed leaves the others alone.

use zbus::blocking::Connection;
use zbus::zvariant::Value;

/// Give the engine that just started a unit of its own. It plays the same
/// without one, so nothing waits for this: it is asked for on a thread, and
/// one that cannot be had is a line in the log.
pub fn own(engine: u32) {
    let Some(slice) = std::fs::read_to_string("/proc/self/cgroup")
        .ok()
        .and_then(|cgroups| slice_of(&cgroups))
    else {
        return;
    };
    let asked = std::thread::Builder::new()
        .name("oj-scope".into())
        .spawn(move || {
            // A scope takes the rule for memory from systemd 253 on, and an
            // older one refuses it all for a word it does not know.
            let asked = ask(engine, &slice, true).or_else(|_| ask(engine, &slice, false));
            if let Err(e) = asked {
                tracing::warn!(target: "core", "the engine has no unit of its own: {e}");
            }
        });
    if let Err(e) = asked {
        tracing::warn!(target: "core", "the engine has no unit of its own: {e}");
    }
}

/// The slice the app's unit is in, where the person's systemd started it: the
/// engine stays in it. None in a
/// terminal's session, whose processes systemd leaves alone.
fn slice_of(cgroups: &str) -> Option<String> {
    let path = cgroups.lines().find_map(|line| line.strip_prefix("0::"))?;
    let (_, own) = path.split_once("/user@")?;
    let slice = own.split('/').rfind(|unit| unit.ends_with(".slice"));
    Some(slice.unwrap_or("app.slice").to_string())
}

fn ask(engine: u32, slice: &str, alone: bool) -> zbus::Result<()> {
    let name = format!("openjammer-engine-{engine}.scope");
    let mut properties = vec![
        ("Description", Value::from("OpenJammer's sound")),
        ("PIDs", Value::from(vec![engine])),
        ("Slice", Value::from(slice)),
        // A name is free again when its engine failed.
        ("CollectMode", Value::from("inactive-or-failed")),
    ];
    if alone {
        properties.push(("OOMPolicy", Value::from("continue")));
        // What the sound is made of stays in memory: a block of it that waits
        // for the disk is heard as a gap.
        properties.push(("MemorySwapMax", Value::from(0u64)));
    }
    let others: [(&str, Vec<(&str, Value)>); 0] = [];
    Connection::session()?.call_method(
        Some("org.freedesktop.systemd1"),
        "/org/freedesktop/systemd1",
        Some("org.freedesktop.systemd1.Manager"),
        "StartTransientUnit",
        &(name, "fail", &properties[..], &others[..]),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_engine_stays_in_the_slice_of_the_app() {
        let slice = |path: &str| slice_of(&format!("9:name=systemd:/x\n0::{path}\n"));
        let user = "/user.slice/user-1000.slice/user@1000.service";
        // Started by a launcher under uwsm, by GNOME or KDE, and by hand.
        let uwsm = slice(&format!(
            "{user}/app.slice/app-graphical.slice/app-Hyprland-openjammer-1.scope"
        ));
        assert_eq!(uwsm.as_deref(), Some("app-graphical.slice"));
        let app = slice(&format!("{user}/app.slice/app-openjammer@1.service"));
        assert_eq!(app.as_deref(), Some("app.slice"));
        assert_eq!(
            slice(&format!("{user}/init.scope")).as_deref(),
            Some("app.slice")
        );
        assert_eq!(
            slice("/user.slice/user-1000.slice/session-2.scope"),
            None,
            "a terminal's session is not the person's systemd's"
        );
        assert_eq!(slice("/"), None);
    }
}
