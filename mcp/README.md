# mcp/

Rust workspace for Konductor's MCP (Model Context Protocol) servers.

Each server is an independent stdio MCP server, built as its own binary
under `servers/<name>/`. This directory is a Cargo workspace
(`Cargo.toml` with `members = ["servers/*"]`), so `cargo` commands run
from `mcp/` operate across every server without needing to know their
names in advance.

## Layout

```
mcp/
├── Cargo.toml              # workspace root (members = ["servers/*", "lib/*"])
├── Makefile                # build/fmt/lint/test/install/link/clean, mirrors cli/Makefile
├── .gitignore
├── lib/
│   └── skill-lookup-core/   # shared scanning/index/frontmatter core (library crate)
│       └── src/
└── servers/
    └── skill-lookup/        # skill-lookup-mcp binary
        ├── Cargo.toml
        ├── src/main.rs
        └── tests/
```

## Shared library crates

`lib/skill-lookup-core` holds the directory-scan, tolerant-frontmatter-parse, and in-memory-index
logic originally built for `skill-lookup`: `index`, `frontmatter`, `scanner`, `model`, and the
scan-time size-guard constant. It carries no MCP protocol types and no CLI argument parsing — those
stay in each consuming server binary. `skill-lookup-mcp` depends on it via a workspace-relative path
dependency (`skill-lookup-core = { path = "../../lib/skill-lookup-core" }`).

Extracted once a second consumer was concretely planned — another MCP server that reuses the same
scan/frontmatter/size-guard machinery for a docs corpus — rather than speculatively ahead of time,
per this file's own "Adding a second server" guidance below on not guessing at abstractions.

## Current servers

- **skill-lookup** (`skill-lookup-mcp`) — stdio MCP server. Answers the
  MCP `initialize` handshake and scans every configured `--skills-dir`
  (repeatable) into an in-memory skill index at startup, reporting every
  unindexable directory rather than dropping it silently (see
  `SkipReason` in
  `lib/skill-lookup-core/src/model.rs` for the full list of conditions
  covered, and `skip_reason_message` in
  `lib/skill-lookup-core/src/frontmatter.rs` for how each renders). An
  optional `--skill-name-filter` narrows the index after scanning.

  Three MCP tools are implemented (`handlers.rs`, wired into
  `call_tool`, tested end-to-end in `tests/full_tool_surface.rs`):

  - `find_skills` — search the catalog by `name`/`keyword`/`tag`
    (substring/exact filters, not a ranker). All inputs are optional
    and combine with AND; with none given, every indexed skill is
    returned. Returns metadata only, never a `SKILL.md` body.
  - `get_skill` — fetch one skill's full body (including frontmatter)
    by exact, case-insensitive name. When no skill has that name, it
    returns the body of the agent SOP of that name (the same body
    `prompts/get` serves), so an agent can read an SOP's steps with
    the one tool it has.
    `<skill>/references/<file>.md` reads one reference file of a skill
    instead, in the same response shape: the file must be a plain `.md`
    name (a name with no `.` in it gets `.md` added), must resolve
    inside the skill's `references/` folder (a `..` name or a symlink
    out is refused) and is held to the same size limit. A skill
    name always wins over that form.
  - `reload_skills` — force a full re-scan of every configured
    `--skills-dir`, rebuilding the index from scratch, and return a
    diagnostics report of what was indexed, skipped, or collided.

### MCP prompts / agent SOPs

Alongside the skill catalog, this server can also serve agent SOPs
(`<name>.sop.md` files) as MCP prompts. `--agent-sop-paths` (repeatable,
in precedence order) points the server at one or more SOP directories;
unlike `--skills-dir` there is no default — if the flag is omitted, the
server serves no prompts at all. An optional `--agent-sop-filter`
narrows the set with the same glob matching `--skill-name-filter` uses,
matching case-insensitively against each SOP's name (its filename with
the `.sop.md` suffix stripped).

Discovered SOPs are held in `sops.rs`'s `SopIndex`, built once at
startup, and exposed over the standard MCP `prompts/list` and
`prompts/get` handlers (`handlers.rs`). If `--agent-sop-paths` was never
passed, `prompts/list` simply returns an empty list and every
`prompts/get` call reports "prompt not found."

## Usage / flags

`skill-lookup-mcp` accepts:

| Flag | Repeatable | Default | Purpose |
| --- | --- | --- | --- |
| `--skills-dir <DIR>` | yes | installed root (`~/.konductor/skills/`) + `<cwd>/.konductor/skills/` | Directory to scan for skills. First occurrence wins on a name collision. |
| `--skill-name-filter <GLOB>` | no | none | Comma-separated glob(s), matched case-insensitively against each skill's frontmatter `name`. Only skills listed as konductor-installed in the `manifest` file next to the skills dir (`<target>/.konductor/manifest` for `<target>/.konductor/skills`; v2 `strategies[].files[].path`, or v1 `files[].path`) and matching none are excluded; other skills under that root always pass. A manifest that exists but can't be read or parsed turns the filter off for that root and logs a `skill-lookup-mcp: WARN`. |
| `--agent-sop-paths <DIR>` | yes | none | Directory to scan for agent SOPs (`<name>.sop.md` files), served as MCP prompts. No default — omitting the flag means no prompts are served. |
| `--agent-sop-filter <GLOB>` | no | none | Comma-separated glob(s), matched case-insensitively against each SOP's name; SOPs matching none are excluded. Unlike `--skill-name-filter`, it does not consult the install manifest. |
| `--telemetry {on\|off}` | no | `on` | Enables or disables this server process's own usage-analytics telemetry. When `off`, the periodic flush task is never started. |
| `--install-info <PATH>` | no | none | Path to an install target's `.konductor/install-info.json`. A leading `~/` is expanded and a relative path is resolved against the working directory, as for `--skills-dir`. Unless the file holds a valid record at startup, telemetry is off, as with `--telemetry off`. `konductor install`/`update` pass this for every Kiro CLI agent whose installed server lists the flag in `--help`; older servers get `--telemetry off` when the target is opted out. |

## Telemetry

This server reports anonymous, aggregated MCP tool-call counts on a
periodic flush cycle (see `lib/skill-lookup-core/src/telemetry.rs`).
Three independent opt-outs are available, any of which is sufficient:

- `--telemetry off` disables it for this server process only.
- `--install-info <PATH>` disables it unless that file holds a valid
  record at startup. Missing, unreadable, malformed, or a
  `schema_version` this server does not know all count as opted out,
  the same rule the CLI applies. The CLI points every Kiro CLI agent
  at its target's record when the installed server supports the flag
  (`.konductor/install-info.json` for a project, `~/.konductor/install-info.json`
  for a global install),
  so `konductor update --no-telemetry` and `--enable-telemetry` reach
  every such harness installed there. Server binaries from v1.2.0 and
  earlier reject the flag, so for those the CLI keeps passing
  `--telemetry off` per harness.
- `KONDUCTOR_TELEMETRY=off` disables it fleet-wide — the same
  environment variable and value `cli/konductor-rs` recognizes for its
  own opt-out — and takes effect regardless of the `--telemetry` flag's
  value.

## Accepted risk: `rmcp` is pre-1.0

`skill-lookup`'s `Cargo.toml` exact-pins `rmcp = "=0.1.5"`. `rmcp` has not
yet reached a 1.0 release, so it carries no semver stability guarantee --
any future upgrade (e.g. to pick up the tool-registration APIs a planned
follow-up server needs, which don't exist in a no-op form in this
version) is a breaking-change risk. This scaffold's `ServerHandler`
implementation (`initialize`, `get_info`, `list_tools`, `call_tool`,
`list_prompts`, `get_prompt`) is written directly against `rmcp`'s
current trait shape with no adapter/wrapper layer to absorb a future
signature change. This is an accepted trade-off for this initial
scaffold, not an oversight -- flagging it here so it stays visible rather
than implicit.

## Building

From `mcp/`:

```bash
make build   # cargo build --release --workspace
make lint    # clippy -D warnings + cargo fmt --check
make test    # cargo test --workspace
```

Or directly with cargo from this directory:

```bash
cargo build --release
cargo test
cargo clippy -- -D warnings
cargo fmt -- --check
```

## Adding a second server

This layout is designed so adding a new server requires **no edit** to
`mcp/Makefile`, `mcp/Cargo.toml`'s `members` glob, or
`build-tools/bin/aim-and-make-build`. Checklist:

1. Create `mcp/servers/<name>/` with its own `Cargo.toml` (`[[bin]] name =
"<name>-mcp"`, one binary per server) and `src/main.rs`. The binary
   name must be unique across the whole `~/.cargo/bin` namespace, not
   just within `mcp/servers/` -- `make install` (via `cargo install
--path`) installs every server's binary into that same shared
   directory, so two servers that produce the same binary name will
   silently overwrite one another there. Append the new binary's name
   to `konductor-rs`'s `MCP_SERVER_BINARY_NAMES` (in
   `cli/konductor-rs/src/cli/install/mcp_server.rs`) to have `konductor
install` pick it up too -- no other change needed there; see that
   constant's own doc comment.
2. Pin dependency versions exactly (no open ranges), matching this
   workspace's convention (see `servers/skill-lookup/Cargo.toml`).
3. Add tests under `mcp/servers/<name>/tests/`.
4. Run `make build lint test` from `mcp/` to confirm it picks up the new
   server automatically (it will, via the `servers/*` workspace glob).
5. If the new server needs to share code with an existing one, put the
   shared logic in a crate under `lib/` (picked up automatically via the
   `lib/*` workspace glob — see `lib/skill-lookup-core` for the existing
   example) rather than duplicating it. Do **not** create a new `lib/`
   crate speculatively ahead of an actual second consumer — the
   `skill-lookup-core` extraction happened only once a second server's
   need for the same scan/frontmatter/size-guard logic was concrete, not
   ahead of time.
