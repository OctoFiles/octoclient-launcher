fn main() {
    // The KLIPY key is baked in via `option_env!`, so a changed key has to
    // rebuild the client crate.
    println!("cargo:rerun-if-env-changed=OCTOCLIENT_KLIPY_KEY");
    tauri_build::build()
}
