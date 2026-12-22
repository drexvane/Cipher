use std::{env, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=native/cipher.rc");
    println!("cargo:rerun-if-changed=cipher-ui/cipher.ico");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    let target = env::var("TARGET").expect("Rust target");
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo output directory"));
    let resource;
    let mut compiler;
    if target.ends_with("-msvc") {
        resource = out.join("cipher.res");
        compiler = cc::windows_registry::find_tool(&target, "rc.exe")
            .expect("Windows SDK resource compiler (rc.exe)")
            .to_command();
        compiler.arg("/nologo").arg("/fo").arg(&resource).arg("native/cipher.rc");
    } else {
        resource = out.join("cipher-icon.o");
        compiler = Command::new("windres");
        let preprocessor = cc::Build::new().get_compiler();
        compiler
            .arg("--preprocessor")
            .arg(preprocessor.path())
            .args(["--preprocessor-arg=-E", "--preprocessor-arg=-xc",
                "--preprocessor-arg=-DRC_INVOKED", "-I", ".", "-i", "native/cipher.rc", "-o"])
            .arg(&resource);
    }
    let status = compiler.status().expect("Start Windows resource compiler");
    assert!(status.success(), "Could not compile Cipher's Windows icon");
    println!("cargo:rustc-link-arg-bin=cipher-rust={}", resource.display());
}
