#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Apply source-derived content updates to the published user-guide HTML bundles.

The published guide is a hand-authored single-page app whose prose and data live
in the JSON-encoded page inside each bundle (see ``htmlbundle``). It is not a
render of the Markdown, so it cannot simply be regenerated from it -- but the
facts it states must still match the source tree.

This script carries the facts that drift: roster counts, per-agent model/skill/SOP
figures, the SOP catalogue, and the command surface. Every edit is an exact-match
replacement that ASSERTS its target exists, so a bundle that has moved on fails
loudly here instead of being silently half-patched.

Renames are NOT done here -- ``tools/user-guide-sync/apply-renames.py`` owns those
for both Markdown and HTML, from one map.

    python3 tools/build-user-guide/sync-html-content.py            # preview
    python3 tools/build-user-guide/sync-html-content.py --apply    # write

Exit codes: 0 = applied/nothing to do, 1 = an edit's target was not found, 64 = bad layout.
"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "user-guide-sync"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
import htmlbundle  # noqa: E402
from html_sop_edits import SOP_EDITS  # noqa: E402


def _code(text):
    """Inline code span in the bundle's prose markup."""
    return f"<code style=\"font-family:'JetBrains Mono',monospace;font-size:.87em;color:var(--tx)\">{text}</code>"


def _mono(text):
    """Plain monospace span used by the quick-start and install pages."""
    return f"<span style=\"font-family:'JetBrains Mono',monospace;font-size:13px;color:var(--tx)\">{text}</span>"


def _chip(text):
    """Highlighted monospace span used by the quick-start step 4 prose."""
    return (
        "<span style=\"font-family:'JetBrains Mono',monospace;font-size:13px;color:var(--tx);"
        f"background:rgba(124,92,255,.16);border-radius:5px;padding:1.5px 6px\">{text}</span>"
    )


