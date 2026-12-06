//! Print the name of every window on the root window of the display that
//! `DISPLAY` names, one a line: a test looks for a plugin's editor this way.
//! Exits with 1 when no display can be reached.

fn main() {
    let Some(connection) = oj_plugtest::x11::Xlib::load().and_then(oj_plugtest::x11::Xlib::connect)
    else {
        eprintln!("no display");
        std::process::exit(1);
    };
    for name in connection.names() {
        println!("{name}");
    }
}
