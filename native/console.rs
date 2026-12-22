fn main() {
    if let Err(e) = cipher_core::app::cli::run() {
        eprintln!("Cipher: {e}");
        std::process::exit(1)
    }
}
