// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/// True when the proprietary (or open) NVIDIA driver draws this session.
///
/// Both files exist only while that driver is loaded. Mesa leaves them alone,
/// so an AMD or Intel machine never gets the NVIDIA workaround below.
fn nvidia_driver_present() -> bool {
    std::path::Path::new("/proc/driver/nvidia/version").exists()
        || std::path::Path::new("/dev/nvidiactl").exists()
}

fn main() {
    // 0.7.12 and 0.7.13 forced WebKit's DMA-BUF renderer off, which moved every
    // frame of the whole window onto the CPU: one core at 100 %, and the
    // launcher stuttered. Removing the variable is not enough: a self-update
    // starts the new build from the old process, so the old value is inherited
    // and 0.7.14 still ran without the GPU. Clear it here, before WebKit reads
    // it, so the window draws on the GPU like 0.7.11 did.
    std::env::remove_var("WEBKIT_DISABLE_DMABUF_RENDERER");

    // NVIDIA's explicit sync and WebKit's DMA-BUF renderer do not agree on
    // Linux: the window draws, but every texture in the 3D figure comes out
    // black (the player, the cape, the cosmetics) while plain geometry and the
    // rest of the UI stay correct. Turning explicit sync off keeps the GPU and
    // makes WebGL sample its textures again — `WEBKIT_DISABLE_DMABUF_RENDERER`
    // would fix it too, but moves the whole window back onto the CPU.
    if nvidia_driver_present() {
        // A value the user set themselves wins.
        if std::env::var_os("__NV_DISABLE_EXPLICIT_SYNC").is_none() {
            std::env::set_var("__NV_DISABLE_EXPLICIT_SYNC", "1");
        }
        // Last resort for a stack where the GPU path stays black: start with
        // `OCTOCLIENT_WEBKIT_SAFE=1` and the window draws on the CPU again.
        if std::env::var_os("OCTOCLIENT_WEBKIT_SAFE").is_some_and(|value| value == "1") {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }

    octoclient_lib::run()
}
