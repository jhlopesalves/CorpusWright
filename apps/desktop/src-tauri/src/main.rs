// Keeps release builds from opening an extra Windows console window.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--prepare-trial-page") {
        if let Err(error) = desktop_lib::run_trial_renderer() {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    desktop_lib::run()
}