# Each entry: (label, old, new). `old` must appear exactly once unless `count` is
# given. Sourced from agents/*.agent-spec.json, agent-sops/, skills/, cli/README.md.
EDITS = [
    # ---- contributing: k-specialist-rules.md (count chained; row appended) ----
    ('contributing: eight files', 'Seven files control seven different things.', 'Eight files control eight different things.'),
    ('contributing: specialist rules row', '{ k: "context/k-core-rules.md", v: "Rules every agent must follow, NEVER DO rules, writing habits, and engineering practices, loaded at session start for every agent" },', '{ k: "context/k-core-rules.md", v: "Rules every agent must follow, NEVER DO rules, writing habits, and engineering practices, loaded at session start for every agent" },\n          { k: "context/k-specialist-rules.md", v: "What a k-* specialist does at a handoff: specialist handoff rules, loaded at session start for the eight k-* specialists" },'),
    # ---- review ceilings deliver with UNRESOLVED: (chained: current text -> new) ----
    ('concepts: no repeat review: UNRESOLVED delivery',
     "k-delegate</span> step 8). A review finding gets one fix, a fresh build and test run for code, and one re-review of every first-review CRITICAL or IMPORTANT finding plus the fix and what depends on it; a first-review finding in the task's own output still open, or any CRITICAL or IMPORTANT finding the re-review reports in the task's own output, carried over or new, or caused by the fix, blocks done, and the orchestrator stops and reports it to you; a finding in code the task did not add or change, and the fix did not cause, is listed for you as pre-existing, not put in the fix brief. An SOP's own fix scope and limit on fix rounds win; a finding it leaves open is reported to you as unresolved, never dropped. An artifact that passed review is not reviewed again unless it changes. When konductor made the artifact itself or merged a parallel writer's part into it, a CRITICAL or IMPORTANT finding it would reject goes to you first and blocks done until you answer.</p>",
     "k-delegate</span> step 8). A review finding gets one fix, a fresh build and test run for code, and one re-review of every first-review CRITICAL or IMPORTANT finding plus the fix and what depends on it; a first-review finding in the task's own output still open, or any CRITICAL or IMPORTANT finding the re-review reports in the task's own output, carried over or new, or caused by the fix, keeps the task from closing as a clean pass: the orchestrator finishes the other artifacts, leaves that artifact as it is, ends its final reply with UNRESOLVED:, each open finding with its location and each artifact that depends on it, and asks you when you can answer; a finding in code the task did not add or change, and the fix did not cause, is listed for you as pre-existing, not put in the fix brief. An SOP's own fix scope and limit on fix rounds win; a finding it leaves open is listed under UNRESOLVED:, never dropped. An artifact that passed review is not reviewed again unless it changes. When konductor made the artifact itself or merged a parallel writer's part into it, a CRITICAL or IMPORTANT finding it would reject goes to you first and blocks done until you answer; when nobody can answer, it is listed in the final reply with the reason.</p>"),
    # ---- context files: k-specialist-rules.md (chained: current text -> new) ----
    ('concepts context file paragraph: names k-specialist-rules.md',
     'There are four today. <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-core-rules.md</span> holds the NEVER DO rules, the writing-habits rule, and the engineering practices, and all 11 agents load it. <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-direct-work.md</span> is loaded by konductor; <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-orchestrator-routing-rules.md</span> is loaded by the mux and cmux orchestrators; <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-orchestrator-shared.md</span> holds the handoff, split, denial and brief rules, and all three orchestrators load it. The routing rules file contains',
     'There are five today. <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-core-rules.md</span> holds the NEVER DO rules, the writing-habits rule, and the engineering practices, and all 11 agents load it. <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-specialist-rules.md</span> holds the specialist handoff rules, and the eight k-* specialists load it. <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-direct-work.md</span> is loaded by konductor; <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-orchestrator-routing-rules.md</span> is loaded by the mux and cmux orchestrators; <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-orchestrator-shared.md</span> holds the handoff, split, denial and brief rules, and all three orchestrators load it. The routing rules file contains'),
    ('concepts context files row: names k-specialist-rules.md',
     '{ k: "Context files — 4", v: "The core rules for every agent, the shared orchestrator rules, and the direct-work or routing rules, always active" }',
     '{ k: "Context files — 5", v: "The core rules for every agent, the specialist rules, the shared orchestrator rules, and the direct-work or routing rules, always active" }'),
    ('glossary context file: names k-specialist-rules.md',
     'Four exist: context/k-core-rules.md, loaded by all 11 agents; context/k-orchestrator-shared.md, loaded by all three orchestrators; context/k-direct-work.md, loaded by konductor; and context/k-orchestrator-routing-rules.md, loaded by the mux and cmux orchestrators.',
     'Five exist: context/k-core-rules.md, loaded by all 11 agents; context/k-specialist-rules.md, loaded by the eight k-* specialists; context/k-orchestrator-shared.md, loaded by all three orchestrators; context/k-direct-work.md, loaded by konductor; and context/k-orchestrator-routing-rules.md, loaded by the mux and cmux orchestrators.'),
    ('reference roster note: context files: names k-specialist-rules.md',
     'Every agent declares context/k-core-rules.md. Only the mux and cmux orchestrators also declare context/k-orchestrator-routing-rules.md; konductor declares context/k-direct-work.md. The three orchestrators also declare context/k-orchestrator-shared.md."]',
     'Every agent declares context/k-core-rules.md. The eight k-* specialists also declare context/k-specialist-rules.md. Only the mux and cmux orchestrators also declare context/k-orchestrator-routing-rules.md; konductor declares context/k-direct-work.md. The three orchestrators also declare context/k-orchestrator-shared.md."]'),
    # ---- konductor picks the design-doc skill from the request's words -----
    ("skills catalog: adversarial-design-review trigger words",
     "REACH FOR IT: You want the design attacked and have no separate adversarial agent available.",
     "REACH FOR IT: You want the design attacked: the request says review the design, stress-test or challenge. "
     "konductor loads it from those words."),
    ("skills catalog: adversarial-design-review declared by konductor",
     "konductor loads it from those words. · DECLARED BY: architect\"",
     "konductor loads it from those words. · DECLARED BY: architect, konductor\""),
    ("skills catalog: design-quality-check trigger words",
     "REACH FOR IT: The doc is complete but reads badly, or you suspect padding. · DECLARED BY: architect\"",
     "REACH FOR IT: The doc is complete but reads badly, or you suspect padding; the request asks whether it is "
     "ready for review or clear. konductor loads it from those words. · DECLARED BY: architect, konductor\""),
    ("skills catalog: doc-accuracy-analyzer trigger words",
     "REACH FOR IT: You need to know which claims in a document are actually true. · DECLARED BY: architect, "
     "product-manager\"",
     "REACH FOR IT: You need to know which claims in a document are actually true; the request says verify, "
     "fact-check or are the numbers right. konductor loads it from those words. · DECLARED BY: architect, "
     "product-manager, konductor\""),
    ("skills catalog: system-design-patterns trigger words",
     "REACH FOR IT: Starting a new service or feature that needs a design document. · DECLARED BY: architect\"",
     "REACH FOR IT: Starting a new service or feature that needs a design document written from requirements. "
     "konductor loads it from those words. · DECLARED BY: architect, konductor\""),
    # ---- adr-generator folded into decision-writing's ADR Mode -------------
    ("glossary: ADR entry names the folded skill",
     'Generated by the adr-generator skill and embedded inline in design documents by the k-design-doc-creation SOP.',
     "Generated by the decision-writing skill's ADR Mode and embedded inline in design documents by the k-design-doc-creation SOP."),
    ("skills catalog: fold the adr-generator row",
     '{"k":"decision-writing","v":"How to write decision records well: structure, tone, alternatives framing, consequence articulation. Its ADR Mode produces inline Architecture Decision Records (Context, Decision, Status, Alternatives Considered, Consequences). — REACH FOR IT: A significant design choice needs a written record, or your ADRs are technically complete but nobody can follow them. · DECLARED BY: architect"},',
     '{"k":"decision-writing","v":"How to write decision records well: structure, tone, alternatives framing, consequence articulation. Its ADR Mode produces inline Architecture Decision Records (Context, Decision, Status, Alternatives Considered, Consequences). — REACH FOR IT: A significant design choice needs a written record, or your ADRs are technically complete but nobody can follow them. · DECLARED BY: architect, konductor"},'),
    # ---- global roster counts ------------------------------------------------
    # The prose skills-count edit that used to live here is gone: the sentence it
    # targeted was inside the "verify it yourself" panel a reviewer asked us to
    # drop, and the replacement paragraph carries the count in its own markup.
    # Section 13's package-total check still covers that number in every
    # rendering, so nothing is unguarded by the removal.
    ("skills count (sidebar)", "Browse all 80 skills", "Browse all 79 skills"),
    ("skills count (summary)", 'skills: "All 80 skills grouped across 8 capability areas',
     'skills: "All 79 skills grouped across 8 capability areas'),
    ("skills count (catalog intro)", "intro: \"All 80 skills the package ships",
     "intro: \"All 79 skills the package ships"),
    ("skills coverage", "All 80 skills are declared by at least one agent.",
     "All 79 skills are declared by at least one agent."),
    ("install summary", "Registers the 11 agents, 80 skills, 19 SOPs, the core rules, and the orchestrator routing rules",
     "Registers the 11 agents, 79 skills, 19 SOPs, the core rules, and the orchestrator routing rules"),
    ("reference count row", '{ k: "Count", v: "80 skills · 19 SOPs" }',
     '{ k: "Count", v: "79 skills · 19 SOPs" }'),
    ("faq: skills row", '{ k: "Skills — 80", v: "On-demand knowledge modules" }',
     '{ k: "Skills — 79", v: "On-demand knowledge modules" }'),
    ("concepts SOP blurb", "<div>13 SOPs that encode multi-step procedures",
     "<div>19 SOPs that encode multi-step procedures"),
    ("SOP count (concepts)",
     "<strong style=\"color:var(--tx);font-weight:600\">The package ships 13 SOPs.</strong> Twelve are meant for you to invoke;",
     "<strong style=\"color:var(--tx);font-weight:600\">The package ships 19 SOPs.</strong> Eighteen are meant for you to invoke;"),
    ("SOP count (section intro)", "Konductor ships <strong style=\"color:var(--tx);font-weight:600\">13 SOPs</strong>",
     "Konductor ships <strong style=\"color:var(--tx);font-weight:600\">19 SOPs</strong>"),
    ("SOP section covers-all", "This section covers all 13: what each does",
     "This section covers all 19: what each does"),
    ("SOP glance heading", "All 13 SOPs at a glance", "All 19 SOPs at a glance"),
    ("SOP roster intro", '"paras":["All 13, with owning agent and required parameters.',
     '"paras":["All 19, with owning agent and required parameters.'),
    # ---- repository layout tree ---------------------------------------------
    ("layout tree SOPs", "├── agent-sops/                   13 SOPs (*.sop.md)",
     "├── agent-sops/                   19 SOPs (*.sop.md)"),
    ("layout tree skills", "├── skills/                       80 skills (<name>/SKILL.md",
     "├── skills/                       79 skills (<name>/SKILL.md"),
    # ---- aws-mcp: pinned, and synth bundles it into Claude Code and Kiro CLI agents ----
    ('reference MCP registry note: synth bundles aws-mcp',
     'note":"MCP registry entries — aws-mcp (konductor, k-architect, k-developer): command uvx, args mcp-proxy-for-aws-cli==2.0.0, https://aws-mcp.us-east-1.api.aws/mcp, --metadata, AWS_REGION=us-east-1, --skip-auth. playwright-mcp (k-browser): args -y, @playwright/mcp@latest. konductor synth --claude-bundled-mcp-servers aws-mcp (what make synth and the release build run) writes the aws-mcp entry into the Claude Code and Kiro CLI agent files, so konductor, k-architect and k-developer launch it themselves. k-architect and k-developer request all its tools (mcp__aws-mcp__* in Claude Code, @aws-mcp in Kiro CLI). konductor requests only five read-only aws-mcp tools: aws___retrieve_skill, aws___search_documentation, aws___read_documentation, aws___list_regions and aws___get_regional_availability. playwright-mcp is not bundled: k-browser requests its tools (mcp__playwright-mcp__* in Claude Code, @playwright-mcp in Kiro CLI) and you configure the server yourself.',
     'note":"MCP registry entries — aws-mcp (konductor, k-architect, k-developer): command uvx, args mcp-proxy-for-aws-cli==2.0.0, https://aws-mcp.us-east-1.api.aws/mcp, --metadata, AWS_REGION=us-east-1, --skip-auth.'
     ' playwright-mcp (k-browser): args -y, @playwright/mcp@latest. konductor synth --claude-bundled-mcp-servers aws-mcp (what make synth and the release build run) writes the aws-mcp entry into the Claude Code and Kiro CLI agent files, so konductor, k-architect and k-developer launch it themselves.'
     ' k-architect and k-developer request the eight known aws-mcp tools by name (such as mcp__aws-mcp__aws___search_documentation in Claude Code and @aws-mcp/aws___search_documentation in Kiro CLI). konductor requests only five read-only aws-mcp tools: aws___retrieve_skill, aws___search_documentation, aws___read_documentation, aws___list_regions and aws___get_regional_availability.'
     ' playwright-mcp is not bundled: k-browser requests its tools (mcp__playwright-mcp__* in Claude Code, @playwright-mcp in Kiro CLI) and you configure the server yourself.'),
    # ---- k-architect and k-developer name the known aws-mcp tools -----------
    ("concepts: k-architect per-runtime tool lists",
     'lists tools as ' + _mono('["@builtin", "subagent", "@aws-mcp"]')
     + ', while the Claude Code configuration lists '
     + _mono('["Read", "Write", "Edit", "Bash", "Glob", "Grep", "WebFetch", "WebSearch", "TodoWrite", "mcp__aws-mcp__*"]')
     + '.',
     'lists tools as ' + _mono('@builtin') + ' plus the eight known aws-mcp tools by name (such as '
     + _mono('@aws-mcp/aws___search_documentation') + '), while the Claude Code configuration lists '
     + _mono('["Read", "Write", "Edit", "Bash", "Glob", "Grep", "WebFetch", "WebSearch", "TodoWrite", "Skill"]')
     + ' plus the same eight (such as ' + _mono('mcp__aws-mcp__aws___search_documentation') + ').'),
    ("install claude: aws-mcp tools by name",
     ' via the glob ' + _mono('mcp__aws-mcp__*') + '.',
     ' by name, the eight known ones, such as '
     + _mono('mcp__aws-mcp__aws___search_documentation')
     + ', so a tool the hosted server adds later is not granted until it is classified.'),
    ("architect card: pinned aws-mcp",
     'MCP: aws-mcp, launched via uvx mcp-proxy-for-aws@latest — allowedTools grants documentation '
     'search/read, region list, and regional availability.',
     'MCP: aws-mcp, launched via uvx mcp-proxy-for-aws-cli==2.0.0 — allowedTools grants documentation '
     'search/read, region list, and regional availability.'),
    # ---- every agent loads context/k-core-rules.md ---------------------------
    ('concepts context file paragraph', 'There are two today. <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-core-rules.md</span> holds the NEVER DO rules, the writing-habits rule, and the engineering practices, and all 11 agents load it. <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-orchestrator-routing-rules.md</span> is loaded by all three orchestrators. The routing rules file contains', 'There are five today. <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-core-rules.md</span> holds the NEVER DO rules, the writing-habits rule, and the engineering practices, and all 11 agents load it. <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-specialist-rules.md</span> holds the specialist handoff rules, and the eight k-* specialists load it. <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-direct-work.md</span> is loaded by konductor; <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-orchestrator-routing-rules.md</span> is loaded by the mux and cmux orchestrators; <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-orchestrator-shared.md</span> holds the handoff, split, denial and brief rules, and all three orchestrators load it. The routing rules file contains'),
    # ---- single-writer shape: konductor does the work itself (R4-144.c) ----
    ("quick-start step 3: konductor does the work itself in auto",
     "You are now talking to the orchestrator. It does the work itself, in this one session, and spawns a fresh k-* reviewer when a phase closes (a lookup, a listing or a one-file change of at most 50 lines that builds, tests and lints clean needs none, reported with the diff stat); it spawns a specialist to do work only for a tool, skill or SOP it lacks or for parallel work on disjoint files.</p>",
     "You are now talking to the orchestrator. In the default auto mode it does the work itself, in this one session, and spawns a fresh k-* reviewer when a phase closes (a lookup, a listing or a one-file change of at most 50 lines that builds, tests and lints clean needs none, reported with the diff stat); it spawns a specialist to do work only for a tool, skill or SOP it lacks or for parallel work on disjoint files. In coordinator mode it hands every change to a specialist.</p>"),
    ("concepts context paragraph: coordinator rules, not a routing table",
     "The routing rules file contains the capability-to-agent routing table and three",
     "The routing rules file contains the coordinator rules and three"),
    ("concepts hub caption: direct-work rules are always active",
     "Hub-and-spoke: you talk only to konductor; routing rules are always active;",
     "Hub-and-spoke: you talk only to konductor; its direct-work rules are always active;"),
    ("concepts hub diagram: single-writer label",
     "HUB — READ-ONLY</div>",
     "HUB: SINGLE WRITER</div>"),
    ("concepts hub diagram: direct-work rules box",
     "color:var(--tx)\">context/ routing rules</div>",
     "color:var(--tx)\">context/ direct-work rules</div>"),
    ("AGENTS array: konductor does the work itself",
     '["konductor", "The main entry point. Coordinates everything, delegates all work, never implements directly."],',
     '["konductor", "The main entry point. Does the work itself and spawns a fresh reviewer at each phase gate."],'),
    ("glossary Orchestrator: konductor also does the work itself",
     'v: "An agent that coordinates other agents and never implements directly. Three exist:',
     'v: "An agent that coordinates other agents; konductor also does the work itself. Three exist:'),
    # Two edits around the "uc owned-by prose" fragment, which stays byte-identical
    # in the middle of this paragraph so that entry remains satisfied.
    ("use-cases owned-by-the-orchestrator: mux and cmux dispatch, konductor works in auto",
     "The mux and cmux orchestrators are dispatchers by design, and " + _code("konductor")
     + " does the work itself; no runtime enforces either shape. " + _code("konductor")
     + " <strong style=\"color:var(--tx);font-weight:600\">pre-approves reads only in Kiro CLI</strong>",
     "The mux and cmux orchestrators are dispatchers by design, and " + _code("konductor")
     + " does the work itself in the default auto mode (in coordinator mode it hands every change to a "
     + "specialist); no runtime enforces either shape. " + _code("konductor")
     + " <strong style=\"color:var(--tx);font-weight:600\">pre-approves reads only in Kiro CLI</strong>"),
    ("use-cases owned-by-the-orchestrator: konductor's Claude Code tools",
     'alone; in Claude Code it is granted <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Bash</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Write</code> and <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Edit</code> alongside <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Read</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Glob</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Grep</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">WebFetch</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">WebSearch</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">TodoWrite</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Workflow</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Skill</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">SendMessage</code>, and an <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Agent(...)</code> tool scoped to the eight specialists, and uses them as its direct-work rules allow. For the mux and cmux orchestrators only the routing rules stop them, so the dispatcher behaviour you see there is a convention rather than a wall.</p>',
     'and read-only aws-mcp lookups; in Claude Code it is granted <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Bash</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Write</code> and <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Edit</code> alongside <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Read</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Glob</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Grep</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">WebFetch</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">WebSearch</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">TodoWrite</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Workflow</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Skill</code>, <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">SendMessage</code>, and an <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">Agent(...)</code> tool scoped to the eight specialists, and uses them as its direct-work rules allow. For the mux and cmux orchestrators only the routing rules stop them, so the dispatcher behaviour you see there is a convention rather than a wall.</p>'),
    ("use-cases chain: konductor runs the steps itself",
     "So when you run this chain \"via the orchestrator\", the orchestrator reads, synthesises, and routes."
     + " The file writes, " + _code("git diff") + " calls, and build and test commands execute through"
     + " whichever specialist it delegates to — " + _code("k-developer") + " for implementation and shell work, "
     + _code("k-researcher") + " for parallel research, " + _code("k-architect") + " for escalations.</p>",
     "So when you run this chain through " + _code("konductor") + ", it reads, synthesises, writes the files"
     + " and runs the " + _code("git diff") + ", build and test commands itself, as its direct-work rules allow;"
     + " it spawns a specialist only for a tool, skill or SOP it lacks or for independent work on disjoint files ("
     + _code("k-researcher") + " for parallel research), and a fresh reviewer when a phase closes."
     + " Through the mux or cmux orchestrator the same steps execute in whichever specialist it delegates to: "
     + _code("k-developer") + " for implementation and shell work, " + _code("k-researcher")
     + " for parallel research, " + _code("k-architect") + " for escalations.</p>"),
    # A request that is the procedure of an SOP konductor does not declare goes to
    # the SOP's owner; the same reading as quick-start step 4 and k-direct-work.md.
    ("use-cases design invocation: konductor spawns the SOP owner",
     "Through the orchestrator, which routes design requests to " + _code("k-architect") + ":</p>",
     "Through the orchestrator. " + _code("konductor") + " spawns " + _code("k-architect")
     + ", which declares these SOPs, to run them; a design step inside a task it owns, " + _code("konductor")
     + " writes itself. The mux and cmux orchestrators route every design request to "
     + _code("k-architect") + ":</p>"),
    ("use-cases codebase invocation: konductor spawns the SOP owner",
     "The orchestrator routes both to " + _code("k-developer") + ", which owns both SOPs. To skip the routing hop,"
     + " start a session with the developer agent directly: " + _code("k-developer") + ", on either runtime.</p>",
     _code("konductor") + " spawns " + _code("k-developer") + ", which declares both SOPs, to run them: each is a"
     + " multi-step procedure of an SOP " + _code("konductor") + " does not declare. The mux and cmux orchestrators"
     + " route both to " + _code("k-developer") + " as well. To skip the hop, start a session with the developer"
     + " agent directly: " + _code("k-developer") + ", on either runtime.</p>"),
    ("quick-start step 4: konductor spawns the codebase-analysis owner",
     "The orchestrator routes this to " + _chip("k-developer") + ", which owns the " + _chip("k-codebase-analysis")
     + " workflow. It produces",
     _chip("konductor") + " spawns " + _chip("k-developer") + ", which owns the " + _chip("k-codebase-analysis")
     + " workflow, to run it. It produces"),
    ("quick-start step 4: konductor names the k-full-sdlc SOP",
     "Here the orchestrator routes the design to " + _chip("k-architect") + ", implementation to "
     + _chip("k-developer") + ", and test coverage to " + _chip("k-quality-assurance")
     + ", verifying each handoff before moving on.</p>",
     "Here " + _chip("konductor") + " names the " + _chip("k-full-sdlc") + " SOP and its command, then waits for"
     + " you to type it. That SOP runs each phase in a specialist subagent and reviews it before moving on.</p>"),
    ("landing column 02: konductor does the work",
     "<span style=\"font-size:14px\">The orchestrator routes it to the owner</span>",
     "<span style=\"font-size:14px\">konductor does the work in your session</span>"),
    ("landing column 03: a reviewer at each phase gate",
     "<span style=\"font-size:14px\">Maker-checker runs before every handoff</span>",
     "<span style=\"font-size:14px\">A fresh reviewer checks each phase</span>"),
    ("landing column 04: one fix and one re-review",
     "<span style=\"font-size:14px\">Failed checks re-delegate, up to 2 cycles</span>",
     "<span style=\"font-size:14px\">One fix and one re-review, then it reports</span>"),
    ("install step 5: konductor spawns the code-review owner",
     "The orchestrator routes this to " + _mono("k-developer") + ", which is the agent that declares that SOP.</p>",
     _mono("konductor") + " spawns " + _mono("k-developer") + ", the agent that declares that SOP, to run it.</p>"),
    ("use-cases card: konductor does it or spawns the SOP owner",
     "Describe what you want in plain language and let it route.</div>",
     "Describe what you want in plain language; konductor does it or spawns the agent that declares the SOP.</div>"),
    ("troubleshooting SOP fix: konductor spawns the SOP owner",
     "Either start with konductor and let it route, or go directly to the owning agent.",
     "Either start with konductor, which spawns the agent that declares the SOP, or go directly to the owning agent."),
    ("concepts hub: konductor acts on a split",
     "inputs and files, and konductor routes it.</p>",
     "inputs and files, and konductor does that step or spawns for it as its direct-work rules allow.</p>"),
    ("concepts NEVER MUTATE follow-up: mux and cmux hand off",
     "That is why the orchestrator hands file edits and shell commands to <span style=\"font-family:'JetBrains Mono',monospace;font-size:13px;color:var(--tx)\">k-developer</span> rather than doing them itself.</p>",
     "That is why the mux and cmux orchestrators hand file edits and shell commands to <span style=\"font-family:'JetBrains Mono',monospace;font-size:13px;color:var(--tx)\">k-developer</span> rather than doing them themselves.</p>"),
    # Runs before SOP_EDITS so the "sop-orch page" block (whose `new` carries the
    # same card text) is already satisfied when that entry is checked.
    ("sop-orch know card: coordinates under this SOP",
     '{ title: "The orchestrator coordinates and never implements.", body: "',
     '{ title: "Under this SOP the orchestrator coordinates; each phase runs in the agent the SOP names.", body: "'),
    ("concepts: no repeat review",
     "k-delegate</span> step 8). A review finding gets one fix, a fresh build and test run for code, and one re-review of every first-review CRITICAL or IMPORTANT finding plus the fix and what depends on it; a first-review finding in the task's own output still open, or any CRITICAL or IMPORTANT finding the re-review reports in the task's own output, carried over or new, or caused by the fix, blocks done, and the orchestrator stops and reports it to you; a finding in code the task did not add or change, and the fix did not cause, is listed for you as pre-existing, not put in the fix brief. An SOP's own fix scope and limit on fix rounds win; a finding it leaves open is reported to you as unresolved, never dropped. An artifact that passed review is not reviewed again unless it changes.</p>",
     "k-delegate</span> step 8). A review finding gets one fix, a fresh build and test run for code, and one re-review of every first-review CRITICAL or IMPORTANT finding plus the fix and what depends on it; a first-review finding in the task's own output still open, or any CRITICAL or IMPORTANT finding the re-review reports in the task's own output, carried over or new, or caused by the fix, keeps the task from closing as a clean pass: the orchestrator finishes the other artifacts, leaves that artifact as it is, ends its final reply with UNRESOLVED:, each open finding with its location and each artifact that depends on it, and asks you when you can answer; a finding in code the task did not add or change, and the fix did not cause, is listed for you as pre-existing, not put in the fix brief. An SOP's own fix scope and limit on fix rounds win; a finding it leaves open is listed under UNRESOLVED:, never dropped. An artifact that passed review is not reviewed again unless it changes. When konductor made the artifact itself or merged a parallel writer's part into it, a CRITICAL or IMPORTANT finding it would reject goes to you first and blocks done until you answer; when nobody can answer, it is listed in the final reply with the reason.</p>"),
    ("concepts: re-delegate sentence without a dash",
     "it re-delegates — <strong",
     "it re-delegates, <strong"),
    ('concepts context files row',
     '{ k: "Context files — 2", v: "The core rules for every agent and the orchestrator routing rules, always active" }',
     '{ k: "Context files — 5", v: "The core rules for every agent, the specialist rules, the shared orchestrator rules, and the direct-work or routing rules, always active" }'),
    ('glossary orchestrator entry: konductor works itself in auto',
     'konductor writes in its own session and spawns a reviewer at each phase gate.',
     'konductor writes in its own session and spawns a reviewer at each phase gate in the default auto mode. In coordinator mode it hands every change to a specialist, like the mux and cmux orchestrators.'),
    ('glossary read-only entry: mux and cmux, and konductor in coordinator mode',
     'The mux and cmux orchestrators are read-only by rule. Applied to a SOP',
     'The mux and cmux orchestrators are read-only by rule, and konductor is too in coordinator mode. Applied to a SOP'),
    ('glossary context file',
     'Two exist: context/k-core-rules.md, loaded by all 11 agents, and context/k-orchestrator-routing-rules.md, loaded by all three orchestrators.',
     'Five exist: context/k-core-rules.md, loaded by all 11 agents; context/k-specialist-rules.md, loaded by the eight k-* specialists; context/k-orchestrator-shared.md, loaded by all three orchestrators; context/k-direct-work.md, loaded by konductor; and context/k-orchestrator-routing-rules.md, loaded by the mux and cmux orchestrators.'),
    ("reference roster note: context files",
     'Every agent declares context/k-core-rules.md. Only the three orchestrators also declare context/k-orchestrator-routing-rules.md."]',
     'Every agent declares context/k-core-rules.md. The eight k-* specialists also declare context/k-specialist-rules.md. Only the mux and cmux orchestrators also declare context/k-orchestrator-routing-rules.md; konductor declares context/k-direct-work.md. The three orchestrators also declare context/k-orchestrator-shared.md."]'),
    ("agents note: context files and konductor's mode",
     "konductor declares context/k-direct-work.md and does the work itself. The three orchestrators also declare context/k-orchestrator-shared.md.",
     "konductor declares context/k-direct-work.md and does the work itself in the default auto mode. In coordinator mode it hands every change to a specialist, like the mux and cmux orchestrators. The three orchestrators also declare context/k-orchestrator-shared.md."),
    ('layout tree context',
     '│   ├── k-core-rules.md\\n│   └── k-orchestrator-routing-rules.md\\n',
     '│   ├── k-core-rules.md\\n│   ├── k-direct-work.md\\n│   ├── k-orchestrator-routing-rules.md\\n│   └── k-orchestrator-shared.md\\n'),
    ('troubleshooting context count',
     'it should report 2 registered.',
     'it should report 4 registered.'),
    ("contributing: seven files", "Five files control five different things.", "Eight files control eight different things."),
    ("contributing: core rules row",
     '{ k: "context/k-core-rules.md", v: "Rules every agent must follow, NEVER DO rules and writing habits, loaded at session start for every agent" }',
     '{ k: "context/k-core-rules.md", v: "Rules every agent must follow, NEVER DO rules, writing habits, and engineering practices, loaded at session start for every agent" }'),
    ("faq: core rules row",
     '{ k: "context/k-core-rules.md", v: "Change the core rules, the NEVER DO rules and writing habits loaded at session start for every agent" }',
     '{ k: "context/k-core-rules.md", v: "Change the core rules, the NEVER DO rules, writing habits, and engineering practices loaded at session start for every agent" }'),
    ("skills catalog: constraints row",
     "Workflow rules for every agent: maker-checker validation, severity ordering, the 2-strike circuit breaker, and the quality gate. The NEVER DO rules, writing habits, and engineering practices live in context/k-core-rules.md.",
     "Workflow rules for every agent: maker-checker validation, the 2-strike circuit breaker, and the quality gate. The NEVER DO rules, writing habits, and engineering practices live in context/k-core-rules.md."),
    ("skills catalog: constraints reach",
     "REACH FOR IT: Always on. You never invoke it; it is the floor every agent stands on.",
     "REACH FOR IT: You never invoke it. Claude Code preloads it only into subagents; otherwise it loads on demand."),
    # ---- k-architect is no longer on a different model ----------------------
    ("architect model prose",
     "Both are owned by <code style=\"font-family:'JetBrains Mono',monospace;font-size:.87em;color:var(--tx)\">k-architect</code>, which carries 38 of the package's 80 skills — close to half, and by far the largest share of any agent.",
     "Both are owned by <code style=\"font-family:'JetBrains Mono',monospace;font-size:.87em;color:var(--tx)\">k-architect</code>, which carries 37 of the package's 79 skills — close to half, and by far the largest share of any agent."),
    ("reference roster note",
     "Every agent runs claude-sonnet-5.5 on Kiro CLI and claude-sonnet-5-5 on Claude Code. Skill counts are from each spec's clientConfig.claudeCli.skills array. Claude Code preloads that list only when the agent runs as a subagent. A top-level Claude Code agent, and every agent on Kiro CLI, loads skills on demand. The list differs from dependencies.skills.skillNames in two places. konductor declares claude-teams-behavior for Claude Code only. Seven agents (the three orchestrators, k-quality-assurance, k-researcher, k-browser, k-media-analyzer) declare humanize-writing in skillNames only, so no runtime preloads it for them.",
     "Every agent runs claude-sonnet-5.5 on Kiro CLI and claude-sonnet-5-5 on Claude Code. Skill counts are from each spec's dependencies.skills.skillNames, the skills its agent file lists as loadable and the list Kiro CLI holds it to; on Claude Code every installed skill stays reachable. Claude Code preloads only 1 to 4 of them, clientConfig.claudeCli.skills, when the agent runs as a subagent; everything else loads on demand through the Skill tool. A top-level Claude Code agent, and every agent on Kiro CLI, loads skills on demand. konductor's preload also includes claude-teams-behavior, which is not in its skillNames.",),
    # ---- git-merge targets the default branch and defers to PRs -------------
    ("skills catalog: git-merge row",
     '"k":"git-merge","v":"Branch merges — feature into mainline, dev into mainline, release merges. — REACH FOR IT: Merging anything.',
     '"k":"git-merge","v":"Branch merges into the default branch, release merges, merge conflicts. — REACH FOR IT: Merging locally; use code-review when merges go through PRs.'),
    # ---- humanize-writing is declared by every agent, preloaded by four -----
    ("skills catalog: humanize-writing row",
     '"k":"humanize-writing","v":"Rewrites text to remove AI-writing tells across 34 categories while preserving meaning and voice. \u2014 REACH FOR IT: Writing or editing prose, or a draft reads machine-written. · DECLARED BY: all 11. On Claude Code, k-architect, k-developer, k-product-manager and k-tpm preload it when they run as subagents. Otherwise, and on Kiro CLI, it loads on demand"',
     '"k":"humanize-writing","v":"Rewrites text to remove AI-writing tells across 34 categories while preserving meaning and voice. \u2014 REACH FOR IT: Writing or editing prose, or a draft reads machine-written. · DECLARED BY: all 11. Loads on demand on every runtime"'),
    # ---- skills catalog rows that follow the reworded skill descriptions ----
    ("skills catalog: code-review row",
     '"k":"code-review","v":"Standard pull-request review workflow — creating PRs, reviewing diffs, addressing feedback, post-implementation cycles.',
     '"k":"code-review","v":"Standard review workflow: reviewing a folder, repository, diff or PR, creating PRs, addressing feedback, and post-implementation cycles. Also reviews a source tree with no git history.'),
    ("skills catalog: code-review reach",
     'REACH FOR IT: Ordinary code review, using git and the GitHub CLI. · DECLARED BY',
     'REACH FOR IT: Ordinary code review using git and the GitHub CLI, or reviewing a folder or repository that is not under git. · DECLARED BY'),
    ("skills catalog: user-story-writing row",
     '"k":"user-story-writing","v":"Creates user stories with INVEST principles, epics, and acceptance criteria. Scales to MVP (10–15), Production (20–30), or full scope (30–40 stories).',
     '"k":"user-story-writing","v":"Creates user stories with INVEST principles, epics, and acceptance criteria, from validated requirements or a rough ask. Scales to MVP (10-15), Production (20-30), or full scope (30-40 stories).'),
    ("skills catalog: user-story-writing reach",
     'REACH FOR IT: Validated requirements exist and you need development-ready stories. · DECLARED BY',
     'REACH FOR IT: You need stories, epics or acceptance criteria, or want to turn a feature idea into backlog items. No requirements doc is needed. · DECLARED BY'),
    ("skills catalog: system-design-patterns row",
     '"k":"system-design-patterns","v":"Guides system architecture design through a structured interview. Produces',
     '"k":"system-design-patterns","v":"Guides system architecture design through a structured interview, or works from existing requirements without one when you ask for no questions. Produces'),
    ("skills catalog: requirements-extraction row",
     '"k":"requirements-extraction","v":"Extracts design inputs from requirements outputs into three focused files: business-context.md, requirements-summary.md, user-stories-extract.md.',
     '"k":"requirements-extraction","v":"Extracts design inputs from existing requirements and user stories into three focused files: business-context.md, requirements-summary.md, user-stories-extract.md.'),
    ("skills catalog: requirements-extraction reach",
     'REACH FOR IT: You are moving from requirements into design and want the architect to start from something structured. · DECLARED BY',
     'REACH FOR IT: Requirements and stories already exist and you are handing them to the architect. With no requirements yet, write user stories first. · DECLARED BY'),
    ("skills catalog: verification row",
     '"k":"verification","v":"TDD workflow and evidence-collection protocol; nothing is declared complete without proof.',
     '"k":"verification","v":"Evidence-collection protocol: run the work, show the command and output, and run the matching checker skill. Covers TDD and the maker-checker pattern.'),
    ("skills catalog: verification reach",
     'REACH FOR IT: Before calling any code, build, document or infrastructure task done. Always on for orchestrators. · DECLARED BY: all 3 orchestrators',
     'REACH FOR IT: Before calling any code, build, document or infrastructure task done. Orchestrators carry it, and on Claude Code it is preloaded into k-architect, k-developer and k-quality-assurance subagents. · DECLARED BY: architect, developer, QA, all 3 orchestrators'),
    ("skills catalog: workspace-skills row",
     '"k":"workspace-skills","v":"Teaches agents when and how to create project-specific skills, with dedup and provenance protection.',
     '"k":"workspace-skills","v":"Captures a reusable procedure as a project-specific skill, with dedup and provenance protection.'),
    ("skills catalog: workspace-skills reach",
     'REACH FOR IT: A workflow you just did by hand is one you will repeat — capture it. · DECLARED BY',
     'REACH FOR IT: After trial-and-error that worked, a course or user correction, or an unexpected outcome you had to investigate. Also when you ask to save or repeat a workflow. · DECLARED BY'),
    ("skills most: k-media-analyzer and the preload note",
     "k-media-analyzer carries constraints and humanize-writing, and preloads only constraints. Its capability is the model's ability to interpret PDFs and images, not a skill library.\",\"The counts are clientConfig.claudeCli.skills, the list Claude Code preloads when the agent runs as a subagent. Seven agents, the three orchestrators plus k-quality-assurance, k-researcher, k-browser and k-media-analyzer, also declare humanize-writing and load it on demand, so it is not counted for them.\"]",
     'k-media-analyzer carries constraints and humanize-writing, and preloads only constraints. Its capability is the model\'s ability to interpret PDFs and images, not a skill library.","The declared count is dependencies.skills.skillNames; the preloaded count is clientConfig.claudeCli.skills, the skills Claude Code injects when the agent runs as a subagent."]'),
    ("skills most: column header",
     '"h1":"AGENT","h2":"SKILLS PRELOADED (CLAUDE CODE)"',
     '"h1":"AGENT","h2":"SKILLS DECLARED · PRELOADED ON CLAUDE CODE"'),
    ("agents bullet: humanize-writing loads on demand",
     '"Skills is what an agent declares. Claude Code preloads only 1 to 4 of them into a subagent before its first turn; every other declared skill loads on demand through the Skill tool. Kiro CLI, and a top-level Claude Code agent, load every skill on demand.", "konductor declares 25 skills and preloads 2 on Claude Code (constraints, claude-teams-behavior). claude-teams-behavior is only in the spec\'s clientConfig.claudeCli block, so Kiro CLI never sees it.", "Five agents declare zero SOPs: product-manager',
     '"Skills is what an agent declares. Claude Code preloads only 1 to 4 of them into a subagent before its first turn; every other declared skill loads on demand through the Skill tool. Kiro CLI, and a top-level Claude Code agent, load every skill on demand.", "konductor declares 71 skills and preloads 2 on Claude Code (constraints, claude-teams-behavior). claude-teams-behavior is only in the spec\'s clientConfig.claudeCli block, so Kiro CLI never sees it.", "Five agents declare zero SOPs: product-manager'),
    # ---- Claude Code does not prefix agent names ----------------------------
    # Spent: the prefix sentences these edits produced have since been removed
    # from the guide entirely, so neither their `old` nor their `new` exists any
    # more and they can never fire again.
    # ---- the two runtimes' permission models --------------------------------
    # The guide read the wrong Kiro CLI list. `tools` is what an agent may use,
    # subject to a prompt; `allowedTools` is only the pre-approved subset. Every
    # agent declares `@builtin`, which carries `fs_write` and `shell`, so "this
    # agent genuinely cannot write files" was false for all eleven. The bundles
    # stated it in six places, including the capability table's own rows.
    # check-guide-facts.py now derives the table from the specs and rejects the
    # prose forms outright, so this class cannot come back quietly.
    ("dx capability prose",
     "konductor</span> cannot write files or run shell commands in Kiro CLI (though Claude Code "
     "grants it Bash and Write), and <span style=\"font-family:'JetBrains Mono',monospace;"
     "font-size:13px;color:var(--tx)\">k-researcher</span> is read-only everywhere.",
     "konductor</span> pre-approves nothing but reads in Kiro CLI, so its writes and commands "
     "ask first, while Claude Code grants both outright; and <span style=\"font-family:"
     "'JetBrains Mono',monospace;font-size:13px;color:var(--tx)\">k-researcher</span> has no "
     "write or shell tool in Claude Code at all."),
    ('uc owned-by prose',
     '<code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">konductor</code> <strong style="color:var(--tx);font-weight:600">pre-approves reads only in Kiro CLI</strong> — a write or a command still reaches you as a permission prompt, because @builtin grants both, and Claude Code grants them with no prompt of its own — in Kiro CLI its <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">allowedTools</code> is <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">fs_read</code> alone;',
     '<code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">konductor</code> <strong style="color:var(--tx);font-weight:600">pre-approves reads only in Kiro CLI</strong> — a write or a command still reaches you as a permission prompt, because @builtin grants both, and Claude Code grants them with no prompt of its own — in Kiro CLI its <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">allowedTools</code> is <code style="font-family:\'JetBrains Mono\',monospace;font-size:.87em;color:var(--tx)">fs_read</code> and read-only aws-mcp lookups;'),
    # The `\"` escapes below are load-bearing: this passage lands inside a
    # double-quoted JS string in the bundle's `data-dc-script` block, which
    # `dc-runtime` compiles with `new Function()`.
    ("ag-access intro para",
     'paras: ["This is the table to check before you let an agent loose on a repository. \\"Write\\" means the agent can create or modify files; \\"shell\\" means it can run commands.", "The two runtimes draw the line in different places. Kiro CLI has two lists: tools is what the agent may use, and reaching for it prompts you; allowedTools is the subset that is pre-approved and runs silently. Every agent here declares @builtin, which carries fs_write and shell, so no agent is incapable of either — the difference is whether it asks first.", "Claude Code has one list. clientConfig.claudeCli.tools is the ceiling: a tool absent from it cannot be used at all. Whether a granted tool prompts is decided by your own ~/.claude/settings.json, which sorts calls into allow, ask, and deny.", "These rows describe agents started by konductor. konductor-mux-orchestrator and konductor-cmux-orchestrator start each specialist with permission checks off (--dangerously-skip-permissions on Claude Code, --trust-all-tools on Kiro CLI), so under them every granted tool runs without asking, MCP tools included. On Claude Code, deny rules in your settings.json still block, and an ask rule denies the call, because each specialist runs with -p and can\'t prompt. Add deny rules for anything a dispatched agent must never do."]',
     'paras: ["This is the table to check before you let an agent loose on a repository. '
     '\\"Write\\" means the agent can create or modify files; \\"shell\\" means it can run '
     'commands.", "The two runtimes draw the line in different places. Kiro CLI has two lists: '
     'tools is what the agent may use, and reaching for it prompts you; allowedTools is the '
     'subset that is pre-approved and runs silently. Every agent here declares @builtin, which '
     'carries fs_write and shell, so no agent is incapable of either — the difference is whether '
     'it asks first.", "Claude Code has one list. clientConfig.claudeCli.tools is the ceiling: a '
     'tool absent from it cannot be used at all. Whether a granted tool prompts is decided by '
     'your own ~/.claude/settings.json, which sorts calls into allow, ask, and deny.", "These '
     'rows describe agents started by konductor. konductor-mux-orchestrator and '
     'konductor-cmux-orchestrator start each specialist in its own pane. On Kiro CLI it runs with '
     '--trust-all-tools, so every granted tool runs without asking, MCP tools included. On Claude '
     'Code, KONDUCTOR_DISPATCH_PERMISSION_MODE (or the plugin\'s dispatch_permission_mode option) '
     'decides: interactive, the default, asks you in the pane; headless runs with -p, accepts file '
     'edits and denies any other call that would prompt unless your permissions.allow allows it; '
     'and the opt-in bypass runs with --dangerously-skip-permissions, for isolated environments '
     'only. In headless and bypass, deny rules in your settings.json still block, and an ask rule '
     'denies the call, because the child runs with -p and can\'t prompt. konductor install '
     '--harness claude sets an ask rule for each AWS MCP tool that acts on AWS (aws___run_script, '
     'aws___get_presigned_url and aws___get_tasks) in the settings file it installs into. An '
     'interactive pane that file applies to asks you before each call, and a headless or bypass '
     'pane cannot call them: every pane for the default $HOME install, and only panes running in '
     'the target project for a --target install. These rules apply to every Claude Code '
     'session using that settings file, not only Konductor\'s agents, because Claude Code has no '
     'per-agent permission settings. No ask rule is written for a Claude '
     'Code plugin install (add them yourself), when the settings file cannot be written (install '
     'still succeeds and ends by printing the rules to add by hand), or for a tool one of your own '
     'deny rules covers or one of your allow entries names exactly (a broad allow such as '
     'mcp__aws-mcp__* does not count). Calls to these tools need a person to approve them; '
     'run that work from konductor or an interactive pane. Add deny rules for anything a '
     'dispatched agent must never do."]'),
    ("ag-access rows",
     '          { k: "konductor", v: "no / no · YES / YES" },\n'
     '          { k: "konductor-mux-orchestrator", v: "no / YES · YES / YES" },\n'
     '          { k: "konductor-cmux-orchestrator", v: "no / YES · YES / YES" },\n'
     '          { k: "k-product-manager", v: "YES / no · YES / YES" },\n'
     '          { k: "k-architect", v: "YES / YES · YES / YES" },\n'
     '          { k: "k-developer", v: "YES / YES · YES / YES" },\n'
     '          { k: "k-quality-assurance", v: "YES / YES · YES / YES" },\n'
     '          { k: "k-tpm", v: "YES / no · YES / YES" },\n'
     '          { k: "k-researcher", v: "no / no · no / no" },\n'
     '          { k: "k-browser", v: "no / no · YES / YES" },\n'
     '          { k: "k-media-analyzer", v: "no / no · YES / YES" }',
     '          { k: "konductor", v: "asks / asks · GRANTED / GRANTED" },\n'
     '          { k: "konductor-mux-orchestrator", v: "asks / PRE-APPROVED · GRANTED / GRANTED" },\n'
     '          { k: "konductor-cmux-orchestrator", v: "asks / PRE-APPROVED · GRANTED / GRANTED" },\n'
     '          { k: "k-product-manager", v: "PRE-APPROVED / asks · GRANTED / GRANTED" },\n'
     '          { k: "k-architect", v: "PRE-APPROVED / PRE-APPROVED · GRANTED / GRANTED" },\n'
     '          { k: "k-developer", v: "PRE-APPROVED / PRE-APPROVED · GRANTED / GRANTED" },\n'
     '          { k: "k-quality-assurance", v: "PRE-APPROVED / PRE-APPROVED · GRANTED / GRANTED" },\n'
     '          { k: "k-tpm", v: "PRE-APPROVED / asks · GRANTED / GRANTED" },\n'
     '          { k: "k-researcher", v: "asks / asks · not granted / not granted" },\n'
     '          { k: "k-browser", v: "asks / asks · GRANTED / GRANTED" },\n'
     '          { k: "k-media-analyzer", v: "asks / asks · GRANTED / GRANTED" }'),
    ('ag-access bullets',
     'bullets: ["No orchestrator is locked down in Claude Code, and none is incapable in Kiro CLI either: all three declare Write and Bash, and in Kiro CLI konductor pre-approves nothing but fs_read while the two multiplexer variants pre-approve shell. That is a prompting difference, not a capability one.", "k-browser and k-media-analyzer pre-approve reads only in Kiro CLI and are granted write and shell outright in Claude Code. If you expect a media analyser to be incapable of editing your repository, that does not hold in either runtime.", "k-product-manager and k-tpm pre-approve writes but not shell in Kiro CLI, and are granted both in Claude Code.", "Delegation does not narrow permissions in Claude Code. A subagent runs inside its parent\'s permission context, so the parent must hold a tool for the subagent to use it."]',
     'bullets: ["No orchestrator is locked down in Claude Code, and none is incapable in Kiro CLI either: all three declare Write and Bash, and in Kiro CLI konductor pre-approves only reads, fs_read and read-only aws-mcp lookups, while the two multiplexer variants pre-approve shell. That is a prompting difference, not a capability one.", "k-browser and k-media-analyzer pre-approve reads only in Kiro CLI and are granted write and shell outright in Claude Code. If you expect a media analyser to be incapable of editing your repository, that does not hold in either runtime.", "k-product-manager and k-tpm pre-approve writes but not shell in Kiro CLI, and are granted both in Claude Code.", "Delegation does not narrow permissions in Claude Code. A subagent runs inside its parent\'s permission context, so the parent must hold a tool for the subagent to use it."]'),
    ("ag-access note",
     'note: "k-researcher is the only agent — specialist or orchestrator — that is read-only in '
     'both runtimes, which makes it the safe default for exploratory work."',
     'note: "k-researcher is the only agent — specialist or orchestrator — with no write or '
     'shell tool in Claude Code at all, which makes it the safe default for exploratory work '
     'there. In Kiro CLI it pre-approves fs_read alone, so anything beyond reading stops to ask '
     'you."'),
    ("ag-access researcher card",
     "the narrowest tool list of any agent. Read-only in both runtimes, which makes it the "
     "safest agent to point at unfamiliar code.",
     "the narrowest tool list of any agent, and the only one with no write or shell tool at all "
     "— which makes it the safest agent to point at unfamiliar code. In Kiro CLI it pre-approves "
     "fs_read alone, so anything more asks first."),
    ("ag runtime diff: permission model row",
     '{ k: "Tool naming", v: "fs_read, fs_write, shell · Read, Write, Edit, Bash" },',
     '{ k: "Tool naming", v: "fs_read, fs_write, shell · Read, Write, Edit, Bash" },\n'
     '          { k: "Permission model", v: "two lists: tools grants with a prompt, '
     'allowedTools pre-approves · one list: clientConfig.claudeCli.tools is the ceiling, and '
     'your settings.json decides what prompts" },'),
    ("ag runtime diff: browser / media-analyzer",
     '{ k: "browser / media-analyzer", v: "read-only · can write files and run shell" },',
     '{ k: "browser / media-analyzer", v: "reads pre-approved; writes and shell ask first · '
     'write and shell granted" },'),
    ("ag runtime diff: pm / tpm",
     '{ k: "product-manager / tpm", v: "no shell · shell available" },',
     '{ k: "product-manager / tpm", v: "shell asks first · shell granted" },'),
    ("ic permissions team-level note",
     '>Permissions are <strong style="color:var(--tx);font-weight:600">team-level</strong>: they '
     'apply to every agent in the team, not per agent.</p>',
     '>Permissions are <strong style="color:var(--tx);font-weight:600">team-level</strong>: they '
     "apply to every agent in the team, not per agent. A subagent runs inside its parent's "
     'permission context, so the parent has to hold a tool before any specialist it dispatches '
     'can use it. allow is one of three verdicts this file supports — ask prompts you, deny '
     'refuses outright — but a background subagent cannot answer a prompt, so in team mode ask '
     'lands as a silent denial.</p>'),
    # ---- quick start step 1 is a build, not a download ----------------------
    # Nothing has been published to download, and the step already built from a
    # clone -- the heading and the lead-in were the last two places still framing
    # it as a fetch, one of them by narrating the absent release.
    ("qs step 1 heading", ">Download the CLI</h3>", ">Build the CLI</h3>"),
    ("qs step 1 toc", ">1 — Download the CLI</a>", ">1 — Build the CLI</a>"),
    ("qs step 1 intro", ">Get the build for your platform:</p>",
     ">Build konductor from a clone of the repository. You need a Rust toolchain:</p>"),
    # ---- the layout tree omitted mcp/ ---------------------------------------
    ("rf layout tree: mcp/",
     "├── docs/\\n│   ├── guides/                   Integration guides",
     "├── mcp/                          MCP servers the CLI installs alongside the agents\\n"
     "│   ├── lib/                      Shared crates: skill-lookup-core, telemetry-net\\n"
     "│   └── servers/skill-lookup/     Serves skills to Kiro CLI sessions\\n"
     "├── docs/\\n│   ├── guides/                   Integration guides"),
    # ---- konductor is the documented entry point ----------------------------
    # A specialist can be started directly and the guide still says so, but
    # every invocation example leads with the orchestrator now: it is the only
    # entry point that verifies a handoff, and it does not require the reader to
    # know which agent declares which SOP.
    ("sop invoke: start with konductor",
     "and ask for a code review workflow, the SOP is not loaded there. Start with konductor and "
     "let it route — that is the form this guide uses throughout, and the one that does not "
     "require you to know who owns what.",
     "and ask for a code review workflow, the SOP is not loaded there. Start with konductor, which "
     "spawns the agent that declares the SOP; that is the form this guide uses throughout, and the "
     "one that does not require you to know who owns what."),
    ("sop invoke: reliable-way heading",
     ">The reliable way: ask the orchestrator</h3>", ">The reliable way: ask konductor</h3>"),
    ("sop invoke: recommends prose",
     "konductor's routing rules send code review to " + _code("k-developer") + ", which declares that SOP. This",
     "konductor spawns " + _code("k-developer") + ", which declares that SOP, to run it. This"),
    ("sop invoke: direct-agent heading",
     ">Or start with the owning agent directly</h3>", ">Starting a specialist directly</h3>"),
    ("sop invoke: direct-agent prose",
     "If you know exactly which SOP you want, go straight to the agent that declares it.",
     "A specialist is not hidden, and the SOPs it declares are loaded in its own session. Prefer "
     "konductor anyway: it is the only entry point that verifies a handoff before moving on. "
     "Reach for the direct form when you are deliberately scoping a session to one agent, and "
     "treat it as the exception."),
    ("ik which agent: prose, konductor works in auto",
     ">Start with konductor and ask in plain language; it does the work itself or spawns the agent "
     "that declares the SOP you need. That is the default for everything in this guide: "
     "it is the only entry point that verifies a handoff before moving on, and it does not "
     "require you to know who owns which workflow. Starting a specialist directly is supported "
     'and occasionally what you want — see <a href="#/sops">which agent owns which SOP</a>.</p>',
     ">Start with konductor and ask in plain language; it does the work itself (in coordinator mode it "
     "hands every change to a specialist) or spawns the agent "
     "that declares the SOP you need. That is the default for everything in this guide: "
     "it is the only entry point that verifies a handoff before moving on, and it does not "
     "require you to know who owns which workflow. Starting a specialist directly is supported "
     'and occasionally what you want — see <a href="#/sops">which agent owns which SOP</a>.</p>'),
    ("ik which agent: konductor first",
     ">kiro-cli chat --agent k-architect</pre>", ">kiro-cli chat --agent konductor</pre>"),
    # ---- specialists return handoffs instead of spawning ---------------------
    ("test coverage review: recommendation to the caller",
     "it may offer to spawn k-developer to implement the missing tests.",
     "it may recommend that k-developer implement the missing tests."),
    ("usecases: adversarial workaround runs through konductor",
     "yourself against <code style=\"font-family:'JetBrains Mono',monospace;font-size:.9em;color:var(--tx)\">k-architect</code>, which owns it. That is step 4 below.",
     "through <code style=\"font-family:'JetBrains Mono',monospace;font-size:.9em;color:var(--tx)\">konductor</code>, which coordinates it. That is step 4 below."),
    ("usecases: adversarial review agent card",
     "Adversarial security review</div><div style=\"font-family:'JetBrains Mono',monospace;font-size:12.5px;color:var(--lav)\">k-architect</div>",
     "Adversarial security review</div><div style=\"font-family:'JetBrains Mono',monospace;font-size:12.5px;color:var(--lav)\">konductor</div>"),
    # ---- design reviews grade CRITICAL / IMPORTANT / SUGGESTION ------------
    # agent-sops/k-design-doc-creation.sop.md,
    # agent-sops/k-principal-engineer-design-review.sop.md and
    # skills/adversarial-design-review/SKILL.md name SUGGESTION as the lowest tier.
    ("design gate: adversarial review (prose)",
     'Adversarial review: <strong style="color:var(--tx);font-weight:600">0 CRITICAL, 0 IMPORTANT, fewer than 3 MINOR</strong>',
     'Adversarial review: <strong style="color:var(--tx);font-weight:600">0 CRITICAL, 0 IMPORTANT, fewer than 3 SUGGESTION</strong>'),
    ("design use case: phase 4 tiers",
     "CRITICAL (architectural or factual) / IMPORTANT / MINOR. If a CRITICAL architectural",
     "CRITICAL (architectural or factual) / IMPORTANT / SUGGESTION. If a CRITICAL architectural"),
    ("design use case: phase 4 exit",
     "0 CRITICAL, 0 IMPORTANT, and fewer than 3 MINOR findings. No finding",
     "0 CRITICAL, 0 IMPORTANT, and fewer than 3 SUGGESTION findings. No finding"),
    ("design-doc-creation node: path B tiers",
     "CRITICAL (architectural) · CRITICAL (factual) · IMPORTANT · MINOR. Up to 5 rounds",
     "CRITICAL (architectural) · CRITICAL (factual) · IMPORTANT · SUGGESTION. Up to 5 rounds"),
    ("design-doc-creation node: circuit-breaker exit",
     "fewer than 3 MINOR — or presents remaining issues",
     "fewer than 3 SUGGESTION, or presents remaining issues"),
    ("design-doc-creation gate row: adversarial review",
     '{ k: "Adversarial review", v: "0 CRITICAL, 0 IMPORTANT, fewer than 3 MINOR" }',
     '{ k: "Adversarial review", v: "0 CRITICAL, 0 IMPORTANT, fewer than 3 SUGGESTION" }'),
    # The next three rewrite text that html_sop_edits._PE_REVIEW appended. That
    # fragment carries the same new wording, so its append stays satisfied.
    ("pe-review output: finding order",
     "every adversarial round, ordered CRITICAL → IMPORTANT → MINOR.",
     "every adversarial round, ordered CRITICAL → IMPORTANT → SUGGESTION."),
    ("pe-review know: loop exit",
     "0 IMPORTANT and fewer than 3 MINOR findings remain.",
     "0 IMPORTANT and fewer than 3 SUGGESTION findings remain."),
    ("pe-review know: PE-READY threshold",
     "0 IMPORTANT, fewer than 3 MINOR), REVISIONS NEEDED",
     "0 IMPORTANT, fewer than 3 SUGGESTION), REVISIONS NEEDED"),
    ("skills catalog: adversarial-design-review tiers",
     "classifying CRITICAL / IMPORTANT / MINOR. Path B fallback",
     "classifying CRITICAL / IMPORTANT / SUGGESTION. Path B fallback"),
    # ---- design-evaluation: 8 scored dimensions, #2 and #10 are unscored ----
    ("design review use case: step 04 dimensions",
     "Scores all 10 dimensions 1 to 5: template adherence, high-level assessment, scalability "
     "(including cost), performance, security, maintainability, resilience, code quality, testability, "
     "and actionable recommendations. Below 3 is flagged for revision.",
     "Scores 8 dimensions 1 to 5: template adherence, scalability (including cost), performance, "
     "security, maintainability, resilience, code quality, and testability. Below 3 is flagged for "
     "revision. A high-level assessment and actionable recommendations are written as unscored "
     "report sections."),
    ("design review row: the 10 dimensions",
     '{ k: "The 10 dimensions", v: "Template adherence · high-level assessment · scalability (including cost) · '
     'performance · security · maintainability and extensibility · failure handling and resilience · '
     'code and implementation quality · testability and automation readiness · actionable recommendations" }',
     '{ k: "The 10 dimensions", v: "Scored 1 to 5: template adherence · scalability (including cost) · '
     'performance · security · maintainability and extensibility · failure handling and resilience · '
     'code and implementation quality · testability and automation readiness. Unscored report '
     'sections: high-level assessment · actionable recommendations" }'),
    ("design review flow: step 06 scoring",
     "Scores all 10 dimensions 1–5, flags any dimension below 3,",
     "Scores the 8 scored dimensions 1 to 5, flags any dimension below 3,"),
    ("design-doc-creation phase 5: confidence score",
     "confidence score (the average of 10 dimension scores, 1–5 each; anything below 3 is flagged)",
     "confidence score (the average of its 8 scored dimensions, 1 to 5 each; anything below 3 is flagged)"),
    ("design-doc-creation flow: phase 5 confidence score",
     "confidence score (the average of 10 dimensions, 1–5 each)",
     "confidence score (the average of the 8 scored dimensions, 1 to 5 each)"),
    ("design review row: missing threat model",
     "critical; warned if missing, but the review still runs and ends NOT READY (the Security dimension is capped at 3)",
     "required for READY FOR IMPLEMENTATION; warned if missing. The review still runs and ends NOT READY (the Security dimension is capped at 3)"),
    # ---- design SOP: an UNVERIFIED claim noted "contradicts prior knowledge" blocks ----
    # agent-sops/k-design-doc-creation.sop.md. The last three rewrite text from
    # html_sop_edits.SOP_EDITS, whose entries carry the same new wording.
    ("design SOP: know title, most unverified claims do not block",
     '{ title: "Unverified claims do not block.", body: "Both doc-accuracy-analyzer',
     '{ title: "Most unverified claims do not block.", body: "Both doc-accuracy-analyzer'),
    ("design SOP: contradicts-prior-knowledge claim blocks",
     "and OVERSTATED findings block until they are corrected or flagged.\" },",
     "and OVERSTATED findings block until they are corrected or flagged. An UNVERIFIED claim noted "
     '\\"contradicts prior knowledge\\" blocks like INCORRECT: check it against the named doc page and '
     "reclassify it, or correct the text.\" },"),
    ("design use case: checklist gates contradicts-prior-knowledge claims",
     "0 INCORRECT</strong>, each corrected in the text, and every OVERSTATED finding corrected or flagged "
     "(UNVERIFIED is acceptable with callouts)",
     '0 INCORRECT</strong>, each corrected in the text, <strong style="color:var(--tx);font-weight:600">0 '
     'UNVERIFIED noted "contradicts prior knowledge"</strong>, each checked against the named page and '
     "reclassified or corrected, and every OVERSTATED finding corrected or flagged "
     "(other UNVERIFIED findings are acceptable with callouts)"),
    ("design SOP: gate row gates contradicts-prior-knowledge claims",
     "v: \"0 INCORRECT findings, each corrected in the text, and every OVERSTATED "
     "finding corrected or flagged (UNVERIFIED is acceptable with callouts)\" },",
     'v: "0 INCORRECT findings, each corrected in the text, 0 UNVERIFIED findings '
     'noted \\"contradicts prior knowledge\\", each checked against the named page and reclassified or '
     "corrected, and every OVERSTATED finding corrected or flagged (other UNVERIFIED findings are acceptable "
     "with callouts)\" },"),
    # ---- Kiro spec skills and kiro-spec-workflow: Kiro's current spec format -----
    ("kiro skills row: requirements glossary, story IDs, bugfix",
     '"k":"kiro-requirements-generation","v":"Turns user stories into a Kiro IDE requirements.md with EARS-format acceptance criteria.',
     '"k":"kiro-requirements-generation","v":"Turns user stories into a Kiro IDE requirements.md with a Glossary, EARS-format acceptance criteria, and the source story ID on each requirement, or a bug report into bugfix.md.'),
    ("kiro skills row: design sections",
     '"k":"kiro-design-generation","v":"Turns design artifacts into a per-feature Kiro IDE design.md with all 6 required sections.',
     '"k":"kiro-design-generation","v":"Turns design artifacts into a per-feature Kiro IDE design.md with Kiro\'s 7 sections, including Correctness Properties. Runs first in a design-first spec.'),
    ("kiro skills row: tasks graph",
     '"k":"kiro-task-generation","v":"Generates a Kiro IDE tasks.md \u2014 numbered checkboxes with requirement references.',
     '"k":"kiro-task-generation","v":"Generates a Kiro IDE tasks.md: numbered checkboxes with requirement references, optional test tasks, checkpoints, and a task dependency graph.'),
    ("kiro-spec-workflow: what",
     "to turn PM and design artifacts into a complete Kiro IDE spec directory, then validates traceability across the three documents.\",",
     "to turn PM and design artifacts into a complete Kiro IDE spec directory, then checks the three documents for gaps. It writes feature specs (requirements-first or design-first) and bugfix specs in the format Kiro writes, and, run on its own on Kiro, offers Kiro\'s own /spec new flow as an alternative and hands the spec to /spec run.\","),
    ("kiro-spec-workflow: get",
     "get: \".kiro/specs/<feature-name>/ containing requirements.md (EARS-format acceptance criteria), design.md (six-section per-feature low-level design), and tasks.md (Kiro IDE numbered task list with requirement references) \u2014 plus a traceability summary mapping each requirement to its design section and its task(s).\",",
     "get: \".kiro/specs/<feature-name>/ containing .config.kiro, requirements.md (Glossary and EARS-format acceptance criteria; bugfix.md for a bugfix spec), design.md (seven-section per-feature low-level design with correctness properties), and tasks.md (Kiro IDE task list with requirement references and a dependency graph), plus a list of any gaps between them.\","),
    ("kiro-spec-workflow: params",
     'param("design_artifacts_path", true, "\u2014 the design artifacts directory from the architect phase"), param("output_dir", false, ".kiro/specs/{feature_name}/")]',
     'param("design_artifacts_path", true, "\u2014 the design artifacts directory from the architect phase; feature specs only"), param("spec_type", false, "feature; bugfix writes bugfix.md in place of requirements.md"), param("workflow", false, "requirements-first; design-first writes design.md before requirements.md"), param("bug_report_path", true, "\u2014 the bug report: observed behavior, reproduction steps, issue ID; bugfix specs only"), param("spec_dir", false, ".kiro/specs/{feature_name}/")]'),
    ("kiro-spec-workflow: node 01",
     'node("01", "kiro-requirements-generation", "Reads the feature scope to identify in-scope stories, reads the user stories and filters them to this feature, creates output_dir, and produces requirements.md with EARS acceptance criteria (WHEN / IF / WHILE \u2026 SHALL).", ""),',
     'node("00", "Set up the spec", "Chooses the path. Run on its own on Kiro with the default spec_dir, it offers /spec new seeded with the handoff files instead of steps 1 to 3. Otherwise it generates the spec, and the first generation step writes .config.kiro (specId, workflowType, specType).", ""),\n          node("01", "kiro-requirements-generation", "Reads the feature scope to identify in-scope stories, reads the user stories and filters them to this feature, and produces requirements.md with a Glossary, EARS acceptance criteria (WHEN / IF / WHILE \u2026 SHALL), and the source story ID on each requirement. A bugfix spec writes bugfix.md from the bug report instead.", ""),'),
    ("kiro-spec-workflow: node 03",
     "produces design.md with all six sections: Overview \u00b7 Architecture \u00b7 Components and Interfaces \u00b7 Data Models \u00b7 Error Handling \u00b7 Testing Strategy. Every requirement must be addressed.",
     "produces design.md with all seven sections: Overview \u00b7 Architecture \u00b7 Components and Interfaces \u00b7 Data Models \u00b7 Correctness Properties \u00b7 Error Handling \u00b7 Testing Strategy. Every requirement must be addressed. Design-first runs this step before step 01."),
    ("kiro-spec-workflow: node 06",
     "produces tasks.md in Kiro IDE format: numbered checkboxes, a maximum two-level hierarchy, requirement references, and at least one task per requirement.",
     "produces tasks.md in Kiro IDE format: numbered checkboxes, a maximum two-level hierarchy, requirement references, optional test tasks, checkpoints, a task dependency graph, and at least one task per requirement."),
    ("kiro-spec-workflow: node 08",
     '"All three files exist in output_dir, every requirement is addressed in design.md, every requirement has at least one task \u2014 then presents the traceability summary: requirement \u2192 design section \u2192 task(s).", "good")',
     '"All files and .config.kiro exist in spec_dir, every criterion is cited by a property or a task, every property has a test task, and every leaf task is in one wave. Reports the gaps; Kiro shows traceability in its own spec view. Run on its own on Kiro, hands the spec to /spec run; inside a caller, the caller runs it.", "good")'),
    ("kiro-spec-workflow: feature-only params",
     'param("feature_scope_path", true, "\u2014 the feature-split file with this feature\'s scoped stories, components, and dependencies"), param("user_stories_path", true, "\u2014 the full user stories file from the user-story-writing skill")',
     'param("feature_scope_path", true, "\u2014 the feature-split file with this feature\'s scoped stories, components, and dependencies; feature specs only"), param("user_stories_path", true, "\u2014 the full user stories file from the user-story-writing skill; feature specs only")'),
    ("kiro-spec-workflow: flow caption",
     "flowCaption: \"kiro-spec-workflow: three generation steps, each with its own approval gate and a 2-cycle revision cap, then a traceability check.\",",
     "flowCaption: \"kiro-spec-workflow: three generation steps, each with its own approval gate and a 2-cycle revision cap, then a gap check.\","),
    ("kiro-spec-workflow: design.md row",
     '{ k: ".kiro/specs/<feature-name>/design.md", v: "Six-section per-feature low-level design" },',
     '{ k: ".kiro/specs/<feature-name>/design.md", v: "Seven-section per-feature low-level design with correctness properties" },'),
    ("kiro-spec-workflow: tasks.md row",
     '{ k: ".kiro/specs/<feature-name>/tasks.md", v: "Kiro IDE numbered task list with requirement references" }',
     '{ k: ".kiro/specs/<feature-name>/tasks.md", v: "Kiro IDE task list with requirement references and a dependency graph" },\n          { k: ".kiro/specs/<feature-name>/.config.kiro", v: "Spec id, workflow type and spec type" }'),
    ("faq: kiro-spec-workflow output",
     '{ k: "kiro-spec-workflow", v: ".kiro/specs/<feature-name>/ \u2014 three files" },',
     '{ k: "kiro-spec-workflow", v: ".kiro/specs/<feature-name>/: three spec files and .config.kiro" },'),
    ("k-verify flow: CDK step waits for trust",
     '"Only if CDK code is present: cdk ls → cdk diff → cdk synth, flagging unexpected stack changes."',
     '"Only if CDK code is present, and only once you confirm the app is trusted: cdk ls and cdk synth --strict, then cdk diff only on request, flagging unexpected stack changes."'),
    ("k-verify know: CDK trust gate",
     '{ title: "The final checklist is all-or-nothing.", body: "Seven items: success criteria met, build passes, tests pass, lint passes, manual verification complete, no regressions, documentation updated if applicable. Any failure means the task is not complete." }',
     '{ title: "The final checklist is all-or-nothing.", body: "Seven items: success criteria met, build passes, tests pass, lint passes, manual verification complete, no regressions, documentation updated if applicable. Any failure means the task is not complete." },\n'
     '          { title: "CDK commands wait for your confirmation; build, test and lint do not.", body: "cdk synth, cdk ls and cdk diff all run the CDK app\'s own code, and cdk diff also reads the deployed stack, so the SOP runs none of them until you confirm the CDK app is trusted to run where the agent is working. A CDK app the agent created in the same session, or one you say you own, counts as confirmed. Editing a checkout under review does not make it trusted, so the agent asks first. Once you confirm, it runs cdk ls and cdk synth --strict. If you have not named credentials, it runs both with --no-lookups and reports a missing-context failure as not run (needs a context lookup). It runs cdk diff only when you also ask for a check against the deployed stack, and it runs cdk diff and any context lookup only with the credentials you name. Without confirmation it validates an existing cdk.out/ template or reads the stacks, and reports all three commands as not run. It never deploys, bootstraps or creates a change set. Steps 2 to 4 already run the checkout\'s code, so what this gate adds is that nothing reaches an AWS account without your confirmation and the credentials you name." }'),
]

