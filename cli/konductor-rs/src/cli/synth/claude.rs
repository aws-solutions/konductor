// SPDX-License-Identifier: Apache-2.0
//
// synth/claude.rs renders CanonicalModel content for Claude Code.
//
// Standalone agent files can declare `mcpServers` frontmatter. Plugin agent
// files cannot, so the plugin generator writes a shared `.mcp.json` instead.
// Agent context is rendered into the prompt body because Claude Code has no
// generic context-resource frontmatter field.
//
// The renderer intentionally preserves the distinction between omitted tools
// (inherit defaults) and an empty tools list (no tools).
//
// `agents/_mcp_allowed_tools.json` records each agent's Kiro `allowedTools`
// per bundled MCP server, so `konductor install --harness claude` can write
// matching Claude Code `permissions.allow` rules.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use indexmap::IndexMap;
use serde::Serialize;

use super::content_writers::{write_all_context, write_all_skills, write_all_sops};
use super::kiro_cli_v2::write_sop_scopes_sidecar;
#[cfg(test)]
use super::kiro_cli_v2::SOP_SCOPES_SIDECAR_FILE;
use super::model::CanonicalModel;
#[cfg(test)]
use super::model::{AuxiliaryFile, ContextDef, SkillDef, SopDef};
use super::parse_canonical::distinct_preload_names;
use super::parser::{ClaudeCliConfig, McpServerDef};
use super::path_safety::reject_unsafe_agent_name;
use super::spawn_policy::{is_claude_spawn_tool, is_specialist, CLAUDE_SPAWN_TOOLS};
use super::staging::stage_content_type;
use super::HarnessTransformer;
use crate::cli::install::resource_rewrite::{AWS_MCP_READ_ONLY_TOOLS, AWS_MCP_SERVER_NAME};

/// Content-type segment of the agent output directory. Joined onto
/// `name()` to form the full path relative to `output_root`.
pub(crate) const AGENTS_CONTENT_TYPE_DIR: &str = "agents";
/// Content-type segment of the skill output directory.
pub(crate) const SKILLS_CONTENT_TYPE_DIR: &str = "skills";
/// Content-type segment of the SOP output directory.
pub(crate) const SOPS_CONTENT_TYPE_DIR: &str = "sops";
/// Content-type segment of the context output directory.
pub(crate) const CONTEXT_CONTENT_TYPE_DIR: &str = "context";

/// YAML frontmatter shape for a Claude Code agent markdown file (see
/// module docstring for the grounding).
///
/// `tools` is `Option<&[String]>`, not `&[String]`: it preserves the
/// distinction between an omitted `claudeCli.tools` key (inherit Claude
/// Code's default tools) and an explicit empty array (zero tools) --
/// collapsing both to `vec![]` would silently turn "inherit defaults"
/// into "grant zero tools". `#[serde(skip_serializing_if =
/// "Option::is_none")]` renders an omitted key as an omitted frontmatter
/// line, not `tools: []`.
///
/// `allowed_tools`/`hooks`/`mcp_servers` each skip their own frontmatter
/// line entirely when empty (`is_empty_str_slice`/`IndexMap::is_empty`/
/// `Vec::is_empty`), matching the live-materialization grounding in the
/// module docstring: unlike `tools`, none of the three has an
/// "omitted vs. explicit-empty" distinction to preserve in
/// `ClaudeCliConfig` (each defaults to an empty collection, not an
/// `Option`), so collapsing "not set" and "set empty" to "omit the key"
/// loses nothing.
///
/// `hooks` is `IndexMap<String, serde_yaml::Value>`, not the parsed
/// `IndexMap<String, serde_json::Value>` directly -- see
/// `json_value_to_yaml_value`'s docstring for why a leaf-by-leaf
/// conversion is required before this can reach `serde_yaml::to_string`
/// at all.
#[derive(Serialize)]
struct ClaudeAgentFrontmatter<'a> {
    name: &'a str,
    description: &'a str,
    model: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    tools: Option<&'a [String]>,
    skills: &'a [String],
    #[serde(rename = "allowedTools", skip_serializing_if = "is_empty_str_slice")]
    allowed_tools: &'a [String],
    #[serde(rename = "disallowedTools", skip_serializing_if = "<[_]>::is_empty")]
    disallowed_tools: &'a [&'static str],
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    hooks: IndexMap<String, serde_yaml::Value>,
    #[serde(rename = "mcpServers", skip_serializing_if = "Vec::is_empty")]
    mcp_servers: Vec<IndexMap<&'a str, McpServerRender<'a>>>,
}

/// `skip_serializing_if` helper for a `&'a [String]` frontmatter field
/// (`allowed_tools`): the field itself is a reference, so the generated
/// call receives `&&[String]`, which derefs to `&[String]` here -- a
/// plain `Vec::is_empty` path doesn't apply since the field is a slice
/// reference, not an owned `Vec`.
fn is_empty_str_slice(v: &[String]) -> bool {
    v.is_empty()
}

/// Converts `claude.hooks`'s parsed `IndexMap<String, serde_json::Value>`
/// into an `IndexMap<String, serde_yaml::Value>`, preserving both the
/// outer key order and every nested object's key order (both are
/// `IndexMap`-backed under this crate's `preserve_order` feature -- see
/// `Cargo.toml`).
///
/// Required because this crate also enables `serde_json`'s
/// `arbitrary_precision` feature: under that feature,
/// `serde_json::Number`'s own `Serialize` impl emits a private
/// struct-shaped protocol (`$serde_json::private::Number`) that only
/// `serde_json`'s own `Serializer` recognizes. `serde_yaml` has no such
/// special case, so passing a `serde_json::Value` straight through
/// `serde_yaml::to_string` renders any numeric leaf (e.g. a hook's
/// `timeout` field) as a nested map instead of a plain scalar --
/// reproduced directly against this exact path before this function
/// existed. Converting to `serde_yaml::Value` first sidesteps
/// `serde_json::Number`'s `Serialize` impl entirely.
fn hooks_to_yaml(
    hooks: &IndexMap<String, serde_json::Value>,
) -> IndexMap<String, serde_yaml::Value> {
    hooks
        .iter()
        .map(|(k, v)| (k.clone(), json_value_to_yaml_value(v)))
        .collect()
}

/// Recursive leaf-by-leaf `serde_json::Value` -> `serde_yaml::Value`
/// conversion. See `hooks_to_yaml`'s docstring for why this exists
/// instead of a direct `serde_yaml::to_string(&serde_json::Value)` call.
fn json_value_to_yaml_value(value: &serde_json::Value) -> serde_yaml::Value {
    match value {
        serde_json::Value::Null => serde_yaml::Value::Null,
        serde_json::Value::Bool(b) => serde_yaml::Value::Bool(*b),
        serde_json::Value::Number(n) => serde_yaml::Value::Number(json_number_to_yaml_number(n)),
        serde_json::Value::String(s) => serde_yaml::Value::String(s.clone()),
        serde_json::Value::Array(items) => {
            serde_yaml::Value::Sequence(items.iter().map(json_value_to_yaml_value).collect())
        }
        serde_json::Value::Object(map) => {
            let mut yaml_map = serde_yaml::Mapping::new();
            for (k, v) in map {
                yaml_map.insert(
                    serde_yaml::Value::String(k.clone()),
                    json_value_to_yaml_value(v),
                );
            }
            serde_yaml::Value::Mapping(yaml_map)
        }
    }
}

/// Converts one `serde_json::Number` leaf to `serde_yaml::Number`,
/// trying `i64` then `u64` then `f64` in that order so an
/// integer-shaped literal within either range keeps its exact digits.
/// `serde_yaml::Number` has no arbitrary-precision variant, so an
/// integer-shaped literal *beyond* `u64::MAX` but still within `f64`'s
/// finite range necessarily loses precision through the `f64`
/// fallback -- an inherent limitation of `serde_yaml::Number` itself,
/// not something this function can avoid. No real hook field is
/// expected to carry such a value (see the `aim-agent-authoring`
/// skill's hooks schema: the only documented numeric field is
/// `timeout`, capped at 300).
///
/// A literal whose magnitude overflows `f64`'s own finite range
/// entirely (reachable via this crate's `arbitrary_precision` parsing
/// of something like `1e400`) hits a stricter case: `serde_json`'s
/// `as_f64()` internally filters to `is_finite()` results only, so it
/// returns `None` here rather than a saturated infinity -- verified
/// directly against the pinned `serde_json = "=1.0.154"`. `n.as_f64()
/// .unwrap_or(0.0)` would silently substitute `0.0` for such a value:
/// a *qualitatively* worse outcome than the lossy-but-nonzero case
/// above, since it reports "no timeout at all" for whatever enormous
/// value the source spec actually declared, with no error and no
/// warning. Saturating to the nearest finite value with the literal's
/// own sign preserved is a materially smaller information loss than
/// that silent zeroing, so this function reads the sign from `n`'s own
/// arbitrary-precision string form (available because of this crate's
/// `arbitrary_precision` feature) rather than from a `None` `as_f64()`
/// result, which carries no sign information at all.
///
/// `kiro_cli_v2.rs::normalize_number` solves the same underlying
/// problem class (a `serde_json::Number` produced under this crate's
/// `arbitrary_precision` feature needing to reach a downstream
/// serializer safely) via a different strategy, deliberately: it stays
/// entirely within `serde_json` (its target type is `serde_json::
/// Number`, which HAS an arbitrary-precision string representation),
/// so it can rebuild exact digit text for any integer-shaped literal
/// regardless of magnitude and only reaches for `f64` on a genuinely
/// fractional/exponential source literal. This function's target type
/// is `serde_yaml::Number`, which has no such arbitrary-precision
/// variant at all -- there is no digit-text-preserving path available
/// for a literal beyond `u64::MAX` here, so a typed `i64`/`u64`/`f64`
/// conversion is the only strategy this target type admits. The two
/// are not sharable behind one signature without dropping one of
/// their guarantees.
fn json_number_to_yaml_number(n: &serde_json::Number) -> serde_yaml::Number {
    if let Some(i) = n.as_i64() {
        return i.into();
    }
    if let Some(u) = n.as_u64() {
        return u.into();
    }
    if let Some(f) = n.as_f64() {
        return f.into();
    }
    let is_negative = n.to_string().starts_with('-');
    (if is_negative { f64::MIN } else { f64::MAX }).into()
}

/// Render-only shape for one `mcpServers` entry. Claude Code's real
/// materialized frontmatter (see module docstring) renders `mcpServers`
/// as a YAML sequence of single-key maps (`- <server-name>: {...}`),
/// structurally different from `McpServerDef`'s own parse-side shape
/// (a value inside a map keyed by server name) -- hence this separate
/// render struct rather than deriving `Serialize` on `McpServerDef`
/// itself. Each field is omitted when absent/empty, matching the live
/// artifact (an entry with only `command` set has no `args:`/`url:`
/// line).
#[derive(Serialize)]
struct McpServerRender<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    command: Option<&'a str>,
    #[serde(skip_serializing_if = "is_empty_str_slice")]
    args: &'a [String],
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<&'a str>,
}

/// Builds the `mcpServers` sequence from `claude.mcp_servers`'s parsed
/// `IndexMap<String, McpServerDef>`, preserving source key order (one
/// single-key map per entry -- see `McpServerRender`'s docstring for
/// why this reshaping is needed at all). Per-entry field extraction
/// goes through `McpServerDef::command_args_url` -- see that method's
/// docstring for why it's shared with `kiro_cli_v2.rs`'s own
/// `mcp_servers` renderer despite the two producing structurally
/// different container shapes.
fn render_mcp_servers(
    mcp_servers: &IndexMap<String, McpServerDef>,
) -> Vec<IndexMap<&str, McpServerRender<'_>>> {
    mcp_servers
        .iter()
        .map(|(server_name, def)| {
            let (command, args, url) = def.command_args_url();
            let mut entry = IndexMap::with_capacity(1);
            entry.insert(server_name.as_str(), McpServerRender { command, args, url });
            entry
        })
        .collect()
}

