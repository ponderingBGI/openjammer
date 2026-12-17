//! The compiler that builds a `kind.rs`: the limits it runs in, and which
//! one it is (`OJ_RUSTC`).

use std::path::{Path, PathBuf};
use std::process::Command;

/// A folder of its own for one test.
struct Place(PathBuf);

impl Place {
    fn new(name: &str) -> Place {
        let dir = std::env::temp_dir().join(format!("oj-compile-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Place(dir)
    }

    fn path(&self, name: &str) -> String {
        self.0.join(name).display().to_string()
    }

    fn write(&self, name: &str, text: &str) -> String {
        let file = self.0.join(name);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, text).unwrap();
        file.display().to_string()
    }

    /// A program that is a shell script.
    #[cfg(unix)]
    fn script(&self, name: &str, text: &str) -> String {
        use std::os::unix::fs::PermissionsExt;
        let file = self.write(name, &format!("#!/bin/sh\n{text}"));
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        file
    }

    fn oj(&self, args: &[&str], env: &[(&str, &str)]) -> (bool, String) {
        let output = Command::new(env!("CARGO_BIN_EXE_oj"))
            .args(args)
            .current_dir(&self.0)
            .env("OJ_GRANTS", self.path("grants"))
            .env("OJ_BUILT", self.path("built"))
            .env("OJ_STORE", "")
            .env("OJ_TRUST", "open")
            .env_remove("OJ_RUSTC")
            .envs(env.iter().copied())
            .output()
            .expect("oj runs");
        let mut said = String::from_utf8_lossy(&output.stdout).into_owned();
        said.push_str(&String::from_utf8_lossy(&output.stderr));
        (output.status.success(), said)
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The helper that runs the compiler gives it, and the linker it starts,
/// 4096 MiB of address space at most.
#[cfg(target_os = "linux")]
#[test]
fn the_compiler_runs_in_an_address_space_of_4096_mib() {
    let place = Place::new("memory");
    // A toolchain whose rustc says the limit it was given.
    place.script("toolchain/bin/rustc", "ulimit -v\n");
    std::fs::create_dir_all(place.path("build")).unwrap();
    let (ok, said) = place.oj(
        &[
            "__compile",
            &place.path("toolchain"),
            &place.path("build"),
            "--version",
        ],
        &[],
    );
    assert!(ok, "{said}");
    let kib: u64 = said.lines().last().unwrap().trim().parse().unwrap();
    assert_eq!(kib, 4096 * 1024, "{said}");
}

const DC: &str = "kind test.dc\nin  level value default=0.5 min=0 max=1\nout audio stream\n";
const DC_RS: &str = "pub struct State;\n\npub fn process(_: &mut State, p: &Ports) {\n    let level = p.value(IN_LEVEL);\n    for sample in p.output(OUT_AUDIO) {\n        *sample = level;\n    }\n}\n";

/// A patch with one kind.rs kind that `oj build` has to build.
fn with_kind(place: &Place) -> String {
    place.write("kinds/test.dc/kind.oj", DC);
    place.write("kinds/test.dc/kind.rs", DC_RS);
    place.write("kinds/test.dc/README.md", "A kind for the tests.\n");
    place.write(
        "patch.oj",
        "node a test.dc\nnode out audio.out\nwire a.audio -> out.audio\n",
    )
}

/// The real compiler: the one on the path, which the tests build with.
fn real_rustc() -> PathBuf {
    let out = Command::new("rustc")
        .args(["--print", "sysroot"])
        .output()
        .expect("rustc runs");
    let sysroot = PathBuf::from(String::from_utf8(out.stdout).unwrap().trim());
    sysroot
        .join("bin")
        .join(format!("rustc{}", std::env::consts::EXE_SUFFIX))
}

/// `OJ_RUSTC` names the compiler: it builds with no rustc on the path.
#[test]
fn oj_rustc_names_the_compiler_and_the_path_is_not_needed() {
    let place = Place::new("named");
    let patch = with_kind(&place);
    let rustc = real_rustc();
    assert!(rustc.is_file(), "{}", rustc.display());
    let rustc = rustc.display().to_string();
    let none = place.path("nowhere");
    let (ok, said) = place.oj(&["build", &patch], &[("PATH", &none), ("OJ_RUSTC", &rustc)]);
    assert!(
        ok && said.contains("test.dc") && said.contains("built in"),
        "{said}"
    );
    // Without it there is no compiler on that path.
    std::fs::remove_dir_all(place.path("kinds/.cache")).unwrap();
    let (ok, said) = place.oj(&["build", &patch], &[("PATH", &none)]);
    assert!(!ok && said.contains("no Rust compiler"), "{said}");
}

/// A set `OJ_RUSTC` that is not there, or does not run, says so; the
/// rustc on the path is never taken in its place.
#[cfg(unix)]
#[test]
fn a_named_compiler_that_is_missing_or_does_not_run_is_said_never_replaced() {
    let place = Place::new("named-wrong");
    let patch = with_kind(&place);
    let missing = place.path("no/such/rustc");
    let (ok, said) = place.oj(&["build", &patch], &[("OJ_RUSTC", &missing)]);
    assert!(!ok, "{said}");
    assert!(
        said.contains(&format!("OJ_RUSTC names {missing}, which is not there")),
        "{said}"
    );
    assert!(!said.contains("built in"), "{said}");

    let broken = place.script("broken/rustc", "echo broken >&2\nexit 1\n");
    let (ok, said) = place.oj(&["build", &patch], &[("OJ_RUSTC", &broken)]);
    assert!(!ok, "{said}");
    assert!(
        said.contains(&format!(
            "OJ_RUSTC names {broken}, which does not run as a Rust compiler"
        )),
        "{said}"
    );
    assert!(!said.contains("built in"), "{said}");
    assert!(
        !Path::new(&place.path("kinds/.cache")).exists() || {
            std::fs::read_dir(place.path("kinds/.cache"))
                .unwrap()
                .next()
                .is_none()
        }
    );
}

/// The toolchain is the one `OJ_RUSTC` resolves to (`--print sysroot`), and
/// its compiler runs through the confined helper, inside the memory limit:
/// a compiler that runs out of it is said in one sentence.
#[cfg(target_os = "linux")]
#[test]
fn the_named_compilers_toolchain_builds_and_running_out_of_memory_is_said() {
    let place = Place::new("toolchain");
    let patch = with_kind(&place);
    let toolchain = place.path("toolchain");
    let rustc = place.script(
        "toolchain/bin/rustc",
        &format!(
            "case \"$1\" in\n  --print) echo '{toolchain}' ;;\n  -V) echo 'rustc 1.0.0 (a test)' ;;\n  \
             *) [ \"$(ulimit -v)\" = {} ] && echo 'memory allocation of 4294967296 bytes failed' >&2; exit 134 ;;\nesac\n",
            4096 * 1024
        ),
    );
    let none = place.path("nowhere");
    let (ok, said) = place.oj(&["build", &patch], &[("PATH", &none), ("OJ_RUSTC", &rustc)]);
    assert!(!ok, "{said}");
    assert!(
        said.contains("kind 'test.dc' did not compile in the 4096 MiB a build may use"),
        "{said}"
    );
}
