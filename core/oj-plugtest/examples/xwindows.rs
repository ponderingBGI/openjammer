//! Print the name of every window on the root window of the display that
//! `DISPLAY` names, one a line: a test looks for a plugin's editor this way.
//! Exits with 1 when no display can be reached, and with 2 when the display
//! could not be asked: an empty list is then not taken for one.

fn main() {
    let Some(connection) = oj_plugtest::x11::Xlib::load().and_then(oj_plugtest::x11::Xlib::connect)
    else {
        eprintln!("no display");
        std::process::exit(1);
    };
    let Some(names) = connection.names() else {
        eprintln!("the display did not say which windows it has");
        std::process::exit(2);
    };
    for name in names {
        println!("{name}");
    }
}