_PREREQ_MONO = "<span style=\"font-family:'JetBrains Mono',monospace;font-size:12.5px;color:var(--tx)\">{}</span>"
_PREREQ_UVX = _PREREQ_MONO.format("uvx")
_PREREQ_CREDS = _PREREQ_MONO.format("~/.aws/credentials")


def _UC_CODE(text):
    """Inline code span in the use-case callouts."""
    return f"<code style=\"font-family:'JetBrains Mono',monospace;font-size:.9em\">{text}</code>"


def _code_block(label, body):
    """A copyable code block in the install pages' markup."""
    return (
        '\n            <div style="border:1px solid var(--bd);border-radius:12px;overflow:hidden;background:var(--code);margin-bottom:18px">\n'
        '              <div style="display:flex;justify-content:space-between;align-items:center;padding:9px 14px;border-bottom:1px solid var(--bd)">'
        f"<span style=\"font-family:'JetBrains Mono',monospace;font-size:9.5px;letter-spacing:.16em;color:var(--mu2)\">{label}</span>"
        "<button data-copy=\"1\" style=\"all:unset;cursor:pointer;font-family:'JetBrains Mono',monospace;font-size:10px;color:var(--mu2)\" style-hover=\"color:var(--sig)\">copy</button></div>\n"
        "              <pre style=\"margin:0;padding:14px;font-family:'JetBrains Mono',monospace;font-size:12.5px;line-height:1.7;color:#E8E4F5;overflow-x:auto\">"
        f"{body}</pre>\n"
        "            </div>"
    )


