// SPDX-License-Identifier: Apache-2.0
//! The marker that a launch carries: 16 random bytes as 32 lower-case hex digits, put in the environment of the program
//! as `KONDUCTOR_SESSION_MARKER` and kept in the group record.

/// 16 bytes from the operating system's random source. The standard library has none of its own, so this reads
/// `/dev/urandom`, which does not block and is seeded at boot.
pub fn random_bytes() -> std::io::Result<[u8; 16]> {
    use std::io::Read;
    let mut bytes = [0u8; 16];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(bytes)
}

/// A marker made of `bytes`: 32 lower-case hex digits.
pub fn marker_from(bytes: [u8; 16]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use workflow_core::ports::is_marker;

    #[test]
    fn a_marker_is_32_lower_hex_digits() {
        assert_eq!(
            marker_from([0, 1, 0xab, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10]),
            "0001abff000000000000000000000010"
        );
        assert!(is_marker(&marker_from(random_bytes().unwrap())));
    }
}
