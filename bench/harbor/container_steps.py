# SPDX-License-Identifier: Apache-2.0
"""The shell steps the KonductorKiro Harbor agent runs inside a trial container (row 70, Harbor pilot 1).

Pure string builders with no Harbor import, so the bench tests can check them without Harbor installed. Every value
that reaches a shell is quoted with shlex.quote. Paths are inside the container.
"""

import re
import shlex

# Where the pinned kiro-cli and the konductor release binary are put inside the container.
PIN_DIR = "/opt/konductor-bench/kiro-cli"
KONDUCTOR_DIR = "/opt/konductor-bench/konductor"
# The konductor content (synthed tree with its built skill-lookup MCP server) that `konductor install --from` reads.
KONDUCTOR_SRC = "/opt/konductor-bench/konductor-src"
# The sign-in database Kiro reads in the agent's HOME (bench/runner/lib/sandbox.js kiroDataDir on Linux).
AUTH_DB = "$HOME/.local/share/kiro-cli/data.sqlite3"
# Where Harbor's upload (docker cp, a copy, not a mount) puts the trial's sign-in copy; place_auth moves it at once.
AUTH_UPLOAD = "/tmp/konductor-bench-auth.sqlite3"
PATH_EXPORT = 'export PATH="$HOME/.local/bin:$PATH"'


def pin_check(expected_sha256: str) -> str:
    """Links the uploaded kiro-cli onto PATH only when its SHA-256 is the pinned one; prints its version."""
    if len(expected_sha256) != 64 or any(c not in "0123456789abcdef" for c in expected_sha256):
        raise ValueError("expected_sha256 must be 64 lowercase hex characters")
    bin_path = f"{PIN_DIR}/kiro-cli"
    return (
        "set -eu; "
        f"got=$(sha256sum {shlex.quote(bin_path)} | cut -d' ' -f1); "
        f'[ "$got" = {shlex.quote(expected_sha256)} ] || {{ echo "kiro-cli sha256 $got is not the pinned one" >&2; exit 1; }}; '
        f"chmod 0755 {shlex.quote(bin_path)}; mkdir -p \"$HOME/.local/bin\"; "
        f"ln -sf {shlex.quote(bin_path)} \"$HOME/.local/bin/kiro-cli\"; "
        f"{PATH_EXPORT}; kiro-cli --version"
    )


def konductor_install(expected_sha256: str, harness: str = "kiro-v3") -> str:
    """Checks the uploaded konductor binary's SHA-256, then installs konductor for Kiro with telemetry off.

    It installs from KONDUCTOR_SRC, the v2.1.0 content the launcher built from the local tag and uploaded. Without
    --from, `konductor install` fetches the latest release from GitHub: unpinned, and refused with HTTP 403 (exit 64)
    once the host's unauthenticated rate limit is spent (12-21 row 70).
    """
    if len(expected_sha256) != 64 or any(c not in "0123456789abcdef" for c in expected_sha256):
        raise ValueError("expected_sha256 must be 64 lowercase hex characters")
    bin_path = f"{KONDUCTOR_DIR}/konductor"
    return (
        "set -eu; "
        f"got=$(sha256sum {shlex.quote(bin_path)} | cut -d' ' -f1); "
        f'[ "$got" = {shlex.quote(expected_sha256)} ] || {{ echo "konductor sha256 $got is not the pinned one" >&2; exit 1; }}; '
        f"chmod 0755 {shlex.quote(bin_path)}; "
        f"{shlex.quote(bin_path)} install --harness {shlex.quote(harness)} --no-telemetry --from {shlex.quote(KONDUCTOR_SRC)}"
    )


def place_auth() -> str:
    """Moves the uploaded sign-in copy into Kiro's data folder, owner-only, and turns Kiro's auto-update off."""
    return (
        "set -eu; umask 077; "
        'mkdir -p "$HOME/.local/share/kiro-cli" "$HOME/.kiro/settings"; '
        f'mv {AUTH_UPLOAD} "{AUTH_DB}"; chown "$(id -u):$(id -g)" "{AUTH_DB}"; chmod 0600 "{AUTH_DB}"; '
        """printf '{"app.disableAutoupdates": true}\\n' > "$HOME/.kiro/settings/cli.json\""""
    )


def remove_auth() -> str:
    """Deletes the sign-in copy and its sqlite side files from the container; never fails the trial."""
    return f'rm -f "{AUTH_DB}" "{AUTH_DB}-wal" "{AUTH_DB}-shm" {AUTH_UPLOAD} || true'


def chat(instruction: str, output_path: str, model: str | None = None, agent: str | None = None) -> str:
    """Kiro CLI v3 headless chat, as Harbor's KiroCli runs it, with no KIRO_API_KEY (the sign-in copy authenticates).

    agent: the Kiro agent to run (the konductor arm passes "konductor"); None runs Kiro's default agent.
    """
    if agent is not None and not re.fullmatch(r"[a-z][a-z0-9-]*", agent):
        raise ValueError(f"agent must be a plain agent name, not {agent!r}")
    model_flag = f"--model {shlex.quote(model)} " if model else ""
    agent_flag = f"--agent {agent} " if agent else ""
    return (
        f"{PATH_EXPORT}; "
        "kiro-cli chat --v3 --no-interactive --trust-all-tools --trust-workspace --output-format stream-json "
        f"{agent_flag}{model_flag}-- {shlex.quote(instruction)} 2>&1 | stdbuf -oL tee {shlex.quote(output_path)}"
    )
