//! Says what this build speaks to, and on macOS builds the Syphon sources
//! (`vendor/README.md`) with the few calls `src/mac.rs` makes (`src/mac.m`).

fn main() {
    println!("cargo:rustc-check-cfg=cfg(speaks, spout)");
    let target = |what: &str| std::env::var(format!("CARGO_CFG_TARGET_{what}")).unwrap_or_default();
    let os = target("OS");
    // Spout's sources build with Microsoft's compiler for x86-64 alone.
    let spout = os == "windows" && target("ARCH") == "x86_64" && target("ENV") == "msvc";
    let pipewire = os == "linux" && std::env::var_os("CARGO_FEATURE_PIPEWIRE").is_some();
    if spout {
        println!("cargo:rustc-cfg=spout");
    }
    if spout || pipewire || os == "macos" {
        println!("cargo:rustc-cfg=speaks");
    }
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=src/mac.m");
    println!("cargo:rerun-if-changed=vendor/Syphon");
    if os != "macos" {
        return;
    }
    let sources = std::fs::read_dir("vendor/Syphon")
        .expect("vendor/Syphon is here")
        .filter_map(|entry| Some(entry.ok()?.path()))
        .filter(|path| path.extension().is_some_and(|e| e == "m" || e == "c"));
    cc::Build::new()
        .files(sources)
        .file("src/mac.m")
        .include("vendor")
        .include("vendor/Syphon")
        .flag("-fobjc-arc")
        .flag("-include")
        .flag("vendor/Syphon/Syphon_Prefix.pch")
        // Another's code: its warnings are not ours to mend.
        .warnings(false)
        .flag("-w")
        .compile("ojsyphon");
    for framework in [
        "Cocoa",
        "IOSurface",
        "AVFoundation",
        "CoreMedia",
        "CoreVideo",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
