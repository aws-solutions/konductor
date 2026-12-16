// SPDX-License-Identifier: Apache-2.0
//
// Packs the built canvas page into the program when KONDUCTOR_CANVAS_DIST
// names its folder as an absolute path (release.yml does). A relative path
// is read from cli/konductor-rs/, not the shell's folder. Without the
// variable the packed page is empty, and `flow view` needs
// KONDUCTOR_CANVAS_DIR or a dist/ next to the program.

use std::path::PathBuf;

#[path = "src/cli/synth/package.rs"]
mod package;

fn main() {
    println!("cargo:rerun-if-env-changed=KONDUCTOR_CANVAS_DIST");
    let out = PathBuf::from(std::env::var_os("OUT_DIR").expect("cargo sets OUT_DIR"))
        .join("canvas-page.tar.gz");
    let packed = match std::env::var_os("KONDUCTOR_CANVAS_DIST").filter(|v| !v.is_empty()) {
        None => Vec::new(),
        Some(dir) => {
            let dir = PathBuf::from(dir);
            assert!(
                dir.join("index.html").is_file(),
                "KONDUCTOR_CANVAS_DIST={} has no index.html; run `npm run build` in workflow-canvas/ first",
                dir.display()
            );
            println!("cargo:rerun-if-changed={}", dir.display());
            package::package_dist(&dir)
                .unwrap_or_else(|e| panic!("packing the canvas page at {}: {e}", dir.display()))
        }
    };
    std::fs::write(&out, packed).expect("writing the packed canvas page");
}