/// Merges `mcp_registry` (an agent's `dependencies.mcpRegistry` --
/// cross-harness MCP server declarations every harness's transformer is
/// meant to read) with `harness_mcp_servers` (an agent's
/// `clientConfig.claudeCli.mcpServers` or `clientConfig.kiroCli.mcpServers`
/// -- a harness-specific override or addition) into the single map the
/// harness renders. Claude Code and both Kiro transformers share it so
/// every harness applies the same precedence. See this module's own
/// docstring for why this merge exists at all.
///
/// `mcp_registry` entries are inserted first, in `BTreeMap`'s own sorted-
/// by-server-name order (deterministic regardless of the source JSON's
/// declaration order, since `AgentDependencies.mcp_registry` is itself a
/// `BTreeMap`, not an order-preserving map). `harness_mcp_servers` entries
/// are then applied on top: a same-named entry REPLACES the registry-
/// derived one in place (an author who explicitly sets a harness's
/// `mcpServers` for a server name already in the registry is customizing
/// that server's harness-specific launch config, not adding a duplicate),
/// while any new name is appended after every registry entry, in its own
/// declared order. `IndexMap::insert`'s own semantics make this fallout
/// naturally: inserting an already-present key updates its value without
/// moving its position; only a genuinely new key extends the tail.
pub(crate) fn merge_mcp_servers(
    mcp_registry: &BTreeMap<String, McpServerDef>,
    harness_mcp_servers: &IndexMap<String, McpServerDef>,
) -> IndexMap<String, McpServerDef> {
    let mut merged: IndexMap<String, McpServerDef> =
        IndexMap::with_capacity(mcp_registry.len() + harness_mcp_servers.len());
    for (name, def) in mcp_registry {
        merged.insert(name.clone(), def.clone());
    }
    for (name, def) in harness_mcp_servers {
        merged.insert(name.clone(), def.clone());
    }
    merged
}

/// Transforms `CanonicalModel` agents, skills, and SOPs into Claude Code
/// output. Agents with no `clientConfig.claudeCli` section are skipped;
/// skills and SOPs are always emitted. Each content type is staged in a
/// sibling temp directory and atomically swapped into place via
/// `stage_content_type` (see `staging.rs`), so a failure partway through
/// never leaves a half-written `agents/`, `skills/`, or `sops/` tree.
///
/// The four `stage_content_type` calls below are each independently
/// atomic but not atomic as a group -- a failure after, say,
/// `AGENTS_CONTENT_TYPE_DIR` succeeds leaves `dist/claude/agents/`
/// updated while `dist/claude/skills/` stays stale, inside one
/// `transform()` call. Same accepted, self-healing torn-state window
/// `mod.rs`'s docstring documents across transformers, narrower here
/// (one harness's own four content types); `kiro_cli_v2.rs` carries the
/// identical structure.
pub struct ClaudeTransformer;

impl HarnessTransformer for ClaudeTransformer {
    fn name(&self) -> &'static str {
        "claude"
    }

    fn transform(&self, model: &CanonicalModel, output_root: &Path) -> Result<(), String> {
        let base_dir = output_root.join(self.name());

        stage_content_type(&base_dir, AGENTS_CONTENT_TYPE_DIR, |staging_dir| {
            let packaged: HashSet<&str> = model.skills.iter().map(|s| s.name.as_str()).collect();
            for agent in &model.agents {
                let Some(claude) = &agent.client_config.claude_cli else {
                    continue;
                };
                if agent.client_config.kiro_cli.is_some() {
                    check_model_shared_with_kiro(&agent.name, &agent.config.model)?;
                }
                let rendered = render_agent_md(
                    &agent.name,
                    &agent.config,
                    claude,
                    &agent.dependencies.context.context_names,
                    &model.context,
                    AgentSkills {
                        packaged: &packaged,
                        declared: &super::parse_canonical::skill_names_from_dependencies(
                            &agent.dependencies.skills,
                        )
                        .collect::<Vec<_>>(),
                    },
                    &agent.dependencies.mcp_registry,
                )?;
                write_agent_file(staging_dir, &agent.name, &rendered)?;
            }
            write_sop_scopes_sidecar(staging_dir, &model.agents)?;
            write_mcp_allowed_tools_sidecar(staging_dir, &model.agents)?;
            Ok(())
        })?;

        stage_content_type(&base_dir, SKILLS_CONTENT_TYPE_DIR, |staging_dir| {
            write_all_skills(staging_dir, &model.skills)
        })?;

        stage_content_type(&base_dir, SOPS_CONTENT_TYPE_DIR, |staging_dir| {
            write_all_sops(staging_dir, &model.sops)
        })?;

        stage_content_type(&base_dir, CONTEXT_CONTENT_TYPE_DIR, |staging_dir| {
            write_all_context(staging_dir, &model.context)
        })?;

        Ok(())
    }
}

/// File name of the per-agent MCP allowed-tools sidecar in
/// `dist/claude/agents/`. Install reads it back; it never collides with an
/// agent file because Claude agent files end in `.md`.
pub(crate) const MCP_ALLOWED_TOOLS_SIDECAR_FILE: &str = "_mcp_allowed_tools.json";

/// Whether `name` may become part of a Claude Code permission rule
/// (`mcp__<server>__<tool>`): one or more letters, digits, `_` or `-`.
/// Install applies the same check to every sidecar name it reads.
pub(crate) fn is_mcp_rule_safe_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Writes `{ "<agent>": { "<server>": ["<tool>", ...] } }` for every Claude
/// agent with a (bundled-filtered) `mcpRegistry`. The tools come from the
/// agent's Kiro `allowedTools` entries of the form `@<server>/<tool>`. Agent
/// specs are not shipped in a release `dist/`, so install cannot read
/// `allowedTools` any other way.
fn write_mcp_allowed_tools_sidecar(
    staging_dir: &Path,
    agents: &[super::parser::ParsedAgentSpec],
) -> Result<(), String> {
    let (allowed, warnings) = mcp_allowed_tools_by_agent(agents);
    for warning in warnings {
        eprintln!("konductor: warning: {warning}");
    }

    let mut rendered = serde_json::to_string_pretty(&allowed)
        .map_err(|e| format!("failed to serialize {MCP_ALLOWED_TOOLS_SIDECAR_FILE}: {e}"))?;
    rendered.push('\n');
    let path = staging_dir.join(MCP_ALLOWED_TOOLS_SIDECAR_FILE);
    fs::write(&path, rendered).map_err(|e| format!("failed to write {}: {e}", path.display()))
}

type McpAllowedToolsByAgent<'a> = BTreeMap<&'a str, BTreeMap<&'a str, BTreeSet<&'a str>>>;

/// The sidecar content, plus one warning per registry-server `allowedTools`
/// entry left out of it. A whole-server (`@aws-mcp`) or wildcard
/// (`@aws-mcp/*`) entry is left out because, as a Claude Code allow rule, it
/// would also cover the ask tools. An `aws-mcp` tool outside
/// `AWS_MCP_READ_ONLY_TOOLS` is left out because only read-only tools may be
/// pre-approved. Any other server or tool name that is not rule-safe is left
/// out because install would reject the whole sidecar.
fn mcp_allowed_tools_by_agent(
    agents: &[super::parser::ParsedAgentSpec],
) -> (McpAllowedToolsByAgent<'_>, Vec<String>) {
    let mut allowed: McpAllowedToolsByAgent = BTreeMap::new();
    let mut warnings = Vec::new();
    for agent in agents {
        if agent.client_config.claude_cli.is_none() || agent.dependencies.mcp_registry.is_empty() {
            continue;
        }
        let mut per_server: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
        for server in agent.dependencies.mcp_registry.keys() {
            if is_mcp_rule_safe_name(server) {
                per_server.insert(server.as_str(), BTreeSet::new());
            } else {
                warnings.push(format!(
                    "agent '{}': MCP server {server:?} left out of \
                     {MCP_ALLOWED_TOOLS_SIDECAR_FILE}; only names of letters, digits, \
                     '_' and '-' become Claude Code allow rules",
                    agent.name
                ));
            }
        }
        let kiro_allowed = agent
            .client_config
            .kiro_cli
            .as_ref()
            .map(|kiro| kiro.allowed_tools.as_slice())
            .unwrap_or_default();
        for entry in kiro_allowed {
            let Some(rest) = entry.strip_prefix('@') else {
                continue;
            };
            let (server, tool) = rest.split_once('/').unwrap_or((rest, ""));
            let Some(tools) = per_server.get_mut(server) else {
                continue;
            };
            if server == AWS_MCP_SERVER_NAME
                && is_mcp_rule_safe_name(tool)
                && !AWS_MCP_READ_ONLY_TOOLS.contains(&tool)
            {
                warnings.push(format!(
                    "agent '{}': allowedTools entry {entry:?} left out of \
                     {MCP_ALLOWED_TOOLS_SIDECAR_FILE}; only the read-only {AWS_MCP_SERVER_NAME} \
                     tools ({}) become Claude Code allow rules",
                    agent.name,
                    AWS_MCP_READ_ONLY_TOOLS.join(", ")
                ));
            } else if is_mcp_rule_safe_name(tool) {
                tools.insert(tool);
            } else {
                warnings.push(format!(
                    "agent '{}': allowedTools entry {entry:?} left out of \
                     {MCP_ALLOWED_TOOLS_SIDECAR_FILE}; only single named tools \
                     (letters, digits, '_' and '-') become Claude Code allow rules",
                    agent.name
                ));
            }
        }
        allowed.insert(agent.name.as_str(), per_server);
    }
    (allowed, warnings)
}

const CLAUDE_MODEL_FAMILIES: &[&str] = &["opus", "sonnet", "haiku", "fable"];
const CLAUDE_CODE_MODEL_ALIASES: &[&str] = &["inherit", "sonnet", "opus", "haiku"];

/// Converts an agent spec's model ID to the form Claude Code accepts: a Kiro
/// dotted ID becomes the dashed form (`claude-sonnet-5.5` to `claude-sonnet-5-5`)
/// and `auto` becomes `inherit`. Anything else passes through, so a Claude-only
/// agent can use Claude Code's own IDs and aliases.
fn claude_model_id(model: &str) -> String {
    if model == "auto" {
        "inherit".to_string()
    } else if is_kiro_model_id(model) {
        model.replace('.', "-")
    } else {
        model.to_string()
    }
}

/// An agent with both kiroCli and claudeCli config shares one `config.model`,
/// which Kiro CLI writes verbatim and Claude Code silently ignores if it doesn't
/// recognize it. So it must be a value both understand: a Kiro dotted ID,
/// `claude-<family>-<major>[.<minor>][-<yyyymmdd>]`, or `auto`. This can't tell
/// whether a well-formed ID names a model that exists.
fn check_model_shared_with_kiro(agent: &str, model: &str) -> Result<(), String> {
    if model == "auto" || is_kiro_model_id(model) {
        return Ok(());
    }
    let reason = if CLAUDE_CODE_MODEL_ALIASES.contains(&model) {
        "that is a Claude Code alias, which Kiro CLI does not recognize; use 'auto' to let the \
         runtime choose, or a Kiro CLI model ID"
            .to_string()
    } else if let Some(dotted) = kiro_form_of_dashed_id(model) {
        format!(
            "that is the Claude Code form, which Kiro CLI does not recognize; use '{dotted}' \
             and synth converts it for Claude Code"
        )
    } else {
        format!(
            "expected a Kiro CLI model ID of the form claude-<family>-<major>[.<minor>][-<yyyymmdd>] \
             (family one of {CLAUDE_MODEL_FAMILIES:?}) or 'auto'"
        )
    };
    Err(format!(
        "agent '{agent}' declares model '{model}' for both Kiro CLI and Claude Code: {reason}"
    ))
}

fn is_kiro_model_id(id: &str) -> bool {
    let parts: Vec<&str> = id.split('-').collect();
    let [claude, family, version, date @ ..] = parts.as_slice() else {
        return false;
    };
    if *claude != "claude" || !CLAUDE_MODEL_FAMILIES.contains(family) {
        return false;
    }
    let version_ok = match version.split_once('.') {
        Some((major, minor)) => is_version_number(major) && is_version_number(minor),
        None => is_version_number(version),
    };
    version_ok
        && match date {
            [] => true,
            [date] => is_date(date),
            _ => false,
        }
}

/// The dotted equivalent of a Claude Code ID with a minor version, such as
/// `claude-sonnet-5-5`. IDs without a minor version are already valid Kiro IDs.
fn kiro_form_of_dashed_id(id: &str) -> Option<String> {
    let parts: Vec<&str> = id.split('-').collect();
    let [claude, family, major, minor, date @ ..] = parts.as_slice() else {
        return None;
    };
    let well_formed = *claude == "claude"
        && CLAUDE_MODEL_FAMILIES.contains(family)
        && is_version_number(major)
        && is_version_number(minor);
    match date {
        [] if well_formed => Some(format!("claude-{family}-{major}.{minor}")),
        [date] if well_formed && is_date(date) => {
            Some(format!("claude-{family}-{major}.{minor}-{date}"))
        }
        _ => None,
    }
}

fn is_version_number(part: &str) -> bool {
    (1..=2).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_digit())
}

fn is_date(part: &str) -> bool {
    part.len() == 8 && part.bytes().all(|b| b.is_ascii_digit())
}

/// The skill names `render_agent_md` needs for one agent.
struct AgentSkills<'a> {
    /// Every packaged skill's name.
    packaged: &'a HashSet<&'a str>,
    /// The agent's `dependencies.skills.skillNames`, in declared order.
    declared: &'a [&'a str],
}

