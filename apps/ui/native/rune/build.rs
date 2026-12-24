use std::{env, process::Command};

fn main() {
    let dir = env::var("OUT_DIR").unwrap();
    if cfg!(feature = "settings-player") {
        let sheet = "../../scripts/settings-player.ts";
        println!("cargo:rerun-if-changed={sheet}");
        println!("cargo:rerun-if-changed=../../src/rune/sheets/Travel.ts");
        println!("cargo:rerun-if-changed=../../src/rune/sheets/Slice.ts");
        let status = Command::new("bun")
            .args([sheet, &dir])
            .status()
            .expect("link Settings sheets");
        assert!(status.success());
    }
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
    // At illustration sizes, keep the app icon's ear and hind-leg cutouts. Only the ink changes.
    let mark = "../../../../assets/brand/mark-color.svg";
    println!("cargo:rerun-if-changed={mark}");
    glyphs.insert(
        "mark-full".to_owned(),
        std::fs::read_to_string(mark).unwrap().replace("#1C1C1E", "black"),
    );
    let mut source = String::from("fn glyph(name:&str)->&'static str { match name {");
    for (name, svg) in glyphs {
        source.push_str(&format!("{name:?}=>{svg:?},"));
    }
    source.push_str(r#"_=>""}}"#);
    std::fs::write(format!("{dir}/glyphs.rs"), source).unwrap();
    // Expose only the pictures shipped with this build, never a path
    // supplied by a page or a mod.
    let mut source = String::from("fn bundled(src:&str)->Option<&'static [u8]> { match src {");
    for folder in ["app-icons", "browser-icons"] {
        let icons = format!("../../public/{folder}");
        println!("cargo:rerun-if-changed={icons}");
        let paths = std::fs::read_dir(icons)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| path.extension().is_some_and(|ext| ext == "webp"))
            .collect::<std::collections::BTreeSet<_>>();
        for path in paths {
            let name = path.file_name().unwrap().to_str().unwrap();
            let file = path.canonicalize().unwrap();
            source.push_str(&format!(
                "\"./{folder}/{name}\" => Some(include_bytes!({file:?})),"
            ));
        }
    }
    source.push_str("_=>None}}");
    std::fs::write(format!("{dir}/pictures.rs"), source).unwrap();
    if env::var("CARGO_CFG_TARGET_ARCH").unwrap() == "wasm32" {
        return;
    }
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
        "Window", "Intro", "GlassPill", "Toast", "LinkPreview", "Surface", "Frames", "Orb", "Reader", "Pointer",
    ] {
        println!("cargo:rerun-if-changed={file}.swift");
    }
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
    // gives a page no camera from an app that says nothing of why it wants one. A build Bark.app ships
    // (`BARK_RUNE_SHIP`, from `scripts/rune.ts --ship`) leaves it out: there the bundle's Info.plist says
    // it, and an embedded one is bound into the signature apart from the bundle's, so the browser fails
    // its own signature check (errSecCSInfoPlistFailed) and no Chromium helper process can start.
    println!("cargo:rerun-if-env-changed=BARK_RUNE_SHIP");
    if env::var("BARK_RUNE_SHIP").is_ok_and(|ship| ship == "1") {
        return;
    }
    println!("cargo:rerun-if-changed=Info.plist");
    let plist = format!("{}/Info.plist", env::var("CARGO_MANIFEST_DIR").unwrap());
    println!("cargo:rustc-link-arg-bins=-Wl,-sectcreate,__TEXT,__info_plist,{plist}");
}
