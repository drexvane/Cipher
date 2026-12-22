#![cfg_attr(windows, windows_subsystem = "windows")]
fn main() {
    if let Err(error) = cipher_core::app::run() {
        eprintln!("{error}");
        #[cfg(windows)]
        rfd::MessageDialog::new()
            .set_title("Cipher")
            .set_description(error.to_string())
            .set_level(rfd::MessageLevel::Error)
            .show();
        std::process::exit(1)
    }
}