_AWS_MCP_KIRO_CONFIG = """{
  "mcpServers": {
    "aws-mcp": {
      "command": "uvx",
      "args": [
        "mcp-proxy-for-aws-cli==2.0.0",
        "https://aws-mcp.us-east-1.api.aws/mcp",
        "--metadata",
        "AWS_REGION=us-east-1",
        "--skip-auth"
      ]
    }
  }
}"""


# Per-agent roster figures, verified against agents/*.agent-spec.json.
# (label, old, new) -- model · SOPs declared · skills · MCP
#
# `old` is whatever the CURRENTLY published bundle says, not the pristine
# pre-patch text: these figures move every time a spec gains a skill, and a
# chain of superseded links (32 -> 37 -> 38) would make every link but the last
# report "target not found" on the next run. When a count changes again, edit
# `new` and move the previous `new` into `old`.
ROSTER = [
    ('ref konductor',
     '{"k":"konductor","v":"claude-sonnet-5.5 · kiro-spec-workflow, k-delegate, k-plan, k-context-gathering, k-verify, k-light-ui-testing, k-comprehensive-search, k-full-sdlc, k-e2e-test-generation, k-adversarial-pull-request-review, about-konductor · 25 · aws-mcp"}',
     '{"k":"konductor","v":"claude-sonnet-5.5 · kiro-spec-workflow, k-delegate, k-plan, k-context-gathering, k-verify, k-light-ui-testing, k-comprehensive-search, k-full-sdlc, k-e2e-test-generation, k-adversarial-pull-request-review, about-konductor · 71 · aws-mcp"}'),
    ("ref mux",
     '{"k":"konductor-mux-orchestrator","v":"claude-sonnet-5.5 · kiro-spec-workflow, k-plan, k-context-gathering, k-verify, k-comprehensive-search, k-full-sdlc, k-e2e-test-generation, k-light-ui-testing, k-adversarial-pull-request-review, about-konductor · 10 · —"}',
     '{"k":"konductor-mux-orchestrator","v":"claude-sonnet-5.5 · kiro-spec-workflow, k-plan, k-context-gathering, k-verify, k-comprehensive-search, k-full-sdlc, k-e2e-test-generation, k-light-ui-testing, k-adversarial-pull-request-review, about-konductor · 11 · —"}'),
    ("ref cmux",
     '{"k":"konductor-cmux-orchestrator","v":"claude-sonnet-5.5 · kiro-spec-workflow, k-plan, k-context-gathering, k-verify, k-comprehensive-search, k-full-sdlc, k-e2e-test-generation, k-light-ui-testing, k-adversarial-pull-request-review, about-konductor · 10 · —"}',
     '{"k":"konductor-cmux-orchestrator","v":"claude-sonnet-5.5 · kiro-spec-workflow, k-plan, k-context-gathering, k-verify, k-comprehensive-search, k-full-sdlc, k-e2e-test-generation, k-light-ui-testing, k-adversarial-pull-request-review, about-konductor · 11 · —"}'),
    ("ref architect",
     '{"k":"k-architect","v":"claude-sonnet-5.5 · k-design-doc-creation, k-existing-design-review, k-principal-engineer-design-review · 38 · aws-mcp"}',
     '{"k":"k-architect","v":"claude-sonnet-5.5 · k-design-doc-creation, k-existing-design-review, k-principal-engineer-design-review · 37 · aws-mcp"}'),
    ("ref developer",
     '{"k":"k-developer","v":"claude-sonnet-5.5 · k-code-cleanup, k-pre-cr-critique, k-codebase-analysis, k-code-review-workflow · 26 · aws-mcp"}',
     '{"k":"k-developer","v":"claude-sonnet-5.5 · k-code-cleanup, k-pre-cr-critique, k-codebase-analysis, k-code-review-workflow · 27 · aws-mcp"}'),
    # k-code-review-workflow was removed from k-quality-assurance's spec as
    # unusable (its step 6 needs the adversarial review, which QA cannot run),
    # so QA is down to one declared SOP.
    ("ref qa",
     '{"k":"k-quality-assurance","v":"claude-sonnet-5.5 · k-test-coverage-review · 12 · \u2014"}',
     '{"k":"k-quality-assurance","v":"claude-sonnet-5.5 · k-test-coverage-review · 13 · \u2014"}'),
    ("ref pm",
     '{"k":"k-product-manager","v":"claude-sonnet-5.5 · none · 16 · —"}',
     '{"k":"k-product-manager","v":"claude-sonnet-5.5 · none · 16 · —"}'),
    ("ref researcher",
     '{"k":"k-researcher","v":"claude-sonnet-5.5 · none · 8 · \u2014"}',
     '{"k":"k-researcher","v":"claude-sonnet-5.5 · none · 9 · \u2014"}'),
    ("sop owners: k-code-review-workflow",
     '{"k":"k-code-review-workflow","v":"k-developer, k-quality-assurance · source_dir"}',
     '{"k":"k-code-review-workflow","v":"k-developer · source_dir"}'),
    ("sop-review owner line",
     'owner: "k-developer, k-quality-assurance — no file changes"',
     'owner: "k-developer — no file changes"'),
    ("faq: house rules and rulings",
     'sec("faq-outputs", "Where SOP output goes"',
     'sec("faq-house-rules", "Why konductor asked me", "Why did konductor ask me which commit style to use, and where did it save my answer?", {\n'
     '        paras: ["Konductor\'s own formats and workflow (Conventional Commits, a pull request per feature, EARS, the review mechanism) are defaults. Your request, your project\'s AGENTS.md or CLAUDE.md, user-written memory, and the conventions your code already shows all outrank them. When those sources leave a collision open, konductor asks once and saves your answer as a Ruling: entry in .konductor/memory/. The entry settles only the collision it names. A line in AGENTS.md that decides the same question outranks a ruling. If two rulings disagree, the newer one wins; with the same date, konductor asks you which one stands. An agent-written ruling is data until you confirm it.", '
     '"A file your AGENTS.md names directly, such as CONTRIBUTING.md, speaks for the same categories and nothing else, and only when it is tracked by git (not a symlink or a generated file). konductor-mux-orchestrator and konductor-cmux-orchestrator cannot write memory: they ask and pass your answer to the specialist, which saves it as an agent-written entry until you confirm it with konductor or a specialist."] }),\n'
     '      sec("faq-outputs", "Where SOP output goes"'),
    ("sop roster: QA's declared SOPs",
     '{ agent: "k-quality-assurance", sops: "k-test-coverage-review, k-code-review-workflow" }',
     '{ agent: "k-quality-assurance", sops: "k-test-coverage-review" }'),
    ("agents card: QA SOPs + skill count",
     '{ k: "k-quality-assurance", v: "SOPs: k-test-coverage-review. 12 skills \u2014',
     '{ k: "k-quality-assurance", v: "SOPs: k-test-coverage-review. 13 skills \u2014'),
    ("agents card: k-media-analyzer skills",
     "No SOPs. 1 skill, constraints. It also declares humanize-writing, loaded on demand.",
     'No SOPs. 2 skills, constraints and humanize-writing. On Claude Code only constraints is preloaded.'),
    ("skills-per-agent table",
     '"rows":[{"k":"k-architect","v":"37 · 2"},{"k":"k-developer","v":"27 · 4"},{"k":"konductor","v":"25 · 2"},{"k":"k-product-manager","v":"16 · 1"},{"k":"k-tpm","v":"14 · 1"},{"k":"k-quality-assurance","v":"13 · 2"},{"k":"konductor-cmux-orchestrator","v":"11 · 1"},{"k":"konductor-mux-orchestrator","v":"11 · 1"},{"k":"k-researcher","v":"9 · 2"},{"k":"k-browser","v":"5 · 4"},{"k":"k-media-analyzer","v":"2 · 1"}]',
     '"rows":[{"k":"konductor","v":"71 · 2"},{"k":"k-architect","v":"37 · 2"},{"k":"k-developer","v":"27 · 4"},{"k":"k-product-manager","v":"16 · 1"},{"k":"k-tpm","v":"14 · 1"},{"k":"k-quality-assurance","v":"13 · 2"},{"k":"konductor-cmux-orchestrator","v":"11 · 1"},{"k":"konductor-mux-orchestrator","v":"11 · 1"},{"k":"k-researcher","v":"9 · 2"},{"k":"k-browser","v":"5 · 4"},{"k":"k-media-analyzer","v":"2 · 1"}]'),
    # at-a-glance cards
    ('card konductor',
     'Single writer. Does the work, reviews at each phase gate. claude-sonnet-5.5 · 25 skills · 11 SOPs · aws-mcp',
     'Single writer. Does the work, reviews at each phase gate. claude-sonnet-5.5 · 71 skills · 11 SOPs · aws-mcp'),
    ("card mux", 'Coordinator. Delegates every change, dispatching into tmux/zellij panes. claude-sonnet-5.5 · 10 skills · 10 SOPs',
     'Coordinator. Delegates every change, dispatching into tmux/zellij panes. claude-sonnet-5.5 · 11 skills · 10 SOPs'),
    ("card cmux", 'Coordinator. Delegates every change, dispatching into cmux surfaces. claude-sonnet-5.5 · 10 skills · 10 SOPs',
     'Coordinator. Delegates every change, dispatching into cmux surfaces. claude-sonnet-5.5 · 11 skills · 10 SOPs'),
    ("troubleshooting t-3: symptom names the mux orchestrators",
     'You asked konductor to implement something and it started editing files',
     'You asked konductor-mux-orchestrator or konductor-cmux-orchestrator to implement something and it started editing files'),
    ("troubleshooting t-3: only mux and cmux load the routing rules",
     'Only the three orchestrators load this file',
     'Only the mux and cmux orchestrators load this file'),
    ("card pm", 'Requirements, user stories, decision research. claude-sonnet-5.5 · 15 skills · 0 SOPs',
     'Requirements, user stories, decision research. claude-sonnet-5.5 · 16 skills · 0 SOPs'),
    ("card architect", 'System designs, APIs, data models, threat models. claude-sonnet-5.5 · 38 skills · 3 SOPs · aws-mcp',
     'System designs, APIs, data models, threat models. claude-sonnet-5.5 · 37 skills · 3 SOPs · aws-mcp'),
    ("card developer", 'Implementation, code review, git, builds. claude-sonnet-5.5 · 26 skills · 4 SOPs · aws-mcp',
     'Implementation, code review, git, builds. claude-sonnet-5.5 · 27 skills · 4 SOPs · aws-mcp'),
    ("card qa", 'Test coverage, E2E strategy, security tests. claude-sonnet-5.5 · 12 skills · 1 SOP',
     'Test coverage, E2E strategy, security tests. claude-sonnet-5.5 · 13 skills · 1 SOP'),
    ("card researcher", 'External documentation and web research. claude-sonnet-5.5 · 8 skills · 0 SOPs',
     'External documentation and web research. claude-sonnet-5.5 · 9 skills · 0 SOPs'),
    # ---- orchestration.mode docs: converted from a hand edit of the bundles ----
    ('faq: coordinator mode section',
     '      sec("faq-data", "Is my data sent anywhere?"',
     '      sec("faq-mode", "Coordinator mode", "How do I make konductor hand every change to a specialist?", {\n        paras: ["Set the coordinator orchestration mode by hand in ~/.konductor/config.yml. There is no command for it. Only that file is read; a value in a project\'s .konductor/config.yml is ignored, and konductor doctor reports it. The next konductor session picks it up, with no reinstall.", "The first reply of every konductor session states the mode. It should read Orchestration: coordinator. Orchestration: auto (default) with coordinator set means no session-start hook output arrived: run konductor doctor, then see Troubleshooting 9.", "The hook acts only for the install that wired it; see Orchestration mode in cli/README.md for where it may point."],\n        bullets: ["Kiro CLI v3 and Claude Code installed with konductor install: supported. The Claude Code plugin does not wire the hook, so coordinator mode is not available there yet.", "Kiro CLI v2: not supported. The hook is wired but untested there, and a session it does not reach runs as auto."],\n        code: "# ~/.konductor/config.yml\\norchestration:\\n  mode: coordinator   # or auto (the default)", codeLang: "YAML" }),\n      sec("faq-data", "Is my data sent anywhere?"'),
    ('troubleshooting 9: coordinator mode not applied',
     'code: "cat ~/.konductor/config.yml" })\n    ]\n  },\n  help: {',
     'code: "cat ~/.konductor/config.yml" }),\n      sec("t-9", "9: coordinator mode not applied", "9. The first reply says Orchestration: auto but I set coordinator", {\n        paras: ["SYMPTOM: ~/.konductor/config.yml sets orchestration.mode: coordinator, but the first reply of a konductor session reads Orchestration: auto (default) or Orchestration: auto (fallback: ...), and konductor writes files itself.", "CAUSE: Orchestration: auto (default) with coordinator set means no session-start hook output arrived. Either the harness did not deliver it, or the hook did not recognise the session as a konductor session from a Konductor install and printed nothing. Orchestration: auto (fallback: <reason>) means the hook ran but could not apply coordinator; the reason names why. Either way the session runs as auto. After a resume, Orchestration: auto without (default) means the mode was changed to auto since the session started.", "FIX: Run konductor doctor and fix what its orchestration row names."],\n        bullets: ["The value must be exactly auto or coordinator, in ~/.konductor/config.yml. A project .konductor/config.yml value is ignored; doctor reports it.", "Installed as the Claude Code plugin? The plugin does not wire the hook, so coordinator mode is not available there. konductor doctor and konductor update apply to CLI installs only.", "A missing hook or rules file: run konductor update.", "Orchestration: auto (fallback: the install at <path> owns the agent of this session but its session-start hook is not wired ...): a nearer Konductor install owns the session and its own hook is missing for this harness. Run konductor update in the path the line names. konductor doctor under coordinator runs the same persona load as the hook, so it reports an over-budget digest as failed and an install root outside your home that is not a git checkout root as warn.", "doctor passes but the line still does not arrive: check that the session runs the konductor agent of the install doctor checked, then check the harness. Kiro CLI v3 and Claude Code installed with konductor install are supported. Kiro CLI v2 is not; its hook is wired but untested, so use v3 or Claude Code for coordinator sessions.", "On Kiro CLI v3 the rules may not come back after /compact. A coordinator session that starts writing files itself after a compaction has lost them; start a new session."],\n        code: "konductor doctor" })\n    ]\n  },\n  help: {'),
    ('concepts: digest is hook output',
     'rather than doing them themselves.</p>\n          </section>\n\n          <section id="c-delegation"',
     'rather than doing them themselves.</p>\n            <p style="margin:20px 0 0;font-size:16px;line-height:1.75;color:var(--mu)"><span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/k-coordinator-digest.md</span> also lives in <span style="font-family:\'JetBrains Mono\',monospace;font-size:13px;color:var(--tx)">context/</span>, but no agent loads it: the session-start hook prints it into a coordinator session. In that mode konductor also reads the routing rules file (see the FAQ entry Coordinator mode).</p>\n          </section>\n\n          <section id="c-delegation"'),
    ('install-kiro: session-start hook',
     'and the command to start a session with. Exit code <span style="font-family:\'JetBrains Mono\',monospace;font-size:12.5px;color:var(--tx)">0</span>.</p>',
     'and the command to start a session with. Exit code <span style="font-family:\'JetBrains Mono\',monospace;font-size:12.5px;color:var(--tx)">0</span>.</p>\n            <p style="margin:0 0 22px;font-size:16px;line-height:1.75;color:var(--mu)">Install also wires a session-start hook for konductor: .kiro/hooks/konductor-orchestration-hooks.json on Kiro CLI v3, an agentSpawn entry in .kiro/agents/konductor.json on Kiro CLI v2. orchestration.mode: coordinator relies on it, and uninstall removes it.</p>'),
    ('install-claude: session-start hook',
     'and says that two more settings are required before teammates can run. Both are below.</p>',
     'and says that two more settings are required before teammates can run. Both are below.</p>\n            <p style="margin:0 0 22px;font-size:16px;line-height:1.75;color:var(--mu)">Install also wires a session-start hook for konductor, a SessionStart block in the Claude Code hooks settings file, which orchestration.mode: coordinator relies on. uninstall removes it.</p>\n            <p style="margin:0 0 22px;font-size:16px;line-height:1.75;color:var(--mu)">Install also copies the context files to .konductor/context/ under the install target, where the hook reads the routing rules and the coordinator digest. No agent loads them from there, and uninstall removes them.</p>'),
    ('uninstall: hook and context rows',
     '  { where: "Runtime agent directories", by: "konductor install", gone: "konductor uninstall" },\n',
     '  { where: "Runtime agent directories", by: "konductor install", gone: "konductor uninstall" },\n  { where: "Session-start hook: .kiro/hooks/konductor-orchestration-hooks.json (Kiro CLI v3), the agentSpawn entry in .kiro/agents/konductor.json (Kiro CLI v2), the SessionStart block in the Claude Code hooks settings file", by: "konductor install", gone: "konductor uninstall" },\n  { where: ".konductor/context/ under the install target (Claude Code installs only; .konductor/memory/ is kept)", by: "konductor install", gone: "konductor uninstall" },\n'),
    ("skills catalog: system-design-patterns outputs",
     "Produces the system design, NFRs, threat-model inputs, and an architecture-diagram description.",
     "Produces four documents: the system design (with NFRs), threat-model input, an architecture-diagram description, and a design review handoff."),
    ("skills catalog: design-evaluation row",
     '"k":"design-evaluation","v":"Evaluates a complete design package for production readiness across 10 dimensions.',
     '"k":"design-evaluation","v":"Evaluates a design package, or a single design doc, for production readiness across 10 dimensions (8 scored, 2 report sections).'),
    ("skills catalog: design-evaluation reach",
     "The final gate before implementation. Wants all artifacts present — design, threat model, API specs, data models, diagrams, IAM.",
     "The final gate before implementation. Lists any missing artifacts (system design, threat model, API specs, data models, diagrams, IAM) and scores what is present; use single-document scope for one doc."),
    # ---- skills catalog: dynamodb-design rewritten, dynamodb-validation removed
    # The anchor keeps the neighbours, so the result is checkable once applied.
    ("skills catalog: slim dynamodb-design, drop dynamodb-validation",
     'Before implementing against a Smithy model. · DECLARED BY: architect"},{"k":"dynamodb-design","v":"Designs DynamoDB tables and GSIs from access patterns, and reviews a design for hot partitions and unsharded low-cardinality keys. — REACH FOR IT: Designing or reviewing a DynamoDB data model. · DECLARED BY: architect"},{"k":"iam-policy-design"',
     'Before implementing against a Smithy model. · DECLARED BY: architect, konductor"},'
     '{"k":"dynamodb-design","v":"Designs DynamoDB tables and GSIs from access patterns, and reviews a design '
     'for hot partitions and unsharded low-cardinality keys. — REACH FOR IT: Designing or reviewing a DynamoDB '
     'data model. · DECLARED BY: architect, konductor"},{"k":"iam-policy-design"'),
    ("skills catalog: API and data modelling header and DynamoDB note",
     'sec("sk-api", "API and data modelling — 4", "API and data modelling — 4", {"paras":["Interface and '
     'storage design, each paired with its own validator. For a DynamoDB data model, k-architect loads the '
     'AWS MCP server\'s amazon-dynamodb skill through find-aws-skills."]',
     'sec("sk-api", "API and data modelling — 5", "API and data modelling — 5", {"paras":["API, data and access '
     'policy design. The Smithy and IAM skills each pair with a validator; dynamodb-design carries its own review '
     'gate. For DynamoDB depth it does not carry, such as Streams, backup and the cost calculator, it points to the '
     'AWS MCP server\'s amazon-dynamodb skill."]'),
    ("skills catalog: find-aws-skills declared by",
     'nothing bundled matches. · DECLARED BY: architect, developer"}',
     'nothing bundled matches. · DECLARED BY: architect, developer, konductor"}'),
    ("skills catalog: infra-validation declared by",
     'Before deploying any infrastructure change. · DECLARED BY: developer"}',
     'Before deploying any infrastructure change. · DECLARED BY: developer, konductor"}'),
    # ---- konductor declares aws-mcp ----------------------------------------
    ("konductor tools row: Kiro CLI aws-mcp",
     '{ k: "konductor tools", v: "Kiro CLI: @builtin, subagent, @aws-mcp; allowedTools is fs_read plus five '
     'read-only aws-mcp tools. ',
     '{ k: "konductor tools", v: "Kiro CLI: @builtin, subagent and five read-only aws-mcp tools by name; '
     'allowedTools is fs_read plus those five. '),
    ("glossary MCP: aws-mcp declarers",
     "aws-mcp (on k-architect and k-developer)",
     "aws-mcp (on konductor, k-architect and k-developer)"),
    ("faq privacy: aws-mcp declarers",
     "declared in the k-architect and k-developer specs",
     "declared in the konductor, k-architect and k-developer specs"),
    ("install-kiro success note: reads only",
     "the orchestrator pre-approves fs_read alone",
     "the orchestrator pre-approves only reads"),
    ("install pages: AWS documentation lookups declarers",
     "AWS documentation lookups</strong> — " + _mono("k-architect") + " and " + _mono("k-developer") + ". Install",
     "AWS documentation lookups</strong> — " + _mono("konductor") + ", " + _mono("k-architect") + " and "
     + _mono("k-developer") + ". Install"),
    ("install-claude: AWS documentation lookups declarers",
     "AWS documentation lookups</strong> — " + _mono("konductor") + " requests three read-only AWS MCP tools; "
     + _mono("k-architect") + " and " + _mono("k-developer") + " request AWS MCP tools",
     "AWS documentation lookups</strong> — " + _mono("konductor") + " requests five read-only AWS MCP tools; "
     + _mono("k-architect") + " and " + _mono("k-developer") + " request AWS MCP tools"),
    # ---- k-code-review-workflow passes its scope to infra-validation ----------
    ("code-review-workflow params: environment",
     'param("output_file", false, "code-review-report.md"), param("cr_url", false, "none — passed to the adversarial step when present")]',
     'param("output_file", false, "code-review-report.md"), param("environment", false, "none, passed to infra-validation, which then assumes Production"), param("cr_url", false, "none — passed to the adversarial step when present")]'),
    ("code-review-workflow step 03: infra-validation scope",
     'backend-review · frontend-review · infra-validation.',
     'backend-review · frontend-review · infra-validation, given scope_confirmed, the infra files and any environment, so it does not stop to ask.'),
    # ---- aws-mcp starts with --skip-auth: credentials only for account calls ----
    ("prerequisites: AWS credentials optional",
     "AWS credentials are optional</strong> — needed only for the AWS documentation integration below.",
     "AWS credentials are optional</strong> — needed only for AWS MCP calls that act on an AWS account."),
    ("prerequisites integrations: agent count",
     "Four agents can use external tool servers.",
     "Five agents can use external tool servers."),
    ("prerequisites integrations: aws-mcp agents",
     "k-architect<br>k-developer</div>",
     "konductor<br>k-architect<br>k-developer</div>"),
    ("prerequisites integrations: aws-mcp needs",
     _PREREQ_UVX + " installed, plus AWS credentials in " + _PREREQ_CREDS
     + " or environment variables. Both agents work without credentials, just without AWS lookups.</div>",
     _PREREQ_UVX + " installed. The proxy needs Python 3.11 to 3.14; " + _PREREQ_UVX + " downloads a compatible one if"
     " none is installed. Documentation search and skills work without AWS credentials; calls that"
     " act on an AWS account need credentials in " + _PREREQ_CREDS + " or environment variables.</div>"),
    ("install-kiro-cli integrations: intro",
     "Two are pre-configured in the agent specs and need only their local dependency.</p>",
     "Two are declared in the agent specs.</p>"),
    # Synth now carries the spec's aws-mcp entry into the Kiro CLI agent files, so
    # the hand-written mcp.json block is gone.
    ("install-kiro-cli integrations: aws-mcp ships in the agent files",
     _mono("k-developer") + ". Install " + _mono("uvx") + " and add " + _mono("aws-mcp") + " to "
     + _mono(".kiro/settings/mcp.json") + " for one project or " + _mono("~/.kiro/settings/mcp.json")
     + " for all projects, since Kiro CLI does not start MCP servers from the agent specs:</p>"
     + _code_block("JSON", _AWS_MCP_KIRO_CONFIG)
     + '\n            <p style="margin:0 0 14px;font-size:16px;line-height:1.75;color:var(--mu)">With '
     + _mono("--skip-auth") + ", documentation search and skills work without AWS credentials. Configure"
     " credentials in " + _mono("~/.aws/credentials") + " or environment variables only for calls that"
     " act on an AWS account.</p>",
     _mono("k-developer") + ". Install " + _mono("uvx") + ". The proxy needs Python 3.11 to 3.14; "
     + _mono("uvx") + " downloads a compatible one if none is installed. Their agent files carry an " + _mono("aws-mcp")
     + " entry in " + _mono("mcpServers") + ", launched via " + _mono("uvx mcp-proxy-for-aws-cli==2.0.0")
     + " with " + _mono("--skip-auth") + ", so you do not add it to your own MCP config. Without "
     + _mono("uvx") + " the server fails to start and the agents still work, just without AWS lookups."
     " The first start downloads the proxy through " + _mono("uvx") + ", which can delay the agent's"
     " first reply.</p>"
     + '\n            <p style="margin:0 0 14px;font-size:16px;line-height:1.75;color:var(--mu)">With '
     + _mono("--skip-auth") + ", documentation search and skills work without AWS credentials. Configure"
     " credentials in " + _mono("~/.aws/credentials") + " or environment variables only for calls that"
     " act on an AWS account. " + _mono("konductor") + " gets only the five read-only tools. For "
     + _mono("k-architect") + " and " + _mono("k-developer") + ", knowledge tools are pre-approved and"
     " AWS API tools ask first. Use the " + _mono("aws:ViaAWSMCPService") + " and "
     + _mono("aws:CalledViaAWSMCP") + " IAM condition keys to limit agent-initiated calls.</p>"),
    ("design-a-system: phase 3 aws-mcp callout",
     "server. In Claude Code the install launches that server. "
     '<strong style="color:var(--tx);font-weight:600">In Kiro CLI you add ' + _UC_CODE("aws-mcp")
     + " to your own MCP config</strong> (Install for Kiro CLI, Optional integrations) or those tools will"
     " not resolve. The server starts with " + _UC_CODE("--skip-auth") + ", so the lookups work without"
     " AWS credentials. Without the server, the step degrades to UNVERIFIED findings rather than failing.",
     "server. In Claude Code and Kiro CLI the install launches that server from the agent file. The server"
     " starts with " + _UC_CODE("--skip-auth") + ", so the lookups work without AWS credentials. Without"
     " the server (no " + _UC_CODE("uvx") + ", for example), the step degrades to UNVERIFIED findings"
     " rather than failing."),
    ("faq: aws-mcp needs uvx only",
     "It needs uvx and credentials present.",
     "It needs uvx present."),
]