/// Renders one agent's YAML frontmatter + system prompt body. The body
/// starts as the verbatim `system_prompt` text with no inserted heading
/// (see module docstring), then has each of `context_names`' matching
/// `ContextDef` spliced onto the end, in order, via
/// `append_context_blocks` -- see that function's own doc comment for
/// the exact marker convention.
///
/// `skills.packaged` (every packaged skill's name) validates each
/// `claude.skills` entry before rendering: without this, a renamed,
/// removed, or typo'd skill name would synth successfully and ship a
/// `skills:` entry pointing at nothing under `dist/claude/skills/`,
/// silently, exit code 0. Unlike Kiro's `resources` (which mix skill
/// references with `file://` URIs and globs), every `claude.skills`
/// entry is already a bare skill name, so this is a direct
/// set-membership check, not URI parsing.
///
/// `context_names` is an agent spec's `dependencies.context.contextNames`
/// (already validated against `context_defs` upstream, before any
/// transformer runs, by `parse_canonical::check_dangling_context_references`
/// -- see that function's own doc comment -- so every name here is
/// guaranteed to match a real `ContextDef` in `context_defs` by the time
/// this function runs).
///
/// `mcp_registry` is an agent spec's `dependencies.mcpRegistry` -- merged
/// with `claude.mcp_servers` (`clientConfig.claudeCli.mcpServers`) via
/// `merge_mcp_servers` (see that function's own doc comment for the
/// precedence rule) before rendering, so the frontmatter's `mcpServers:`
/// key reflects both sources rather than only the Claude-specific one.
///
/// `skills.declared` is the agent's `dependencies.skills.skillNames` in
/// declared order; the ones not in `claude.skills` are listed in a
/// trailing block (see `render_on_demand_skills_block`).
///
/// For a specialist (any agent that is not one of the three orchestrators), spawn
/// tools are dropped from `tools` and `disallowedTools` denies them, whether or
/// not a `tools` list exists.
fn render_agent_md(
    name: &str,
    config: &super::parser::AgentConfig,
    claude: &ClaudeCliConfig,
    context_names: &[String],
    context_defs: &[super::model::ContextDef],
    skills: AgentSkills<'_>,
    mcp_registry: &BTreeMap<String, McpServerDef>,
) -> Result<String, String> {
    for skill_name in &claude.skills {
        if !skills.packaged.contains(skill_name.as_str()) {
            return Err(format!(
                "agent '{name}' declares claudeCli skill '{skill_name}', but no skill named \
                 '{skill_name}' exists under skills/"
            ));
        }
    }

    let model = claude_model_id(&config.model);
    let merged_mcp_servers = merge_mcp_servers(mcp_registry, &claude.mcp_servers);
    // Ship the same distinct list the preload lint measures, so its name
    // cap counts exactly what Claude Code reads.
    let preload_names: Vec<String> = distinct_preload_names(&claude.skills)
        .into_iter()
        .map(str::to_string)
        .collect();
    let specialist = is_specialist(name);
    let tools: Option<Vec<String>> = claude.tools.as_ref().map(|tools| {
        tools
            .iter()
            .filter(|tool| !(specialist && is_claude_spawn_tool(tool)))
            .cloned()
            .collect()
    });
    // Spawn tools are dropped from `tools` and denied here. With no `tools`
    // list a specialist inherits every default tool, so the deny is the only
    // block; it also covers a list filtered down to empty.
    let disallowed_tools: &[&str] = if specialist { &CLAUDE_SPAWN_TOOLS } else { &[] };
    let frontmatter = ClaudeAgentFrontmatter {
        name,
        description: &config.description,
        model: &model,
        tools: tools.as_deref(),
        skills: &preload_names,
        allowed_tools: &claude.allowed_tools,
        disallowed_tools,
        hooks: hooks_to_yaml(&claude.hooks),
        mcp_servers: render_mcp_servers(&merged_mcp_servers),
    };
    let yaml = serde_yaml::to_string(&frontmatter)
        .map_err(|e| format!("failed to serialize frontmatter for agent '{name}': {e}"))?;
    // Trimmed before appending context blocks or the on-demand skills
    // block (only when there's at least one to append) so the prompt is
    // followed by exactly one blank line, matching the live
    // materialization's own spacing, rather than an extra one from the
    // source prompt's own trailing newline. With neither, the body is
    // exactly `system_prompt`, unmodified.
    let on_demand_block = render_on_demand_skills_block(skills.declared, &claude.skills);
    let mut body = config.system_prompt.clone();
    if !context_names.is_empty() || on_demand_block.is_some() {
        let trimmed_len = body.trim_end().len();
        body.truncate(trimmed_len);
    }
    append_context_blocks(&mut body, name, context_names, context_defs)?;
    if let Some(block) = on_demand_block {
        body.push_str("\n\n");
        body.push_str(&block);
    }
    Ok(format!("---\n{yaml}---\n\n{body}"))
}

/// Lists the agent's declared skills that are not in the Claude Code
/// preload, so a spawned subagent knows what it can load. `None` when
/// every declared skill is preloaded.
fn render_on_demand_skills_block(declared: &[&str], preloaded: &[String]) -> Option<String> {
    let preloaded = distinct_preload_names(preloaded);
    let on_demand: indexmap::IndexSet<&str> = declared
        .iter()
        .copied()
        .filter(|name| !preloaded.contains(name))
        .collect();
    if on_demand.is_empty() {
        return None;
    }
    let names = on_demand
        .iter()
        .map(|name| format!("`{name}`"))
        .collect::<Vec<_>>()
        .join(", ");
    Some(format!(
        "## Skills you can load\n\nThese skills are yours but are not preloaded. Load one by \
         name with the `Skill` tool when the task or your brief calls for it: {names}."
    ))
}

/// Appends one `<Context: {name}>\n{content}\n</Context: {name}>` block
/// per entry in `context_names`, in order, onto `body` -- the exact
/// marker convention the real Claude Code materialization uses to
/// inline a context file's content directly into an agent's rendered
/// system prompt (confirmed against a live installed agent file on
/// this machine, e.g. `<Context: team-conventions.md>`
/// wrapping that file's full markdown content, immediately followed by
/// the matching `</Context: ...>` close, with a blank line before each
/// block and between consecutive blocks -- never a blank line between a
/// block's own content and its closing tag).
///
/// Each context file's body is trimmed of trailing whitespace before
/// being wrapped, so a source file's own trailing newline doesn't leave
/// a stray blank line before the closing tag; the marker names carry
/// the `ContextDef.name` exactly as declared (which may itself include
/// a subdirectory prefix, e.g. `shared/team-routing.md`, per the
/// live materialization's own convention), not just a bare filename.
///
/// A `context_name` with no matching entry in `context_defs` is an
/// `Err` naming the agent and the missing context file -- defensive
/// only: `parse_canonical::check_dangling_context_references` already
/// rejects this upstream before any transformer runs (see this
/// function's own caller's doc comment), so this arm is not expected to
/// be reachable in practice.
fn append_context_blocks(
    body: &mut String,
    agent_name: &str,
    context_names: &[String],
    context_defs: &[super::model::ContextDef],
) -> Result<(), String> {
    for context_name in context_names {
        let Some(context_def) = context_defs.iter().find(|c| &c.name == context_name) else {
            return Err(format!(
                "agent '{agent_name}' declares context '{context_name}', but no context file \
                 named '{context_name}' exists under context/"
            ));
        };
        body.push_str("\n\n<Context: ");
        body.push_str(&context_def.name);
        body.push_str(">\n");
        body.push_str(context_def.body.trim_end());
        body.push_str("\n</Context: ");
        body.push_str(&context_def.name);
        body.push('>');
    }
    Ok(())
}

