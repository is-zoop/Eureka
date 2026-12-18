fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        build_pet_music();
    }
    let source = "../../features/automation/sdk/automation-sdk-contract.json";
    println!("cargo:rerun-if-changed={source}");
    let contract: serde_json::Value = serde_json::from_slice(&std::fs::read(source).expect("read SDK contract")).expect("parse SDK contract");
    let response = contract["limits"]["httpResponseBytes"].as_u64().expect("HTTP limit");
    let legacy = contract["limits"]["legacyDownloadBytes"].as_u64().expect("legacy download limit");
    std::fs::write(std::path::Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR")).join("automation-sdk-limits.rs"), format!("const MAX_RESPONSE_BYTES: usize = {response};\nconst MAX_DOWNLOAD_BYTES: usize = {legacy};\n")).expect("generate SDK limits");
    println!("cargo:rerun-if-changed=app.manifest");
    let attributes = tauri_build::Attributes::new().windows_attributes(
        tauri_build::WindowsAttributes::new().app_manifest(include_str!("app.manifest")),
    );
    tauri_build::try_build(attributes).expect("failed to prepare Eureka desktop resources");
}

fn build_pet_music() {
    use std::path::Path;
    let root = Path::new("vendor/meltycat");
    println!("cargo:rerun-if-changed={}", root.display());
    cc::Build::new()
        .cpp(true)
        .flag_if_supported("/std:c++17")
        .flag_if_supported("/utf-8")
        .define("NOMINMAX", None)
        .files([
            root.join("src/music.cpp"),
            root.join("src/eureka_music.cpp"),
        ])
        .compile("eureka_pet_music");
    cc::Build::new()
        .warnings(false)
        .flag_if_supported("/std:c11")
        .define("_USE_MATH_DEFINES", None)
        .files(
            [
                "BTT.c",
                "DFT.c",
                "Filter.c",
                "STFT.c",
                "Statistics.c",
                "fastsin.c",
            ]
            .map(|name| root.join("third_party/btt/src").join(name)),
        )
        .compile("eureka_pet_beat_tracker");
    for library in ["ole32", "mmdevapi", "uuid"] {
        println!("cargo:rustc-link-lib={library}");
    }
}