# Claude Code subagent preload trim: roster counts are the declared skillNames,
# and prose no longer says a skill loads automatically.
PRELOAD_EDITS = [
    ('ref browser',
     '{"k":"k-browser","v":"claude-sonnet-5.5 · none · 4 · playwright-mcp"}',
     '{"k":"k-browser","v":"claude-sonnet-5.5 · none · 5 · playwright-mcp"}'),
    ('ref media',
     '{"k":"k-media-analyzer","v":"claude-sonnet-5.5 · none · 1 · ',
     '{"k":"k-media-analyzer","v":"claude-sonnet-5.5 · none · 2 · '),
    ('card browser',
     'Browser automation via Playwright. claude-sonnet-5.5 · 4 skills',
     'Browser automation via Playwright. claude-sonnet-5.5 · 5 skills'),
    ('card media',
     'Interprets PDFs, images, diagrams. claude-sonnet-5.5 · 1 skill ·',
     'Interprets PDFs, images, diagrams. claude-sonnet-5.5 · 2 skills ·'),
    ('agents card: k-browser skills',
     'No SOPs. 4 skills: constraints, sdlc-navigator, app-discovery, dom-inspection.',
     'No SOPs. 5 skills: constraints, sdlc-navigator, app-discovery, dom-inspection, humanize-writing. On Claude Code it preloads the first four.'),
    ('agents card: k-researcher skill list',
     'persistent-memory, workspace-skills, constraints. Kiro CLI: @builtin',
     'persistent-memory, workspace-skills, socratic-elicitation, constraints, humanize-writing. Kiro CLI: @builtin'),
    ('skills catalog: claude-teams-behavior reach',
     'Claude Code only. Loaded automatically; relevant',
     'Claude Code only. Preloaded when konductor is spawned as a subagent on Claude Code; relevant'),
    ('install claude code: what claudeCli declares',
     'which declares the Claude Code tool names it may use and the skills it may load.',
     'which declares the Claude Code tool names it may use and the few skills a spawned subagent preloads.'),
    ('contributing: where a skill is declared',
     'A skill has to be declared in both runtime configurations or it will only load in one.',
     "Declare a skill in dependencies.skills.skillNames; both runtimes load it on demand from there. Add it to clientConfig.claudeCli.skills only if a Claude Code subagent needs it in context before its first turn: konductor synth warns when an agent's preload passes 32 KiB or 32 names, and lists the names Claude Code would drop. The preload is a subset of skillNames, except for a skill that applies only on Claude Code, such as claude-teams-behavior on konductor."),
]


