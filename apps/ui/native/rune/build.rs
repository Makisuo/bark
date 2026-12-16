use std::{env, process::Command};

fn main() {
    let dir = env::var("OUT_DIR").unwrap();
    let assets = "../../src/glyphs";
    println!("cargo:rerun-if-changed={assets}");
    let mut glyphs = std::collections::BTreeMap::new();
    for file in std::fs::read_dir(assets).unwrap() {
        let path = file.unwrap().path();
        if path.extension().is_some_and(|ext| ext == "svg") {
            glyphs.insert(
                path.file_stem().unwrap().to_string_lossy().to_string(),
                std::fs::read_to_string(path).unwrap(),
            );
        }
    }
    let mut source = String::from("fn glyph(name:&str)->&'static str { match name {");
    for (name, svg) in glyphs {
        source.push_str(&format!("{name:?}=>{svg:?},"));
    }
    source.push_str(r#"_=>""}}"#);
    std::fs::write(format!("{dir}/glyphs.rs"), source).unwrap();
    // Expose only the icon variants shipped with this build, never a path
    // supplied by a page or a mod.
    let icons = "../../public/app-icons";
    println!("cargo:rerun-if-changed={icons}");
    let paths = std::fs::read_dir(icons)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "webp"))
        .collect::<std::collections::BTreeSet<_>>();
    let mut source = String::from("fn bundled(src:&str)->Option<&'static [u8]> { match src {");
    for path in paths {
        let name = path.file_name().unwrap().to_str().unwrap();
        let file = path.canonicalize().unwrap();
        source.push_str(&format!(
            "\"./app-icons/{name}\" => Some(include_bytes!({file:?})),"
        ));
    }
    source.push_str("_=>None}}");
    std::fs::write(format!("{dir}/app_icons.rs"), source).unwrap();
    match env::var("CARGO_CFG_TARGET_OS").unwrap().as_str() {
        "macos" => (),
        "linux" => {
            // cef-dll-sys installs libcef.so beside the executable.
            println!("cargo:rustc-link-arg=-Wl,-rpath,$ORIGIN");
            return;
        }
        "windows" => return,
        other => panic!("Unsupported Rune desktop: {other}"),
    }
    let host = "../../../shell/native/macos";
    println!("cargo:rerun-if-changed={host}");
    for file in [
        "Window", "Intro", "Toast", "LinkPreview", "Surface", "Frames", "Reader", "Pointer",
    ] {
        println!("cargo:rerun-if-changed={file}.swift");
    }
    println!("cargo:rerun-if-changed=body.svg");
    println!("cargo:rerun-if-changed=../../../../assets/brand/mark-color.svg");
    // The Swift half is built for the arch the Rust half is, and for the oldest macOS Bark runs on
    // (`MACOSX_DEPLOYMENT_TARGET`, as `scripts/rune.ts` sets it), not only the Mac that builds it.
    println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64".to_string(),
        other => other.to_string(),
    };
    let minimum = env::var("MACOSX_DEPLOYMENT_TARGET").unwrap_or_else(|_| "13.0".into());
    let target = format!("{arch}-apple-macos{minimum}");
    // Chromium's pages are a module of their own beside WebKit's, in a build with the `chromium` feature.
    let chromium = env::var_os("CARGO_FEATURE_CHROMIUM").is_some();
    let status = Command::new("bash")
        .arg(format!("{host}/build.sh"))
        .args([&dir, &target])
        .arg(env::var("CARGO_MANIFEST_DIR").unwrap())
        .args(chromium.then_some("chromium"))
        .status()
        .expect("Bark Rune needs the macOS Swift toolchain");
    assert!(status.success());
    println!("cargo:rustc-link-search=native={dir}");
    println!("cargo:rustc-link-lib=dylib=BarkNative");
    // On x86_64 the binary itself links Swift's overlays (`@rpath/libswiftCoreMedia.dylib`), which live in
    // the OS's `/usr/lib/swift`: without the path dyld cannot find them and the Intel app aborts at start.
    println!("cargo:rustc-link-arg-bins=-Wl,-rpath,/usr/lib/swift");
    // What the executable says of itself outside an app bundle, as a workspace or smoke run is: macOS
    // gives a page no camera from an app that says nothing of why it wants one. In Bark.app the bundle's
    // Info.plist is read instead (`scripts/pack-rune.sh`).
    println!("cargo:rerun-if-changed=Info.plist");
    let plist = format!("{}/Info.plist", env::var("CARGO_MANIFEST_DIR").unwrap());
    println!("cargo:rustc-link-arg-bins=-Wl,-sectcreate,__TEXT,__info_plist,{plist}");
}