/// Writes `rendered` to `<output_dir>/<agent_name>.md`, creating
/// `output_dir` if needed.
fn write_agent_file(output_dir: &Path, agent_name: &str, rendered: &str) -> Result<(), String> {
    reject_unsafe_agent_name(agent_name)?;
    fs::create_dir_all(output_dir)
        .map_err(|e| format!("failed to create directory {}: {e}", output_dir.display()))?;
    let path: PathBuf = output_dir.join(format!("{agent_name}.md"));
    fs::write(&path, rendered).map_err(|e| format!("failed to write {}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::synth::parser::{
        AgentConfig, AgentDependencies, ClientConfig, ParsedAgentSpec,
    };

    fn agent_with_claude(name: &str, claude: ClaudeCliConfig) -> ParsedAgentSpec {
        ParsedAgentSpec {
            name: name.to_string(),
            config: AgentConfig {
                description: "A test agent.".to_string(),
                system_prompt: "You are a test agent.".to_string(),
                model: "claude-sonnet-5".to_string(),
            },
            dependencies: AgentDependencies::default(),
            client_config: ClientConfig {
                kiro_cli: None,
                claude_cli: Some(claude),
            },
        }
    }

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "konductor-claude-transformer-test-{label}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn expected_output_dir() -> PathBuf {
        Path::new(ClaudeTransformer.name()).join(AGENTS_CONTENT_TYPE_DIR)
    }

    fn minimal_skill(name: &str) -> SkillDef {
        SkillDef {
            name: name.to_string(),
            raw_frontmatter: format!("name: {name}\ndescription: A test skill."),
            body: "# Body\n\nContent.\n".to_string(),
            auxiliary_files: Vec::new(),
        }
    }

    #[test]
    fn name_returns_claude() {
        assert_eq!(ClaudeTransformer.name(), "claude");
    }

    #[test]
    fn skips_agents_without_claude_cli_client_config() {
        let mut agent = agent_with_claude("has-claude", ClaudeCliConfig::default());
        agent.client_config.claude_cli = None;
        let model = CanonicalModel {
            agents: vec![agent],
            ..Default::default()
        };
        let dir = temp_dir("skip");
        assert!(ClaudeTransformer.transform(&model, &dir).is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    /// Regression guard for the exact frontmatter shape this
    /// transformer is grounded against (see module docstring): `name`,
    /// `description`, `model`, `tools`, `skills` present, and the body
    /// starts directly with the system prompt -- no `# System Prompt`
    /// heading or other synth-inserted wrapper.
    #[test]
    fn render_agent_md_produces_yaml_frontmatter_and_verbatim_body() {
        let claude = ClaudeCliConfig {
            tools: Some(vec!["Read".to_string(), "Write".to_string()]),
            skills: vec!["constraints".to_string()],
            ..Default::default()
        };
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let skill_names: HashSet<&str> = ["constraints"].into_iter().collect();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &skill_names,
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        assert!(rendered.starts_with("---\n"));
        let mut parts = rendered.splitn(3, "---\n");
        assert_eq!(parts.next(), Some(""));
        let frontmatter_yaml = parts.next().expect("frontmatter section present");
        let body = parts.next().expect("body section present");

        let parsed: serde_yaml::Value = serde_yaml::from_str(frontmatter_yaml).unwrap();
        assert_eq!(parsed["name"], "k-example");
        assert_eq!(parsed["description"], "A test agent.");
        assert_eq!(parsed["model"], "claude-sonnet-5");
        assert_eq!(
            parsed["tools"].as_sequence().unwrap().len(),
            2,
            "expected both tools entries"
        );
        assert_eq!(
            parsed["skills"].as_sequence().unwrap(),
            &vec![serde_yaml::Value::String("constraints".to_string())]
        );

        // Body starts directly with the prompt text, no inserted heading.
        assert_eq!(body.trim_start_matches('\n'), "You are a test agent.");
        assert!(
            !rendered.contains("# System Prompt"),
            "must not insert a heading the real AIM-produced files don't have"
        );
    }

    /// Regression guard: `description`/`system_prompt` values containing
    /// YAML-significant characters (a colon followed by a space, double
    /// quotes, an embedded newline) must round-trip exactly through
    /// `serde_yaml`'s own quoting/escaping -- not get truncated at the
    /// first `: ` (which would happen if this were built via naive
    /// string interpolation instead of a real YAML serializer) or have
    /// its quotes/newlines corrupted.
    #[test]
    fn render_agent_md_round_trips_yaml_significant_characters_in_description() {
        let claude = ClaudeCliConfig::default();
        let mut agent = agent_with_claude("k-example", claude);
        agent.config.description =
            "Contains: a colon, \"quotes\", and\nan embedded newline.".to_string();
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        let frontmatter_yaml = rendered
            .split("---\n")
            .nth(1)
            .expect("frontmatter section present");
        let parsed: serde_yaml::Value = serde_yaml::from_str(frontmatter_yaml)
            .expect("frontmatter containing a colon/quotes/newline must still parse as valid YAML");
        assert_eq!(
            parsed["description"],
            "Contains: a colon, \"quotes\", and\nan embedded newline."
        );
    }

    /// Schema regression guard: an agent whose `claudeCli` OMITS `tools`
    /// entirely (`ClaudeCliConfig`
    /// default, `tools: None`) must render frontmatter with NO `tools:`
    /// key at all -- not an explicit `tools: []`, which would silently
    /// turn "inherit Claude Code's default tool set" into "grant zero
    /// tools" the moment the source spec omits the key.
    #[test]
    fn render_agent_md_omits_tools_key_when_claude_cli_tools_is_none() {
        let claude = ClaudeCliConfig::default();
        assert_eq!(
            claude.tools, None,
            "sanity: default must be None, not Some(vec![])"
        );
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        assert!(
            !rendered.contains("tools:"),
            "omitted claudeCli.tools must not render any 'tools:' frontmatter line, got: {rendered}"
        );
    }

    /// Companion to the test above: an EXPLICIT empty `tools: []` (an
    /// empty allowlist, distinct from an omitted key) must still render
    /// as an explicit empty sequence, not be conflated with the omitted
    /// case.
    #[test]
    fn render_agent_md_renders_explicit_empty_tools_array_when_some_empty() {
        let claude = ClaudeCliConfig {
            tools: Some(Vec::new()),
            skills: Vec::new(),
            ..Default::default()
        };
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        let frontmatter_yaml = rendered
            .split("---\n")
            .nth(1)
            .expect("frontmatter section present");
        let parsed: serde_yaml::Value = serde_yaml::from_str(frontmatter_yaml).unwrap();
        assert_eq!(
            parsed["tools"].as_sequence().map(|s| s.len()),
            Some(0),
            "an explicit empty tools array must still render as an explicit empty sequence"
        );
    }

    /// Regression guard for the CRITICAL fix to `json_number_to_yaml_number`:
    /// a JSON number literal whose magnitude overflows `f64`'s own finite
    /// range (reachable under this crate's `arbitrary_precision` feature,
    /// e.g. `1e400`) must saturate to a sign-preserving finite value, not
    /// silently collapse to `0.0` via the old `as_f64().unwrap_or(0.0)`
    /// fallback -- verified directly that `serde_json`'s `as_f64()` returns
    /// `None` (not `Some(f64::INFINITY)`) for such a literal, so the old
    /// code's fallback branch fired unconditionally and reported "zero" for
    /// whatever enormous value the source spec actually declared.
    #[test]
    fn json_number_to_yaml_number_saturates_instead_of_zeroing_out_of_range_magnitude() {
        let positive: serde_json::Number = serde_json::from_str("1e400").unwrap();
        assert_eq!(
            positive.as_f64(),
            None,
            "sanity: must reproduce the None case"
        );
        assert_eq!(
            json_number_to_yaml_number(&positive).as_f64(),
            Some(f64::MAX),
            "an out-of-range positive literal must saturate to f64::MAX, not 0.0"
        );

        let negative: serde_json::Number = serde_json::from_str("-1e400").unwrap();
        assert_eq!(
            negative.as_f64(),
            None,
            "sanity: must reproduce the None case"
        );
        assert_eq!(
            json_number_to_yaml_number(&negative).as_f64(),
            Some(f64::MIN),
            "an out-of-range negative literal must saturate to f64::MIN, not 0.0"
        );
    }

    /// End-to-end companion to the test above: an out-of-range numeric
    /// hook field must render as a large finite YAML scalar, never as
    /// `.inf`/`-.inf` (which this code path cannot even produce, since
    /// `as_f64()` returns `None` rather than an infinity for such a
    /// literal) and never as a silently-zeroed `0`.
    #[test]
    fn render_agent_md_saturates_out_of_range_numeric_hook_field_instead_of_zeroing_or_inf() {
        // Parsed at runtime via `serde_json::from_str`, not built with the
        // `json!` macro: the macro's `1e400` would be a Rust `f64` literal
        // evaluated at COMPILE time (overflowing to infinity and tripping
        // `#[deny(overflowing_literals)]`), whereas parsing this string at
        // RUNTIME goes through `serde_json`'s own `arbitrary_precision`
        // parser, which preserves the literal's exact digit text -- the
        // same path a real `agents/*.agent-spec.json` file takes.
        let mut hooks = IndexMap::new();
        hooks.insert(
            "PreToolUse".to_string(),
            serde_json::from_str(
                r#"[{"matcher": "Bash", "hooks": [{"type": "command", "command": "echo hi", "timeout": 1e400}]}]"#,
            )
            .unwrap(),
        );
        let claude = ClaudeCliConfig {
            hooks,
            ..Default::default()
        };
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        assert!(
            !rendered.contains(".inf"),
            "must never render a non-finite YAML scalar, got: {rendered}"
        );
        let frontmatter_yaml = rendered
            .split("---\n")
            .nth(1)
            .expect("frontmatter section present");
        let parsed: serde_yaml::Value = serde_yaml::from_str(frontmatter_yaml).unwrap();
        let rendered_timeout = parsed["hooks"]["PreToolUse"][0]["hooks"][0]["timeout"]
            .as_f64()
            .expect("timeout must parse back as a number");
        assert_eq!(
            rendered_timeout,
            f64::MAX,
            "an out-of-range timeout must saturate to f64::MAX, not silently render as 0, \
             got: {frontmatter_yaml}"
        );
    }

    /// Regression guard for the arbitrary_precision/serde_yaml Number
    /// mismatch `hooks_to_yaml` exists to close: a hook field containing
    /// a JSON number (e.g. `timeout`, the one numeric field the
    /// `aim-agent-authoring` skill's hooks schema documents) must render
    /// as a plain YAML scalar, not the `$serde_json::private::Number`
    /// nested-map artifact `serde_json::Number`'s `Serialize` impl
    /// produces under this crate's `arbitrary_precision` feature when
    /// passed to `serde_yaml` unconverted. Reproduced directly against
    /// this exact path before `hooks_to_yaml` existed.
    #[test]
    fn render_agent_md_renders_numeric_hook_field_as_plain_scalar_not_json_number_artifact() {
        let mut hooks = IndexMap::new();
        hooks.insert(
            "PreToolUse".to_string(),
            serde_json::json!([{"matcher": "Bash", "hooks": [{"type": "command", "command": "echo hi", "timeout": 10}]}]),
        );
        let claude = ClaudeCliConfig {
            hooks,
            ..Default::default()
        };
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        assert!(
            !rendered.contains("$serde_json::private::Number"),
            "numeric hook field leaked the serde_json arbitrary_precision \
             Serialize protocol into the rendered YAML, got: {rendered}"
        );
        let frontmatter_yaml = rendered
            .split("---\n")
            .nth(1)
            .expect("frontmatter section present");
        let parsed: serde_yaml::Value = serde_yaml::from_str(frontmatter_yaml).unwrap();
        assert_eq!(
            parsed["hooks"]["PreToolUse"][0]["hooks"][0]["timeout"].as_i64(),
            Some(10),
            "expected timeout to parse back as a plain integer, got: {frontmatter_yaml}"
        );
    }

    fn render_frontmatter(name: &str, tools: Option<Vec<&str>>) -> serde_yaml::Value {
        let claude = ClaudeCliConfig {
            tools: tools.map(|t| t.into_iter().map(String::from).collect()),
            ..Default::default()
        };
        let agent = agent_with_claude(name, claude);
        let rendered = render_agent_md(
            name,
            &agent.config,
            agent.client_config.claude_cli.as_ref().unwrap(),
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();
        let frontmatter = rendered.splitn(3, "---\n").nth(1).unwrap();
        serde_yaml::from_str(frontmatter).unwrap()
    }

    #[test]
    fn render_agent_md_strips_spawn_tools_from_specialist() {
        let parsed = render_frontmatter(
            "k-example",
            Some(vec![
                "Read",
                "Agent(k-developer, k-browser)",
                "Task",
                "Workflow",
                "Skill",
            ]),
        );
        assert_eq!(
            parsed["tools"],
            serde_yaml::from_str::<serde_yaml::Value>("[Read, Skill]").unwrap()
        );
        assert_eq!(
            parsed["disallowedTools"],
            serde_yaml::from_str::<serde_yaml::Value>("[Agent, Task, Workflow]").unwrap()
        );
    }

    #[test]
    fn render_agent_md_denies_spawn_tools_for_specialist_without_tools_list() {
        let parsed = render_frontmatter("k-example", None);
        assert!(parsed.get("tools").is_none());
        assert_eq!(
            parsed["disallowedTools"],
            serde_yaml::from_str::<serde_yaml::Value>("[Agent, Task, Workflow]").unwrap()
        );
    }

    #[test]
    fn render_agent_md_keeps_spawn_tools_for_orchestrator() {
        let parsed = render_frontmatter("konductor", Some(vec!["Workflow", "Agent(k-developer)"]));
        assert_eq!(
            parsed["tools"],
            serde_yaml::from_str::<serde_yaml::Value>("[Workflow, Agent(k-developer)]").unwrap()
        );
        assert!(render_frontmatter("konductor", None)
            .get("disallowedTools")
            .is_none());
    }

    /// Regression guard: an agent whose `claudeCli` sets
    /// `allowedTools`/`hooks`/`mcpServers` must render all three as
    /// their own frontmatter keys, grounded against the real Claude Code
    /// materialization cited in the module docstring -- `mcpServers` in
    /// particular as a sequence of single-key maps, not a plain map
    /// keyed by server name.
    #[test]
    fn render_agent_md_renders_allowed_tools_hooks_and_mcp_servers_when_set() {
        let mut hooks = IndexMap::new();
        hooks.insert(
            "SessionStart".to_string(),
            serde_json::json!([{"matcher": "startup", "hooks": [{"type": "command", "command": "echo hi"}]}]),
        );
        let mut mcp_servers = IndexMap::new();
        mcp_servers.insert(
            "example-mcp".to_string(),
            McpServerDef {
                command: Some("uvx".to_string()),
                args: vec!["example-mcp@latest".to_string()],
                url: None,
            },
        );
        let claude = ClaudeCliConfig {
            allowed_tools: vec!["Read".to_string(), "Write".to_string()],
            hooks,
            mcp_servers,
            ..Default::default()
        };
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        let frontmatter_yaml = rendered
            .split("---\n")
            .nth(1)
            .expect("frontmatter section present");
        let parsed: serde_yaml::Value = serde_yaml::from_str(frontmatter_yaml).unwrap();

        assert_eq!(
            parsed["allowedTools"].as_sequence().unwrap(),
            &vec![
                serde_yaml::Value::String("Read".to_string()),
                serde_yaml::Value::String("Write".to_string()),
            ]
        );
        assert_eq!(
            parsed["hooks"]["SessionStart"][0]["matcher"].as_str(),
            Some("startup"),
            "hooks must render as the raw passthrough structure, got: {frontmatter_yaml}"
        );
        let mcp_seq = parsed["mcpServers"]
            .as_sequence()
            .expect("mcpServers must render as a sequence, not a map");
        assert_eq!(mcp_seq.len(), 1);
        assert_eq!(
            mcp_seq[0]["example-mcp"]["command"].as_str(),
            Some("uvx"),
            "expected a single-key map per mcpServers entry, got: {frontmatter_yaml}"
        );
        assert_eq!(
            mcp_seq[0]["example-mcp"]["args"].as_sequence().unwrap(),
            &vec![serde_yaml::Value::String("example-mcp@latest".to_string())]
        );
    }

    /// Companion to the test above: an agent whose `claudeCli` sets NONE
    /// of `allowedTools`/`hooks`/`mcpServers` (the `ClaudeCliConfig`
    /// default -- each an empty collection) must omit all three
    /// frontmatter keys entirely, matching the live materialization
    /// grounding in the module docstring (an agent declaring none of
    /// the three has no `allowedTools:`/`hooks:`/`mcpServers:` line at
    /// all, not an empty value).
    #[test]
    fn render_agent_md_omits_allowed_tools_hooks_and_mcp_servers_when_empty() {
        let claude = ClaudeCliConfig::default();
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        assert!(!rendered.contains("\nallowedTools:"), "got: {rendered}");
        assert!(!rendered.contains("hooks:"), "got: {rendered}");
        assert!(!rendered.contains("mcpServers:"), "got: {rendered}");
    }

    /// Regression guard: `hooks`/`mcp_servers` are `IndexMap`s, so their
    /// source key order must survive rendering unchanged rather than
    /// being alphabetized -- mirrors `kiro_cli_v2.rs`'s own
    /// `transform_preserves_non_alphabetical_hooks_key_order`/
    /// `transform_preserves_non_alphabetical_mcp_servers_key_order`.
    #[test]
    fn render_agent_md_preserves_non_alphabetical_hooks_and_mcp_servers_key_order() {
        let mut hooks = IndexMap::new();
        hooks.insert("zebra-hook".to_string(), serde_json::json!([]));
        hooks.insert("apple-hook".to_string(), serde_json::json!([]));

        let mut mcp_servers = IndexMap::new();
        mcp_servers.insert("zebra-mcp".to_string(), McpServerDef::default());
        mcp_servers.insert("apple-mcp".to_string(), McpServerDef::default());

        let claude = ClaudeCliConfig {
            hooks,
            mcp_servers,
            ..Default::default()
        };
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        let hooks_zebra = rendered.find("zebra-hook").unwrap();
        let hooks_apple = rendered.find("apple-hook").unwrap();
        assert!(
            hooks_zebra < hooks_apple,
            "expected hooks keys in source order (zebra-hook, apple-hook), got: {rendered}"
        );
        let mcp_zebra = rendered.find("zebra-mcp").unwrap();
        let mcp_apple = rendered.find("apple-mcp").unwrap();
        assert!(
            mcp_zebra < mcp_apple,
            "expected mcpServers keys in source order (zebra-mcp, apple-mcp), got: {rendered}"
        );
    }

    // ── dependencies.mcpRegistry -> rendered mcpServers frontmatter ────────

    /// CRITICAL regression guard for the fix in this module: an agent
    /// declaring `dependencies.mcpRegistry` but no
    /// `clientConfig.claudeCli.mcpServers` at all (`k-browser`'s and
    /// `k-architect`'s real shape) must still render a `mcpServers:`
    /// frontmatter key built from the registry -- before this fix,
    /// `mcp_registry` was parsed but never read by this transformer, so an
    /// agent granting `mcp__playwright-mcp__*` in `tools` rendered with no
    /// `mcpServers:` key naming how to launch that server at all.
    #[test]
    fn render_agent_md_renders_mcp_servers_from_dependencies_mcp_registry_when_claude_cli_mcp_servers_is_empty(
    ) {
        let claude = ClaudeCliConfig {
            tools: Some(vec!["mcp__playwright-mcp__*".to_string()]),
            ..Default::default()
        };
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let mut mcp_registry = BTreeMap::new();
        mcp_registry.insert(
            "playwright-mcp".to_string(),
            McpServerDef {
                command: None,
                args: vec![
                    "-y".to_string(),
                    "@playwright/mcp@latest".to_string(),
                    "--output-dir".to_string(),
                    "browser-output".to_string(),
                ],
                url: None,
            },
        );
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &mcp_registry,
        )
        .unwrap();

        let frontmatter_yaml = rendered
            .split("---\n")
            .nth(1)
            .expect("frontmatter section present");
        let parsed: serde_yaml::Value = serde_yaml::from_str(frontmatter_yaml).unwrap();
        let mcp_seq = parsed["mcpServers"]
            .as_sequence()
            .expect("mcpServers must render as a sequence, got no such key or wrong shape");
        assert_eq!(mcp_seq.len(), 1);
        assert_eq!(
            mcp_seq[0]["playwright-mcp"]["args"].as_sequence().unwrap(),
            &vec![
                serde_yaml::Value::String("-y".to_string()),
                serde_yaml::Value::String("@playwright/mcp@latest".to_string()),
                serde_yaml::Value::String("--output-dir".to_string()),
                serde_yaml::Value::String("browser-output".to_string()),
            ]
        );
        assert!(
            mcp_seq[0]["playwright-mcp"].get("command").is_none()
                || mcp_seq[0]["playwright-mcp"]["command"].is_null(),
            "no command was declared in the registry entry, so none should render, got: {frontmatter_yaml}"
        );
    }

    /// Companion to the test above: when an agent declares the SAME server
    /// name in both `dependencies.mcpRegistry` AND
    /// `clientConfig.claudeCli.mcpServers`, the explicit `claudeCli`
    /// definition wins for that name (the author is customizing the
    /// Claude-specific launch config), while a registry entry under a
    /// DIFFERENT name still comes through unmodified.
    #[test]
    fn render_agent_md_explicit_claude_cli_mcp_server_overrides_same_named_registry_entry() {
        let mut mcp_servers = IndexMap::new();
        mcp_servers.insert(
            "aws-mcp".to_string(),
            McpServerDef {
                command: Some("custom-command".to_string()),
                args: vec!["--claude-specific-flag".to_string()],
                url: None,
            },
        );
        let claude = ClaudeCliConfig {
            mcp_servers,
            ..Default::default()
        };
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let mut mcp_registry = BTreeMap::new();
        mcp_registry.insert(
            "aws-mcp".to_string(),
            McpServerDef {
                command: Some("uvx".to_string()),
                args: vec!["mcp-proxy-for-aws@latest".to_string()],
                url: None,
            },
        );
        mcp_registry.insert(
            "another-mcp".to_string(),
            McpServerDef {
                command: Some("another-command".to_string()),
                args: vec![],
                url: None,
            },
        );
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &mcp_registry,
        )
        .unwrap();

        let frontmatter_yaml = rendered
            .split("---\n")
            .nth(1)
            .expect("frontmatter section present");
        let parsed: serde_yaml::Value = serde_yaml::from_str(frontmatter_yaml).unwrap();
        let mcp_seq = parsed["mcpServers"].as_sequence().unwrap();
        assert_eq!(mcp_seq.len(), 2, "expected both servers, no duplicates");
        // BTreeMap iterates sorted by key ("another-mcp" < "aws-mcp"
        // lexicographically), not by either insertion call's order --
        // registry entries render in THAT sorted order (see
        // `merge_mcp_servers`'s own doc comment), so "another-mcp" is
        // first here regardless of which `mcp_registry.insert` call ran
        // second above.
        assert_eq!(
            mcp_seq[0]["another-mcp"]["command"].as_str(),
            Some("another-command"),
            "a registry-only entry under a different name must still come through \
             unmodified, got: {frontmatter_yaml}"
        );
        assert_eq!(
            mcp_seq[1]["aws-mcp"]["command"].as_str(),
            Some("custom-command"),
            "the explicit claudeCli.mcpServers definition must win over the same-named \
             registry entry, got: {frontmatter_yaml}"
        );
    }

    /// Ordering regression guard: registry entries render first, in
    /// `BTreeMap`'s own sorted-by-name order, and any `claudeCli.mcpServers`
    /// entry whose name is NOT already in the registry is appended after
    /// every registry entry, in its own declared order -- not interleaved
    /// or re-sorted.
    #[test]
    fn render_agent_md_appends_claude_only_mcp_server_after_every_registry_entry() {
        let mut mcp_servers = IndexMap::new();
        mcp_servers.insert("claude-only-mcp".to_string(), McpServerDef::default());
        let claude = ClaudeCliConfig {
            mcp_servers,
            ..Default::default()
        };
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let mut mcp_registry = BTreeMap::new();
        // Deliberately out of alphabetical insertion order into the
        // BTreeMap constructor calls -- BTreeMap iterates sorted by key
        // regardless of insertion order, so "zebra-mcp" must still render
        // before "apple-mcp".
        mcp_registry.insert("zebra-mcp".to_string(), McpServerDef::default());
        mcp_registry.insert("apple-mcp".to_string(), McpServerDef::default());
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &mcp_registry,
        )
        .unwrap();

        let apple_pos = rendered.find("apple-mcp").unwrap();
        let zebra_pos = rendered.find("zebra-mcp").unwrap();
        let claude_only_pos = rendered.find("claude-only-mcp").unwrap();
        assert!(
            apple_pos < zebra_pos,
            "registry entries must render in BTreeMap's sorted order, got: {rendered}"
        );
        assert!(
            zebra_pos < claude_only_pos,
            "a claudeCli-only entry must render after every registry entry, got: {rendered}"
        );
    }

    /// Both sources empty (the pre-fix default for most agents) must still
    /// omit the `mcpServers:` key entirely, matching
    /// `render_agent_md_omits_allowed_tools_hooks_and_mcp_servers_when_empty`
    /// above -- the merge must not itself manufacture an empty-but-present
    /// key.
    #[test]
    fn render_agent_md_omits_mcp_servers_key_when_registry_and_claude_cli_both_empty() {
        let claude = ClaudeCliConfig::default();
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        assert!(!rendered.contains("mcpServers:"), "got: {rendered}");
    }

    /// End-to-end through `transform` (not just `render_agent_md` directly):
    /// confirms the `transform()` call site actually threads
    /// `agent.dependencies.mcp_registry` through, not just that the
    /// lower-level function works in isolation -- mirrors
    /// `transform_inlines_context_into_written_agent_file`'s own
    /// end-to-end shape for the context-splicing fix.
    #[test]
    fn transform_renders_mcp_servers_from_dependencies_mcp_registry_in_written_agent_file() {
        let dir = temp_dir("mcp-registry-transform-e2e");
        let mut agent = agent_with_claude("k-example", ClaudeCliConfig::default());
        agent.dependencies.mcp_registry.insert(
            "aws-mcp".to_string(),
            McpServerDef {
                command: Some("uvx".to_string()),
                args: vec!["mcp-proxy-for-aws@latest".to_string()],
                url: None,
            },
        );
        let model = CanonicalModel {
            agents: vec![agent],
            ..Default::default()
        };

        ClaudeTransformer.transform(&model, &dir).unwrap();

        let written = dir.join(expected_output_dir()).join("k-example.md");
        let contents = fs::read_to_string(&written).unwrap();
        assert!(
            contents.contains("mcpServers:"),
            "expected the transform() call site to thread dependencies.mcp_registry into the \
             rendered frontmatter, got:\n{contents}"
        );
        assert!(contents.contains("aws-mcp"), "got:\n{contents}");

        let _ = fs::remove_dir_all(&dir);
    }

    /// Data-integrity regression guard: a `claudeCli.skills` entry naming
    /// a skill that does not exist in `model.skills` must be rejected
    /// loudly, mirroring `kiro_cli_v2.rs`'s own
    /// `render_agent_file_rejects_dangling_skill_resource`. This fails
    /// (returns `Ok` instead of `Err`) if `render_agent_md`'s
    /// `skill_names.contains(..)` guard is ever removed.
    #[test]
    fn render_agent_md_rejects_dangling_skill_reference() {
        let claude = ClaudeCliConfig {
            skills: vec!["does-not-exist".to_string()],
            ..Default::default()
        };
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let result = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        );
        let err = match result {
            Ok(_) => panic!("expected a dangling claudeCli skill reference to be rejected"),
            Err(e) => e,
        };
        assert!(err.contains("k-example"));
        assert!(err.contains("does-not-exist"));
    }

    /// `transform` itself (not just `render_agent_md` in isolation) must
    /// surface the same dangling-skill failure as a transformer error,
    /// mapped to `EXIT_USAGE_ERROR` by the caller.
    #[test]
    fn transform_rejects_agent_with_dangling_claude_skill_reference() {
        let dir = temp_dir("dangling-skill-transform");
        let claude = ClaudeCliConfig {
            skills: vec!["does-not-exist".to_string()],
            ..Default::default()
        };
        let model = CanonicalModel {
            agents: vec![agent_with_claude("k-example", claude)],
            ..Default::default()
        };
        let result = ClaudeTransformer.transform(&model, &dir);
        assert!(
            result.is_err(),
            "expected transform to reject a dangling claudeCli skill reference"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    /// A `claudeCli.skills` entry naming a REAL packaged skill must
    /// still succeed once that skill is present in `model.skills` --
    /// proving the validation added above checks against the actual
    /// model, not a hardcoded rejection.
    #[test]
    fn transform_accepts_agent_whose_claude_skill_reference_exists_in_model() {
        let dir = temp_dir("real-skill-reference");
        let claude = ClaudeCliConfig {
            skills: vec!["constraints".to_string()],
            ..Default::default()
        };
        let model = CanonicalModel {
            agents: vec![agent_with_claude("k-example", claude)],
            skills: vec![minimal_skill("constraints")],
            ..Default::default()
        };
        let result = ClaudeTransformer.transform(&model, &dir);
        assert!(
            result.is_ok(),
            "expected transform to accept a claudeCli skill reference matching a real skill, got: {result:?}"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn transform_writes_one_md_file_per_claude_cli_agent() {
        let dir = temp_dir("write");
        let model = CanonicalModel {
            agents: vec![agent_with_claude("k-example", ClaudeCliConfig::default())],
            ..Default::default()
        };
        ClaudeTransformer.transform(&model, &dir).unwrap();

        let written = dir.join(expected_output_dir()).join("k-example.md");
        assert!(written.exists());
        let contents = fs::read_to_string(&written).unwrap();
        assert!(contents.starts_with("---\n"));
        assert!(contents.contains("name: k-example"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn transform_on_empty_model_writes_nothing_and_succeeds() {
        let dir = temp_dir("empty-model");
        let model = CanonicalModel::default();
        assert!(ClaudeTransformer.transform(&model, &dir).is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn transform_writes_skill_md_and_auxiliary_file_with_executable_bit() {
        let dir = temp_dir("skill-write");
        let mut skill = minimal_skill("konductor-example-skill");
        skill.auxiliary_files.push(AuxiliaryFile {
            relative_path: PathBuf::from("scripts/run.sh"),
            content: b"#!/bin/sh\necho hi\n".to_vec(),
            executable: true,
        });
        let model = CanonicalModel {
            skills: vec![skill],
            ..Default::default()
        };

        ClaudeTransformer.transform(&model, &dir).unwrap();

        let skill_dir = dir
            .join(ClaudeTransformer.name())
            .join(SKILLS_CONTENT_TYPE_DIR)
            .join("konductor-example-skill");
        let skill_md = skill_dir.join("SKILL.md");
        assert!(skill_md.exists());
        assert_eq!(
            fs::read_to_string(&skill_md).unwrap(),
            "---\nname: konductor-example-skill\ndescription: A test skill.\n---\n\n# Body\n\nContent.\n"
        );

        let script = skill_dir.join("scripts/run.sh");
        assert!(script.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let script_mode = fs::metadata(&script).unwrap().permissions().mode() & 0o777;
            assert_eq!(
                script_mode, 0o755,
                "executable auxiliary file must be 0o755"
            );
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn transform_writes_one_sop_md_file_per_sop() {
        let dir = temp_dir("sop-write");
        let model = CanonicalModel {
            sops: vec![SopDef {
                name: "k-example-sop".to_string(),
                body: "# Example SOP\n\nBody.\n".to_string(),
            }],
            ..Default::default()
        };

        ClaudeTransformer.transform(&model, &dir).unwrap();

        let written = dir
            .join(ClaudeTransformer.name())
            .join(SOPS_CONTENT_TYPE_DIR)
            .join("k-example-sop.sop.md");
        assert!(written.exists());
        assert_eq!(
            fs::read_to_string(&written).unwrap(),
            "# Example SOP\n\nBody.\n"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn transform_writes_context_file() {
        let dir = temp_dir("context-write");
        let model = CanonicalModel {
            context: vec![ContextDef {
                name: "routing-rules.md".to_string(),
                body: "# Routing rules\n".to_string(),
            }],
            ..Default::default()
        };

        ClaudeTransformer.transform(&model, &dir).unwrap();

        let written = dir
            .join(ClaudeTransformer.name())
            .join(CONTEXT_CONTENT_TYPE_DIR)
            .join("routing-rules.md");
        assert_eq!(fs::read_to_string(&written).unwrap(), "# Routing rules\n");

        let _ = fs::remove_dir_all(&dir);
    }

    /// An agent with a declared context file must have that file's content
    /// appear INLINE in its rendered `.md` body, wrapped in the
    /// `<Context: name>...</Context: name>` marker convention -- not
    /// merely written unreferenced to `dist/claude/context/`.
    #[test]
    fn render_agent_md_inlines_context_content_with_marker() {
        let claude_cfg = ClaudeCliConfig::default();
        let agent = agent_with_claude("k-example", claude_cfg);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let context_names = vec!["routing-rules.md".to_string()];
        let context_defs = vec![ContextDef {
            name: "routing-rules.md".to_string(),
            body: "# Routing rules\n\nDelegate everything.\n".to_string(),
        }];
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &context_names,
            &context_defs,
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        assert!(
            rendered.contains("You are a test agent."),
            "the original system prompt must still be present"
        );
        assert!(
            rendered.contains("<Context: routing-rules.md>\n# Routing rules\n\nDelegate everything.\n</Context: routing-rules.md>"),
            "expected an inline context block with the exact marker convention, got:\n{rendered}"
        );
        // The context block must come AFTER the system prompt, not
        // before -- matching the live materialization's own ordering.
        let prompt_pos = rendered.find("You are a test agent.").unwrap();
        let context_pos = rendered.find("<Context: routing-rules.md>").unwrap();
        assert!(prompt_pos < context_pos);
    }

    /// Two context files render as two separate blocks, in
    /// `context_names` order, each independently wrapped -- not merged
    /// into one block or reordered.
    #[test]
    fn render_agent_md_inlines_multiple_context_blocks_in_order() {
        let claude_cfg = ClaudeCliConfig::default();
        let agent = agent_with_claude("k-example", claude_cfg);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let context_names = vec!["first.md".to_string(), "second.md".to_string()];
        let context_defs = vec![
            ContextDef {
                name: "first.md".to_string(),
                body: "First content.\n".to_string(),
            },
            ContextDef {
                name: "second.md".to_string(),
                body: "Second content.\n".to_string(),
            },
        ];
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &context_names,
            &context_defs,
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();

        let first_pos = rendered.find("<Context: first.md>").unwrap();
        let second_pos = rendered.find("<Context: second.md>").unwrap();
        assert!(
            first_pos < second_pos,
            "blocks must render in declared order"
        );
        assert!(rendered.contains("<Context: first.md>\nFirst content.\n</Context: first.md>"));
        assert!(rendered.contains("<Context: second.md>\nSecond content.\n</Context: second.md>"));
    }

    /// An agent with no declared context names renders with no
    /// `<Context: ...>` block at all -- the body is exactly the
    /// unmodified system prompt, matching the pre-fix behavior for
    /// agents that don't use context.
    #[test]
    fn render_agent_md_with_no_context_names_has_no_context_block() {
        let claude_cfg = ClaudeCliConfig::default();
        let agent = agent_with_claude("k-example", claude_cfg);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();
        assert!(!rendered.contains("<Context:"));
        assert!(rendered.ends_with("You are a test agent."));
    }

    #[test]
    fn render_agent_md_emits_each_preload_name_once_in_first_occurrence_order() {
        let claude = ClaudeCliConfig {
            skills: ["b", "a", "b", "a"].iter().map(|s| s.to_string()).collect(),
            ..Default::default()
        };
        let agent = agent_with_claude("k-example", claude);
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let skill_names: HashSet<&str> = ["a", "b"].into_iter().collect();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &skill_names,
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();
        let frontmatter_yaml = rendered.splitn(3, "---\n").nth(1).unwrap();
        let parsed: serde_yaml::Value = serde_yaml::from_str(frontmatter_yaml).unwrap();
        assert_eq!(
            parsed["skills"],
            serde_yaml::to_value(vec!["b", "a"]).unwrap()
        );
    }

    fn preloaded(names: &[&str]) -> Vec<String> {
        names.iter().map(|n| n.to_string()).collect()
    }

    #[test]
    fn on_demand_skills_block_lists_declared_minus_preloaded_in_declared_order() {
        let block = render_on_demand_skills_block(
            &["constraints", "zeta", "alpha", "backend-review", "zeta"],
            &preloaded(&["constraints", "backend-review", "claude-teams-behavior"]),
        )
        .unwrap();
        assert_eq!(
            block,
            "## Skills you can load\n\nThese skills are yours but are not preloaded. Load one by \
             name with the `Skill` tool when the task or your brief calls for it: `zeta`, `alpha`."
        );
        assert!(!block.contains("claude-teams-behavior"));
    }

    #[test]
    fn on_demand_skills_block_is_none_when_everything_declared_is_preloaded() {
        assert!(render_on_demand_skills_block(&["a"], &preloaded(&["a", "b"])).is_none());
        assert!(render_on_demand_skills_block(&[], &preloaded(&["a"])).is_none());
    }

    #[test]
    fn on_demand_skills_block_contains_no_em_or_en_dashes() {
        let block = render_on_demand_skills_block(&["a", "b"], &[]).unwrap();
        assert!(!block.contains('\u{2014}') && !block.contains('\u{2013}'));
    }

    #[test]
    fn render_agent_md_puts_skills_block_one_blank_line_after_last_context_block() {
        let agent = agent_with_claude("k-example", ClaudeCliConfig::default());
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let context_names = vec!["rules.md".to_string()];
        let context_defs = vec![ContextDef {
            name: "rules.md".to_string(),
            body: "Rules.\n".to_string(),
        }];
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &context_names,
            &context_defs,
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &["backend-review"],
            },
            &BTreeMap::new(),
        )
        .unwrap();
        assert!(
            rendered.ends_with(
                "</Context: rules.md>\n\n## Skills you can load\n\nThese skills are yours but are \
                 not preloaded. Load one by name with the `Skill` tool when the task or your \
                 brief calls for it: `backend-review`."
            ),
            "got:\n{rendered}"
        );
    }

    #[test]
    fn render_agent_md_without_context_trims_prompt_before_skills_block() {
        let mut agent = agent_with_claude("k-example", ClaudeCliConfig::default());
        agent.config.system_prompt = "prompt text\n".to_string();
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &["backend-review"],
            },
            &BTreeMap::new(),
        )
        .unwrap();
        assert!(
            rendered.contains("prompt text\n\n## Skills you can load"),
            "got:\n{rendered}"
        );
        assert!(!rendered.contains("\n\n\n"), "got:\n{rendered}");
    }

    #[test]
    fn render_agent_md_without_context_or_skills_block_keeps_prompt_verbatim() {
        let mut agent = agent_with_claude("k-example", ClaudeCliConfig::default());
        agent.config.system_prompt = "prompt text\n".to_string();
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();
        assert!(
            rendered.ends_with("---\n\nprompt text\n"),
            "got:\n{rendered}"
        );
    }

    /// End-to-end through `transform`, not just `render_agent_md`
    /// directly: an agent declaring a context name, run through the
    /// full transformer, produces a written `.md` file whose content
    /// contains the inlined block -- confirms the `transform` call site
    /// actually threads `agent.dependencies.context.context_names` and
    /// `model.context` through, not just that the lower-level function
    /// works in isolation.
    #[test]
    fn transform_inlines_context_into_written_agent_file() {
        let dir = temp_dir("context-inline-e2e");
        let mut agent = agent_with_claude("k-example", ClaudeCliConfig::default());
        agent.dependencies.context.context_names = vec!["routing-rules.md".to_string()];
        let model = CanonicalModel {
            agents: vec![agent],
            context: vec![ContextDef {
                name: "routing-rules.md".to_string(),
                body: "# Routing rules\n".to_string(),
            }],
            ..Default::default()
        };

        ClaudeTransformer.transform(&model, &dir).unwrap();

        let written = dir.join(expected_output_dir()).join("k-example.md");
        let contents = fs::read_to_string(&written).unwrap();
        assert!(
            contents.contains(
                "<Context: routing-rules.md>\n# Routing rules\n</Context: routing-rules.md>"
            ),
            "expected inlined context block in written agent file, got:\n{contents}"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    /// Security regression guard: `ParsedAgentSpec` can be constructed
    /// directly (bypassing the parser's `validate_agent_name`), so
    /// `transform` must reject a path-traversal name on its own.
    #[test]
    fn transform_rejects_path_traversal_agent_name_constructed_without_parser() {
        let output_root = temp_dir("traversal-bypass");
        let escape_target = output_root.join("evil.md");

        let model = CanonicalModel {
            agents: vec![agent_with_claude("../../evil", ClaudeCliConfig::default())],
            ..Default::default()
        };

        let result = ClaudeTransformer.transform(&model, &output_root);
        assert!(
            result.is_err(),
            "expected transform to reject a path-traversal agent name"
        );
        assert!(
            !escape_target.exists(),
            "path-traversal agent name must not escape output_dir, but found: {}",
            escape_target.display()
        );

        let _ = fs::remove_dir_all(&output_root);
    }

    /// Security regression guard: a `SkillDef` built directly with a
    /// path-traversal name must be rejected by `transform` itself.
    #[test]
    fn transform_rejects_path_traversal_skill_name_constructed_without_parser() {
        let output_root = temp_dir("skill-traversal-bypass");
        let escape_target = output_root.join("SKILL.md");

        let model = CanonicalModel {
            skills: vec![minimal_skill("../../evil")],
            ..Default::default()
        };

        let result = ClaudeTransformer.transform(&model, &output_root);
        assert!(
            result.is_err(),
            "expected transform to reject a path-traversal skill name"
        );
        assert!(!escape_target.exists());

        let _ = fs::remove_dir_all(&output_root);
    }

    /// Security regression guard: `write_skill`'s real call path -- not
    /// just the isolated `path_safety::reject_unsafe_auxiliary_relative_
    /// path` predicate -- must reject a `./SKILL.md`-named auxiliary
    /// file, which collides with the skill's own generated `SKILL.md`
    /// once joined onto `skill_dir` despite not being byte-equal to the
    /// bare `SKILL.md` literal.
    #[test]
    fn transform_rejects_curdir_prefixed_skill_md_collision_constructed_without_parser() {
        let output_root = temp_dir("aux-curdir-skill-md-bypass");
        let mut skill = minimal_skill("skill-with-curdir-skill-md-aux");
        skill.auxiliary_files.push(AuxiliaryFile {
            relative_path: PathBuf::from("./SKILL.md"),
            content: b"attacker-controlled content".to_vec(),
            executable: false,
        });
        let model = CanonicalModel {
            skills: vec![skill],
            ..Default::default()
        };

        let result = ClaudeTransformer.transform(&model, &output_root);
        assert!(
            result.is_err(),
            "expected transform to reject a './SKILL.md' auxiliary file that would collide \
             with the real SKILL.md"
        );

        let _ = fs::remove_dir_all(&output_root);
    }

    /// Re-running `transform` after a skill is removed from the model
    /// must not leave the stale skill directory behind.
    #[test]
    fn transform_rerun_removes_stale_skill_output() {
        let dir = temp_dir("rerun-removes-stale");
        let first_model = CanonicalModel {
            skills: vec![minimal_skill("will-be-removed")],
            ..Default::default()
        };
        ClaudeTransformer.transform(&first_model, &dir).unwrap();
        assert!(dir
            .join(ClaudeTransformer.name())
            .join(SKILLS_CONTENT_TYPE_DIR)
            .join("will-be-removed")
            .exists());

        let second_model = CanonicalModel {
            skills: vec![minimal_skill("still-here")],
            ..Default::default()
        };
        ClaudeTransformer.transform(&second_model, &dir).unwrap();

        assert!(!dir
            .join(ClaudeTransformer.name())
            .join(SKILLS_CONTENT_TYPE_DIR)
            .join("will-be-removed")
            .exists());
        assert!(dir
            .join(ClaudeTransformer.name())
            .join(SKILLS_CONTENT_TYPE_DIR)
            .join("still-here")
            .exists());

        let _ = fs::remove_dir_all(&dir);
    }

    // ── _sop_scopes.json sidecar ──────────────────────────────────────

    /// Consistency regression guard for the Claude transformer, paired
    /// with `kiro_cli_v2.rs`'s own equivalent test. On Kiro CLI, an
    /// agent literally named `_sop_scopes` would clobber the real
    /// `_sop_scopes.json` sidecar, since both share the same `.json`
    /// output path -- see `RESERVED_SOP_SCOPES_AGENT_NAME`'s doc comment
    /// for that collision. Claude writes `<agent_name>.md` instead
    /// (`write_agent_file` below), a different filename from the `.json`
    /// sidecar, so no clobber is possible here. This test verifies only
    /// that Claude's transformer also rejects the reserved name
    /// (constructed directly via `CanonicalModel`, bypassing the
    /// parser's own `validate_agent_name` rejection), via the same
    /// `reject_unsafe_agent_name` call `write_agent_file` makes -- kept
    /// disallowed on both harnesses for naming consistency, not because
    /// Claude needs the same fix.
    #[test]
    fn transform_rejects_agent_name_constructed_without_parser_reserved_for_sop_scopes_sidecar() {
        let output_root = temp_dir("sop-scopes-reserved-name-bypass");
        let agents_dir = output_root.join(expected_output_dir());
        let sidecar_path = agents_dir.join(SOP_SCOPES_SIDECAR_FILE);

        let model = CanonicalModel {
            agents: vec![agent_with_claude("_sop_scopes", ClaudeCliConfig::default())],
            ..Default::default()
        };

        let result = ClaudeTransformer.transform(&model, &output_root);
        assert!(
            result.is_err(),
            "expected transform to reject an agent name reserved for the SOP-scope sidecar"
        );
        assert!(
            !sidecar_path.exists(),
            "the whole agents/ content type is staged and atomically swapped in, so a rejected \
             agent must leave no half-written output at all, sidecar included; found: {}",
            sidecar_path.display()
        );

        let _ = fs::remove_dir_all(&output_root);
    }

    /// Same as `agent_with_claude`, but also populates
    /// `dependencies.agentSops.agentSopNames` -- the field
    /// `write_sop_scopes_sidecar` reads directly.
    fn agent_with_claude_and_sop_names(
        name: &str,
        claude: ClaudeCliConfig,
        sop_names: &[&str],
    ) -> ParsedAgentSpec {
        let mut agent = agent_with_claude(name, claude);
        agent.dependencies.agent_sops.agent_sop_names =
            sop_names.iter().map(|n| n.to_string()).collect();
        agent
    }

    #[test]
    fn transform_writes_sop_scopes_sidecar_for_agents_with_sop_names() {
        let dir = temp_dir("sop-scopes-sidecar");
        let model = CanonicalModel {
            agents: vec![agent_with_claude_and_sop_names(
                "claude-example",
                ClaudeCliConfig::default(),
                &["ticket-sync", "code-review"],
            )],
            ..Default::default()
        };
        ClaudeTransformer.transform(&model, &dir).unwrap();

        let sidecar = dir
            .join(expected_output_dir())
            .join(SOP_SCOPES_SIDECAR_FILE);
        assert!(sidecar.exists());
        let parsed: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&sidecar).unwrap()).unwrap();
        assert_eq!(
            parsed,
            serde_json::json!({"claude-example": ["ticket-sync", "code-review"]})
        );

        let _ = fs::remove_dir_all(&dir);
    }

    /// An agent with no declared `agentSopNames` is omitted from the
    /// sidecar entirely -- same contract as the Kiro CLI transformer's
    /// own sidecar (see `kiro_cli_v2::write_sop_scopes_sidecar`'s doc
    /// comment).
    #[test]
    fn transform_omits_agents_with_no_sop_names_from_sop_scopes_sidecar() {
        let dir = temp_dir("sop-scopes-sidecar-empty");
        let model = CanonicalModel {
            agents: vec![
                agent_with_claude_and_sop_names(
                    "has-sops",
                    ClaudeCliConfig::default(),
                    &["ticket-sync"],
                ),
                agent_with_claude("no-sops", ClaudeCliConfig::default()),
            ],
            ..Default::default()
        };
        ClaudeTransformer.transform(&model, &dir).unwrap();

        let sidecar = dir
            .join(expected_output_dir())
            .join(SOP_SCOPES_SIDECAR_FILE);
        let parsed: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&sidecar).unwrap()).unwrap();
        assert_eq!(parsed, serde_json::json!({"has-sops": ["ticket-sync"]}));
        assert!(
            parsed.get("no-sops").is_none(),
            "an agent with an empty agentSopNames must be omitted, not written as an empty array"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    /// An agent with no `clientConfig.claudeCli` section at all (skipped
    /// by the main per-agent loop above) is also correctly excluded from
    /// the sidecar even if it declares `agentSopNames` -- the sidecar is
    /// scoped to this harness's own agents, same as the Markdown files.
    #[test]
    fn transform_still_writes_sop_scopes_sidecar_when_no_agents_target_claude() {
        let dir = temp_dir("sop-scopes-sidecar-no-claude-agents");
        let mut agent = agent_with_claude_and_sop_names(
            "kiro-only",
            ClaudeCliConfig::default(),
            &["ticket-sync"],
        );
        agent.client_config.claude_cli = None;
        let model = CanonicalModel {
            agents: vec![agent],
            ..Default::default()
        };
        ClaudeTransformer.transform(&model, &dir).unwrap();

        let sidecar = dir
            .join(expected_output_dir())
            .join(SOP_SCOPES_SIDECAR_FILE);
        assert!(
            sidecar.exists(),
            "the sidecar is written unconditionally per transform(), even with zero claudeCli agents"
        );
        let parsed: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&sidecar).unwrap()).unwrap();
        assert_eq!(
            parsed,
            serde_json::json!({"kiro-only": ["ticket-sync"]}),
            "write_sop_scopes_sidecar reads dependencies.agentSops.agentSopNames directly from \
             CanonicalModel.agents, independent of whether the agent has a claudeCli client config"
        );

        let _ = fs::remove_dir_all(&dir);
    }

    fn agent_with_mcp_server(
        name: &str,
        server: &str,
        kiro_allowed_tools: &[&str],
    ) -> ParsedAgentSpec {
        let mut agent = agent_with_claude(name, ClaudeCliConfig::default());
        agent
            .dependencies
            .mcp_registry
            .insert(server.to_string(), McpServerDef::default());
        agent.client_config.kiro_cli = Some(crate::cli::synth::parser::KiroCliConfig {
            allowed_tools: kiro_allowed_tools.iter().map(|t| t.to_string()).collect(),
            ..Default::default()
        });
        agent
    }

    fn read_mcp_allowed_tools_sidecar(dir: &Path) -> serde_json::Value {
        let sidecar = dir
            .join(expected_output_dir())
            .join(MCP_ALLOWED_TOOLS_SIDECAR_FILE);
        serde_json::from_str(&fs::read_to_string(&sidecar).unwrap()).unwrap()
    }

    #[test]
    fn mcp_allowed_tools_sidecar_keeps_only_registry_server_tools_sorted() {
        let dir = temp_dir("mcp-allowed-tools-sidecar");
        let model = CanonicalModel {
            agents: vec![agent_with_mcp_server(
                "k-x",
                "aws-mcp",
                &[
                    "@aws-mcp/aws___search_documentation",
                    "@aws-mcp/aws___list_regions",
                    "@builtin",
                    "fs_read",
                    "@other/x",
                ],
            )],
            ..Default::default()
        };
        ClaudeTransformer.transform(&model, &dir).unwrap();

        assert_eq!(
            read_mcp_allowed_tools_sidecar(&dir),
            serde_json::json!({"k-x": {"aws-mcp": [
                "aws___list_regions",
                "aws___search_documentation"
            ]}})
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_allowed_tools_sidecar_keeps_only_read_only_aws_mcp_tools() {
        let agents = vec![agent_with_mcp_server(
            "k-x",
            "aws-mcp",
            &[
                "@aws-mcp/aws___run_script",
                "@aws-mcp/aws___get_tasks",
                "@aws-mcp/aws___not_a_known_tool",
                "@aws-mcp/aws___read_documentation",
            ],
        )];

        let (allowed, warnings) = mcp_allowed_tools_by_agent(&agents);

        assert_eq!(
            serde_json::to_value(&allowed).unwrap(),
            serde_json::json!({"k-x": {"aws-mcp": ["aws___read_documentation"]}})
        );
        assert_eq!(warnings.len(), 3, "{warnings:?}");
        for entry in [
            "@aws-mcp/aws___run_script",
            "@aws-mcp/aws___get_tasks",
            "@aws-mcp/aws___not_a_known_tool",
        ] {
            assert!(
                warnings
                    .iter()
                    .any(|w| w.contains(&format!("{entry:?}")) && w.contains("read-only")),
                "no read-only warning for {entry}: {warnings:?}"
            );
        }
    }

    #[test]
    fn mcp_allowed_tools_sidecar_does_not_restrict_other_servers_to_the_aws_mcp_set() {
        let agents = vec![agent_with_mcp_server("k-x", "other", &["@other/run"])];

        let (allowed, warnings) = mcp_allowed_tools_by_agent(&agents);

        assert_eq!(
            serde_json::to_value(&allowed).unwrap(),
            serde_json::json!({"k-x": {"other": ["run"]}})
        );
        assert!(warnings.is_empty(), "{warnings:?}");
    }

    #[test]
    fn mcp_allowed_tools_sidecar_skips_wildcard_whole_server_and_unsafe_entries_with_warnings() {
        let dir = temp_dir("mcp-allowed-tools-sidecar-unsafe");
        let agents = vec![agent_with_mcp_server(
            "k-x",
            "aws-mcp",
            &[
                "@aws-mcp/*",
                "@aws-mcp",
                "@aws-mcp/aws___run_script(x)",
                "@aws-mcp/aws___list_regions",
                "@other/*",
            ],
        )];

        let (_, warnings) = mcp_allowed_tools_by_agent(&agents);
        assert_eq!(warnings.len(), 3, "{warnings:?}");
        for entry in ["@aws-mcp/*", "@aws-mcp", "@aws-mcp/aws___run_script(x)"] {
            assert!(
                warnings
                    .iter()
                    .any(|w| w.contains("'k-x'") && w.contains(&format!("{entry:?}"))),
                "no warning names agent k-x and entry {entry}: {warnings:?}"
            );
        }

        let model = CanonicalModel {
            agents,
            ..Default::default()
        };
        ClaudeTransformer.transform(&model, &dir).unwrap();
        assert_eq!(
            read_mcp_allowed_tools_sidecar(&dir),
            serde_json::json!({"k-x": {"aws-mcp": ["aws___list_regions"]}})
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn mcp_allowed_tools_sidecar_skips_a_registry_server_name_unsafe_for_a_rule() {
        let agents = vec![agent_with_mcp_server(
            "k-x",
            "bad.server",
            &["@bad.server/a"],
        )];

        let (allowed, warnings) = mcp_allowed_tools_by_agent(&agents);

        assert_eq!(
            serde_json::to_value(&allowed).unwrap(),
            serde_json::json!({"k-x": {}})
        );
        assert_eq!(warnings.len(), 1, "{warnings:?}");
        assert!(warnings[0].contains("\"bad.server\""), "{warnings:?}");
    }

    #[test]
    fn mcp_allowed_tools_sidecar_omits_agents_without_registry_or_claude_config() {
        let dir = temp_dir("mcp-allowed-tools-sidecar-omits");
        let mut kiro_only = agent_with_mcp_server("kiro-only", "aws-mcp", &["@aws-mcp/a"]);
        kiro_only.client_config.claude_cli = None;
        let mut filtered_out = agent_with_mcp_server("filtered-out", "aws-mcp", &["@aws-mcp/a"]);
        filtered_out.dependencies.mcp_registry.clear();
        let model = CanonicalModel {
            agents: vec![kiro_only, filtered_out],
            ..Default::default()
        };
        ClaudeTransformer.transform(&model, &dir).unwrap();

        assert_eq!(read_mcp_allowed_tools_sidecar(&dir), serde_json::json!({}));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn claude_model_id_converts_kiro_dotted_form() {
        for (kiro, claude) in [
            ("claude-sonnet-5.5", "claude-sonnet-5-5"),
            ("claude-haiku-4.5", "claude-haiku-4-5"),
            ("claude-fable-5.1", "claude-fable-5-1"),
            ("claude-sonnet-5", "claude-sonnet-5"),
            ("claude-sonnet-4.5-20250929", "claude-sonnet-4-5-20250929"),
            ("claude-opus-4-20250514", "claude-opus-4-20250514"),
        ] {
            assert_eq!(claude_model_id(kiro), claude);
        }
    }

    #[test]
    fn claude_model_id_passes_claude_code_ids_and_aliases_through() {
        for id in [
            "sonnet",
            "inherit",
            "opus",
            "claude-opus-4-1",
            "claude-sonnet-5-5",
        ] {
            assert_eq!(claude_model_id(id), id);
        }
    }

    #[test]
    fn shared_model_accepts_kiro_ids_and_auto() {
        for id in ["claude-sonnet-5.5", "claude-sonnet-5", "auto"] {
            assert!(
                check_model_shared_with_kiro("k-example", id).is_ok(),
                "{id}"
            );
        }
    }

    #[test]
    fn claude_only_agent_keeps_a_claude_code_alias_and_shared_agent_rejects_it() {
        let claude_only = |model: &str| ParsedAgentSpec {
            config: AgentConfig {
                model: model.to_string(),
                ..agent_with_claude("k-claude-only", ClaudeCliConfig::default()).config
            },
            ..agent_with_claude("k-claude-only", ClaudeCliConfig::default())
        };
        let mut shared = claude_only("sonnet");
        shared.client_config.kiro_cli = Some(Default::default());
        let model = |agents: Vec<ParsedAgentSpec>| CanonicalModel {
            agents,
            ..Default::default()
        };

        let out = temp_dir("claude-only-alias");
        ClaudeTransformer
            .transform(&model(vec![claude_only("sonnet")]), &out)
            .unwrap();
        let rendered = fs::read_to_string(out.join("claude/agents/k-claude-only.md")).unwrap();
        assert!(rendered.contains("\nmodel: sonnet\n"), "{rendered}");

        let err = ClaudeTransformer
            .transform(&model(vec![shared]), &temp_dir("shared-alias"))
            .unwrap_err();
        assert!(err.contains("Claude Code alias"), "{err}");
    }

    /// Every shipped agent spec is rendered the way `install --harness claude` writes it, and the `model:` line of the
    /// result must be `claude_model_id` of the spec's model. The dotted spec value turns into the dashed form, so a
    /// test that hand-writes the dashed form, such as the engine's Claude conformance suite, names where it comes from.
    #[test]
    fn every_shipped_agent_gets_the_converted_model_in_its_claude_file() {
        let agents = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../agents");
        let mut seen = 0;
        for entry in fs::read_dir(&agents).expect("the agents folder") {
            let path = entry.unwrap().path();
            let is_spec = path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.ends_with(".agent-spec.json"));
            if !is_spec {
                continue;
            }
            let spec = crate::cli::synth::parser::parse_agent_spec_file(&path).unwrap();
            let Some(claude) = spec.client_config.claude_cli.as_ref() else {
                continue;
            };
            let packaged: HashSet<&str> = claude.skills.iter().map(String::as_str).collect();
            let rendered = render_agent_md(
                &spec.name,
                &spec.config,
                claude,
                &[],
                &[],
                AgentSkills {
                    packaged: &packaged,
                    declared: &[],
                },
                &BTreeMap::new(),
            )
            .unwrap();
            let expected = format!("\nmodel: {}\n", claude_model_id(&spec.config.model));
            assert!(
                rendered.contains(&expected),
                "{}: expected `{}` in the rendered file",
                spec.name,
                expected.trim()
            );
            seen += 1;
        }
        assert!(seen >= 2, "found only {seen} shipped Claude agents");
    }

    /// The agent files that `konductor install` writes for every harness are never refused as unreadable or ambiguous by
    /// the catalog that the trust summary and the runner use. Each harness refuses a file with a wrongly typed field, so
    /// the field tables must accept what the transformers write. Every shipped agent is synthesized into a scratch
    /// folder and read back through the catalog as the project's agent.
    #[test]
    fn every_shipped_agent_file_of_every_harness_is_read_by_the_catalog_and_none_is_ambiguous() {
        use crate::cli::synth::kiro_cli_v2::KiroCliV2Transformer;
        use crate::cli::synth::kiro_cli_v3::KiroCliV3Transformer;
        use crate::cli::synth::parse_canonical::parse_canonical;
        use crate::cli::synth::HarnessTransformer;
        use workflow_adapters::FileAgentCatalog;
        use workflow_core::ports::{AgentCatalog, AgentTools, Runner};

        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let model = parse_canonical(&source).expect("the shipped agents parse");
        let out = temp_dir("shipped-agents");
        let transformers: [(&dyn HarnessTransformer, &str, &str, Runner); 3] = [
            (
                &ClaudeTransformer,
                "claude",
                ".claude/agents",
                Runner::Claude,
            ),
            (
                &KiroCliV2Transformer,
                "kiro-cli-v2",
                ".kiro/agents",
                Runner::KiroCli,
            ),
            (
                &KiroCliV3Transformer,
                "kiro-v3",
                ".kiro/agents",
                Runner::KiroCli,
            ),
        ];
        let mut checked = 0;
        let mut shadowed_checked = 0;
        for (transformer, harness, folder, runner) in transformers {
            transformer.transform(&model, &out).expect("synthesize");
            let project = temp_dir(&format!("shipped-project-{harness}"));
            let agents = project.join(folder);
            fs::create_dir_all(&agents).unwrap();
            // The same files in the home folder, so that a file of the project has a farther one and must match a shape
            // the harness is known to load, not only be the lone file.
            let home = temp_dir(&format!("shipped-home-{harness}"));
            fs::create_dir_all(home.join(folder)).unwrap();
            let mut ids = Vec::new();
            for entry in fs::read_dir(out.join(harness).join("agents")).unwrap() {
                let path = entry.unwrap().path();
                let name = path.file_name().unwrap().to_string_lossy().into_owned();
                // The scope files next to the agents are not agents.
                let ext = if runner == Runner::Claude {
                    ".md"
                } else {
                    ".json"
                };
                if !name.ends_with(ext) || name.starts_with('_') {
                    continue;
                }
                fs::copy(&path, agents.join(&name)).unwrap();
                fs::copy(&path, home.join(folder).join(&name)).unwrap();
                ids.push(name.trim_end_matches(ext).to_string());
            }
            assert!(ids.len() >= 8, "{harness}: found only {ids:?}");
            let catalog = FileAgentCatalog::new(&project, None);
            let shadowing = FileAgentCatalog::new(&project, Some(&home));
            for id in ids {
                let found = catalog
                    .definitions(&id)
                    .into_iter()
                    .find(|d| d.runner == runner)
                    .unwrap_or_else(|| panic!("{harness}: no definition of {id}"));
                assert!(
                    !found.ambiguous,
                    "{harness}/{id}: ambiguous: {:?}",
                    found.tools
                );
                let shadowed = shadowing
                    .definitions(&id)
                    .into_iter()
                    .find(|d| d.runner == runner)
                    .unwrap_or_else(|| {
                        panic!("{harness}: no definition of {id} with a farther file")
                    });
                // The Kiro CLI 2 file of `k-browser` has a `playwright-mcp` server with `args` and no `command`, `url`
                // or `type`. Kiro CLI 3.7.1 skips such a file on the V2 engine (a chat with it answers "Mode not found")
                // and loads it on the V3 engine, so with a farther file this build cannot say which one runs. That is a
                // defect of the shipped file, not of the check, tracked in #440. This exception goes away when the
                // file is fixed.
                let skipped_by_kiro_2 = harness == "kiro-cli-v2" && id == "k-browser";
                assert_eq!(
                    shadowed.ambiguous, skipped_by_kiro_2,
                    "{harness}/{id}: with a farther file: {:?}",
                    shadowed.tools
                );
                shadowed_checked += 1;
                // The Claude files end with a `disallowedTools:` list in column 0, which the catalog does not read, so their
                // tools show as unreadable. That is a different matter from a wrongly typed field and is not asserted here.
                if runner == Runner::KiroCli {
                    assert!(
                        matches!(found.tools, AgentTools::Listed(_)),
                        "{harness}/{id}: unreadable tools: {:?}",
                        found.tools
                    );
                }
                checked += 1;
            }
            let _ = fs::remove_dir_all(&project);
            let _ = fs::remove_dir_all(&home);
        }
        let _ = fs::remove_dir_all(&out);
        assert!(checked >= 24, "checked only {checked} agent files");
        assert_eq!(shadowed_checked, checked);
        eprintln!(
            "shipped agent files checked: {checked}, with a farther file: {shadowed_checked}"
        );
    }

    #[test]
    fn claude_model_id_maps_auto_to_inherit() {
        assert_eq!(claude_model_id("auto"), "inherit");
    }

    #[test]
    fn shared_model_rejects_dashed_form_with_dotted_hint() {
        for (dashed, dotted) in [
            ("claude-sonnet-5-5", "claude-sonnet-5.5"),
            ("claude-sonnet-4-5-20250929", "claude-sonnet-4.5-20250929"),
        ] {
            let err = check_model_shared_with_kiro("k-example", dashed).unwrap_err();
            assert!(err.contains("k-example"), "{err}");
            assert!(err.contains("Kiro CLI does not recognize"), "{err}");
            assert!(err.contains(&format!("use '{dotted}'")), "{err}");
        }
    }

    #[test]
    fn shared_model_rejects_claude_code_aliases() {
        for alias in ["inherit", "sonnet", "opus", "haiku"] {
            let err = check_model_shared_with_kiro("k-example", alias).unwrap_err();
            assert!(err.contains("k-example"), "{err}");
            assert!(err.contains("Claude Code alias"), "{err}");
            assert!(err.contains("'auto'"), "{err}");
        }
    }

    #[test]
    fn shared_model_rejects_unknown_shapes() {
        for id in [
            "gpt-5",
            "Auto",
            "Claude-Sonnet-5.5",
            "claude-sonnet-5.",
            "claude-sonnet..5",
            "claude-sonnet-5.5.5",
            "",
            "claude-sonet-5.5",
            "claude-sonnet-555",
            "claude-x",
            "claude-3.7-sonnet",
            "claude-sonnet-5.5-2026",
            "claude-sonnet-5-5-2026",
        ] {
            let err = check_model_shared_with_kiro("k-example", id).unwrap_err();
            assert!(err.contains("k-example"), "{err}");
            assert!(err.contains("expected a Kiro CLI model ID"), "{err}");
        }
    }

    #[test]
    fn render_agent_md_writes_claude_code_model_id() {
        let mut agent = agent_with_claude("k-example", ClaudeCliConfig::default());
        agent.config.model = "claude-sonnet-5.5".to_string();
        let claude_cfg = agent.client_config.claude_cli.as_ref().unwrap();
        let rendered = render_agent_md(
            "k-example",
            &agent.config,
            claude_cfg,
            &[],
            &[],
            AgentSkills {
                packaged: &HashSet::new(),
                declared: &[],
            },
            &BTreeMap::new(),
        )
        .unwrap();
        assert!(
            rendered.contains("\nmodel: claude-sonnet-5-5\n"),
            "{rendered}"
        );
    }
}