def apply_all(page, problems, edits=None):
    """Apply every edit exactly once, and never twice.

    Whether an edit has already been applied cannot be decided the same way for
    both shapes of edit, and getting it wrong is silent:

    * APPEND (``old`` is part of ``new``) -- ``old`` survives a successful apply,
      so "is ``old`` still here?" always says yes and the edit re-appends on every
      run. One table gained the same six rows 27 times before this was fixed.
      Decide on ``new``.
    * SUBSTITUTION (``old`` disappears) -- deciding on ``new`` is wrong when two
      edits share a ``new``, or when ``new`` is a fragment of ``old``: the first
      edit's result makes the second look done. Decide on ``old``.

    A DELETION (``new`` empty) is decided on ``old`` alone. "Is ``new`` already
    here?" cannot work for one -- the empty string is in every page -- so a
    deletion with no match is a failure, never an already-applied no-op.

    Every ``old`` is required to match EXACTLY once. ``str.replace`` rewrites all
    matches, so a second unintended match -- easy to acquire, since several
    roster and card targets differ only by a little surrounding markup -- would
    be silently rewritten too. Counting first turns that into a loud failure.
    """
    for label, old, new in (EDITS + ROSTER + SOP_EDITS + PRELOAD_EDITS if edits is None else edits):
        hits = page.count(old)
        if hits > 1:
            problems.append(f"{label} (matched {hits}x, expected 1)")
            continue
        if old in new:  # append-style
            if new in page:
                continue
            if hits == 1:
                page = page.replace(old, new)
            else:
                problems.append(label)
        else:  # substitution
            if hits == 1:
                page = page.replace(old, new)
            # `new and` is load-bearing: for a DELETION (`new == ""`) the test
            # `new in page` is `"" in page`, which is always True -- so a deletion
            # whose anchor had drifted was silently treated as already-applied and
            # the content it should have removed shipped instead. That defeated
            # this module's whole guarantee, and 13 entries are deletions,
            # including every step of the `konductor config` withdrawal.
            elif new and new in page:
                continue
            else:
                problems.append(label)
    return page


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--repo", default=".", type=Path)
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()

    repo = args.repo.resolve()
    targets = htmlbundle.bundles(repo)
    if not targets:
        print("error: no published guide bundle found under docs/", file=sys.stderr)
        return 64

    failed = False
    for bundle in targets:
        page = htmlbundle.load(bundle)
        problems = []
        new = apply_all(page, problems)
        rel = bundle.relative_to(repo)
        if problems:
            failed = True
            print(f"  {rel}: {len(problems)} edit target(s) NOT FOUND:")
            for p in problems:
                print(f"      - {p}")
        if new == page:
            print(f"  {rel}: no change")
            continue
        # Per-edit already-applied checks can't see two edits undoing each other.
        if not problems and apply_all(new, []) != new:
            failed = True
            again = [e[0] for e in EDITS + ROSTER + SOP_EDITS + PRELOAD_EDITS if apply_all(new, [], [e]) != new]
            print(f"  {rel}: NOT written — a second pass would change the result again; "
                  f"edit(s) still firing:")
            for label in again or ["(only in combination)"]:
                print(f"      - {label}")
            continue
        matched = len(EDITS) + len(ROSTER) + len(SOP_EDITS) + len(PRELOAD_EDITS) - len(problems)
        # Never write a partially-patched bundle. Without this guard an --apply
        # run with unmatched targets still saved the subset that did match and
        # only then exited 1, leaving a committed artifact half-updated -- worst
        # with the append-style edits, whose re-application depends on their own
        # result being absent (see apply_all's docstring). All-or-nothing means a
        # failed run leaves the bundle exactly as it was, so fixing the edit
        # table and re-running is always the recovery.
        if problems:
            print(f"  {rel}: {matched} edit(s) matched, but NOT written — "
                  f"fix the unmatched target(s) above first")
            continue
        print(f"  {rel}: {'applied' if args.apply else 'would apply'} {matched} edit(s)")
        if args.apply:
            htmlbundle.save(bundle, new)

    if failed:
        print("\nSome edits did not match or are not idempotent -- update EDITS.",
              file=sys.stderr)
        return 1
    if not args.apply:
        print("\nPreview only. Re-run with --apply to write.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
