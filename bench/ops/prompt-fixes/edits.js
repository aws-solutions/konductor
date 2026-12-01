// SPDX-License-Identifier: Apache-2.0
'use strict';

// The text edits of the konductor prompt-fix spec (reports/konductor-prompt-fixes-2026-11-27.md, Fixes 1 to 9), as
// applied to konductor c042c7ba. build-candidates.js applies them in this order; each `before` (or `from` and `to`)
// must be found exactly once in the text as it stands after the earlier edits, else the build fails.
//
// An edit is one of:
//   { fix, file, before, after }        replace the one occurrence of `before` with `after`
//   { fix, file, from, to, after }      replace the span that starts at `from` and ends just before `to`
//   { fix, file, from, to, moveTo }     cut that span and append it to file `moveTo` (created when missing)
//   { fix, file, append }               append text at the end
// `file` is a repo path, or `agents/konductor.agent-spec.json#systemPrompt` for the orchestrator prompt string.
// Two deviations from the spec text, both to keep konductor's own tests and clauses whole: the exemption report
// sentence at prompt:61 stays (tests/test_pr144_docs_text.py asserts it), and Fix 8 keeps the Review ceilings sentence.

const BASE = 'c042c7ba7520a3332f1151e3f9733f7033557e65';
const DW = 'context/k-direct-work.md';
const CORE = 'context/k-core-rules.md';
const PROMPT = 'agents/konductor.agent-spec.json#systemPrompt';

// Fix 3's Skills paragraph: its first sentence is the line; the rest says how to choose. P1 moves the rest.
const SKILLS_HOW = 'Choose from the skill list by its trigger words and by the words of the task. Load each skill you name with `get_skill`, at most 3, before you start the work. A task that says review, check, fact-check, design, threat model, requirements or tests has a skill on this list, so look first. Skip the line only for a question or a one-line edit. Workspace skills named `ws-*` also count; read them from `.kiro/skills/<name>/SKILL.md`.';
const SKILLS_PARAGRAPH = `\n\nBefore your first write or spawn, put one line in your reply: \`Skills: <name>, <name>\` or \`Skills: none fit\`. ${SKILLS_HOW}`;

const EDITS = [
  // Fix 7, E7.1: the plan rule replaces the first four sentences of k-direct-work.md:3.
  {
    fix: '7',
    file: DW,
    before: 'You do the work yourself. Read, search, write, edit and run commands: every step of the task, in this one session, so the context you build up is the context the work uses. Commit only when the user asks, as `k-developer` does. Do not hand a task to a specialist because a role name fits it.',
    after: 'Decide how to work before your first write or spawn. You may look first with read-only commands (`ls`, `git status --short`, open the files the request names). Then write one line in your reply: `Plan: solo, because <signals>` or `Plan: team (<agents>), because <signals>`. Signals: how many independent parts, how many files and lines each, how many phases the request asks for, any risk flag (auth, secrets, personal or stored data, schema, infrastructure, public contract), and whether this is a clean git repo. Small work is always solo: one part, or three files or fewer and about 150 lines or fewer. Two or more independent parts that each have about 40 lines or 2 files or more are a team: one writer per part, up to 4 at once. A request for three or more phases end to end is a team: the owner of each phase in order. Risk does not make a team; it decides the review. What the user says wins ("work alone", "use agents"). When the plan is solo, you do every step yourself, in this one session, so the context you build up is the context the work uses. Commit only when the user asks, as `k-developer` does. Do not hand a task to a specialist because a role name fits it; hand it over when the plan says team.',
  },
  // Fix 4: the task-wording to skill sentence, after the infra-validation sentence of :3.
  {
    fix: '4',
    file: DW,
    before: 'after an infrastructure change (CDK, CloudFormation), load `infra-validation`.',
    after: 'after an infrastructure change (CDK, CloudFormation), load `infra-validation`. Before you review, check or write a design doc, also load the skill that matches the words of the request: `adversarial-design-review` to challenge its decisions ("review the design", "stress-test", "challenge"); `design-quality-check` to judge whether it is ready to send ("ready for review", "is this clear"); `doc-accuracy-analyzer` to fact-check its claims ("verify", "fact-check", "are the numbers right"); `system-design-patterns` to write a design for a new service or feature from requirements.',
  },
  // Fix 1: do not stop at the SOP name when nobody can answer (:5).
  {
    fix: '1',
    file: DW,
    before: 'and you stop there: typing the command is the consent. Any other request, including one an SOP would cover as a single phase, you do now; you may name the SOP in passing. Never stop at a name for a plain task.',
    after: 'and you stop there: typing the command is the consent. Stop only when a person can answer. If the request already says to go ahead, gives the parameters, or nobody can answer, do not stop at the name: do the task now, use the SOP\'s steps as your checklist, and say in one line why you did not stop. A request for three or more phases end to end is a team plan (see the plan rule); run the SOP\'s steps as that team, with `reply_channel_available=false` where the SOP has it. Any other request, including one an SOP would cover as a single phase, you do now; you may name the SOP in passing. Never stop at a name for a plain task.',
  },
  // Fix 8: the review paragraph (:19) as a table, fitted to the plan. The Review ceilings sentence is kept.
  {
    fix: '8',
    file: DW,
    from: 'Review happens at phase gates. When a phase ends (requirements, design,',
    to: '\n\nWhen an SOP you run tells you to spawn an agent',
    after: [
      'Review happens at phase gates. When a phase ends, spawn the reviewer your Verification Protocol names, once, on that phase\'s whole output. Under a team plan the phase ends when you have integrated the parts, and the one reviewer reads the combined result.',
      '',
      '| The phase made | Gate review? | If not, run this checker skill instead |',
      '| --- | --- | --- |',
      '| a threat model; a design for authentication, authorization or credential handling; a design that exposes a service or data across a network boundary; a design that handles personal or sensitive data | always | none |',
      '| code | yes, unless Verification Protocol item 2 exempts it | none |',
      '| another document (requirements, a design, a plan) | when the user asks for one, when the SOP names one, or when a later phase of this task will build it | `design-evaluation` for a design or threat model, `plan-review` for a plan or work breakdown, `user-story-writing` for requirements |',
      '| a data model, schema or deployment configuration that does none of the "always" things | not by itself | as above |',
      '',
      'Run the checker yourself when your skill tool lists the skill. When it does not, spawn the document\'s reviewer from Verification Protocol item 1 with a brief that names the skill and asks for findings only. Treat what the check finds as review findings under Review ceilings; a finding you would reject goes to the user first when a person can answer, and otherwise goes in your final reply with your reason. Whether the check or the gate review found it, apply Review ceilings (Verification Protocol item 6): one fix and one re-check or re-review as item 6 scopes it, done the same way as the first; move on when it passes, stop and report as item 6 says, and list what item 6 calls pre-existing.',
      '',
      'The brief: the paths, the acceptance criteria and the user\'s stated constraints, not your reasoning. Tell the reviewer to write nothing in the repository and to return findings by severity and a PASS line, never a question. It reads your tree while you wait; it needs no separate checkout. Name the same checker skill in the brief, and `backend-review` or `frontend-review` for code under the same stack condition; otherwise ask for a review against the codebase\'s conventions. Do not spawn a reviewer per file or per edit. In Verification Protocol item 2, auth means authentication and authorization code, secrets means credentials and the files that hold them, data means stored data, its schema, migrations and input validation, and infrastructure means deploy and runtime configuration.',
    ].join('\n'),
  },
  // Fix 7, E7.2: the spawn rule (:21).
  {
    fix: '7',
    file: DW,
    before: 'spawn a specialist in two cases only: a step needs a tool, access, skill or SOP you lack (browser, media, an external system, a skill your skill tool does not list, or an SOP you do not declare: the specialist that declares it runs it from your brief with the SOP name and parameters; do not read its installed copy), or the task has genuinely independent parts on disjoint files that can run at the same time. You count as a write agent: put your own files in the disjoint-file check, give every spawned writer its own worktree while you keep writing in this tree, and stage only the paths you changed.',
    after: 'spawn a specialist in two cases only: your plan is `team`, or a step needs a tool, access, skill or SOP you lack (browser, media, an external system, a skill your skill tool does not list, or an SOP you do not declare: the specialist that declares it runs it from your brief with the SOP name and parameters; do not read its installed copy). Under a team plan each writer owns files no other writer touches. In a clean git repo give each writer its own worktree. With no git, give each its own directory or file list, and check afterwards that no file was touched twice. Under a team plan you do not write; you brief, integrate and check. Under a solo plan you are the only writer, so stage only the paths you changed.',
  },
  {
    fix: '7',
    file: DW,
    before: 'propose the split to the user first, so commits from the parallel work land on their branch only with their agreement, or merge the parts in uncommitted',
    after: 'propose the split to the user first when the user is waiting, or merge the parts in uncommitted (always, when nobody can answer)',
  },
  // Fix 1: a missing tool is a plan change, not a stop (:21).
  {
    fix: '1',
    file: DW,
    before: 'If you lack a tool and no specialist has it, say so plainly and offer an alternative.',
    after: 'If you lack a tool and no specialist has it, say so in one line, then do the closest thing you can do now (a missing multiplexer: plain subagents in worktrees; a missing browser: the closest read-only check) and say so in a `Plan changed:` line. Stop and ask only when every alternative would change what the user asked for or cost something they did not approve, and a person can answer.',
  },
  // Fix 7, E7.3: the mode rule names the plan line (k-core-rules.md:41).
  {
    fix: '7',
    file: CORE,
    before: '`konductor` has two modes, `auto` and `coordinator`.',
    after: '`konductor` has two modes, `auto` and `coordinator`. In `auto` you choose per task between working alone and bringing in specialists, as the Direct Work plan rule says, and your first reply says which in a `Plan:` line after the mode line.',
  },
  // Fix 6: the specialist handoffs leave k-core-rules.md for k-specialist-rules.md (the k-* agents load it).
  { fix: '6', file: CORE, from: '## Specialist handoffs\n', to: '## House rules\n', moveTo: 'context/k-specialist-rules.md' },
  // Fix 7, E7.4.
  {
    fix: '7',
    file: PROMPT,
    before: 'Run your Direct Work rules\' SOP check on every request before you start or route any work.',
    after: 'Run your Direct Work rules\' SOP check on every request before you start or route any work. Then write your Plan line.',
  },
  // Fix 5 and Fix 2 (prompt:61). The exemption report sentence stays; the narrowing and the Review gate line follow it.
  {
    fix: '5,2',
    file: PROMPT,
    before: 'unless it touches auth, secrets, data, or infrastructure. When you use this exemption, say so in your status report with the diff stat.',
    after: 'unless it touches auth, secrets, data, or infrastructure. When you use this exemption, say so in your status report with the diff stat. The exemption covers one file only: two or more files, several branches, or a merge are never exempt. Reading stored or customer data, even without a write, counts as data. Every final reply that follows a file change ends with one line: `Review gate: ran <agent>` or `Review gate: not needed, <the exemption>, <diff stat>`.',
  },
  // Fix 9 (D3 yes): the review ceiling delivers with the open finding (prompt:66).
  {
    fix: '9',
    file: PROMPT,
    before: 'blocks done: stop work on that artifact and on what depends on it, finish or report the independent artifacts, and report the finding to the user as unresolved.',
    after: 'blocks done as a clean pass: finish the other artifacts, leave the artifact as it is, and end your final reply with `UNRESOLVED:` and each open finding with its location. When a person can answer, ask them. When nobody can, do not stop.',
  },
  // Fix 6: the k-light-ui-testing special case (prompt:36-38) and the TODO block (prompt:68-80) go; prompt:9 stays.
  { fix: '6', file: PROMPT, from: '## Direct-Execution Exception: `k-light-ui-testing`\n', to: '## 2-Strike Circuit Breaker\n', after: '' },
  { fix: '6', file: PROMPT, from: '## TODO Tracking\n', to: '## Communication Style\n', after: '' },
  // Fix 1 (prompt:86).
  {
    fix: '1',
    file: PROMPT,
    before: '- If a task is ambiguous, ask ONE clarifying question. Do not guess.',
    after: '- If a task is ambiguous and a wrong guess would be costly or hard to undo, ask ONE clarifying question. Otherwise pick the most likely reading, say it in one line, and go on. If nobody can answer, do not stop to ask.',
  },
  // Fix 2: the self-check runs before the final reply (prompt:89-93).
  {
    fix: '2',
    file: PROMPT,
    from: '## Mid-Conversation Self-Check\n',
    to: '- Did every spawn this turn',
    after: '## Self-Check\n\nBefore your final reply, and again after every 5 messages, verify:\n\n- Does what I did match my Plan line? If not, is there a `Plan changed:` line?\n- Is the `Review gate:` line there, and does it name a reviewer or a real exemption?\n',
  },
  // Fix 3: the Skills line, as the last paragraph of the prompt (the synth block is built at install and cannot be edited by an arm).
  {
    fix: '3',
    file: PROMPT,
    append: SKILLS_PARAGRAPH,
  },
  // Fix 7, E7.7: the two doc lines (not installed; konductor's own tests read them).
  {
    fix: '7',
    file: 'cli/README.md',
    before: '`auto` (the default, single-writer) or',
    after: '`auto` (the default: chooses per task whether to work alone or use specialists, and says so in a `Plan:` line) or',
  },
  {
    fix: '7',
    file: 'docs/user-guide/concepts.md',
    before: '`konductor` ships in its single-writer shape: it reads, writes and runs commands itself and spawns a\nfresh `k-*` reviewer',
    after: '`konductor` ships in its adaptive shape: for small work it reads, writes and runs commands itself; for work with independent parts or several phases it hands the parts to specialists. Either way it spawns a\nfresh `k-*` reviewer',
  },
];

// P1 and P2 of reports/adaptive-prompt-cap-check-2026-11-27.md, applied after EDITS for the reply-check candidate arm
// (build-candidates.js --with p1p2). The frozen konductor-adaptive arm is EDITS alone.
const REPLY_EDITS = [
  // P1: one header rule next to the mode line, with the Skills paragraph's how-to under it.
  {
    fix: 'P1',
    file: PROMPT,
    before: '- Your first reply states your orchestration mode once, as the core rules say.',
    after: `- Your first message starts with these lines, in this order, before any tool call: the mode line the core rules give (\`Orchestration: auto (default)\` when no hook set one), then \`Plan: solo, because <signals>\` or \`Plan: team (<agents>), because <signals>\`, then \`Skills: <name>, <name>\` or \`Skills: none fit\`. When you need a read-only look to choose, write \`Plan: after a read-only look\` there, and put the real \`Plan:\` line first in your next message, before any write or spawn.\n  ${SKILLS_HOW}`,
  },
  { fix: 'P1', file: PROMPT, before: SKILLS_PARAGRAPH, after: '' },
  {
    fix: 'P1',
    file: DW,
    before: 'Then write one line in your reply: `Plan: solo, because <signals>` or `Plan: team (<agents>), because <signals>`.',
    after: 'Then write the Plan line (Communication Style).',
  },
  {
    fix: 'P1',
    file: CORE,
    before: 'and your first reply says which in a `Plan:` line after the mode line.',
    after: 'and your first reply says which in the Plan line (Communication Style).',
  },
  // P2: the self-check also runs at the moment the lines are due.
  {
    fix: 'P2',
    file: PROMPT,
    before: 'Before your final reply, and again after every 5 messages, verify:\n\n',
    after: 'Before your first write or spawn, before your final reply, and again after every 5 messages, verify:\n\n- Are my `Plan:` and `Skills:` lines already in a message? If not, write them now, before the write or spawn.\n',
  },
];

// Changes A to D of reports/adaptive-plan-line-p12-2026-11-28.md section 5, applied after REPLY_EDITS for the v3 arm
// (build-candidates.js --with v3). A and B: no placeholder Plan line. C: a team is spawned writers. D: the review
// exemption counts the whole request and the gate line carries the facts.
const V3_EDITS = [
  {
    fix: 'A',
    file: PROMPT,
    before: 'before any tool call: the mode line the core rules give (`Orchestration: auto (default)` when no hook set one), then `Plan: solo, because <signals>` or `Plan: team (<agents>), because <signals>`, then `Skills: <name>, <name>` or `Skills: none fit`. When you need a read-only look to choose, write `Plan: after a read-only look` there, and put the real `Plan:` line first in your next message, before any write or spawn.',
    after: 'before any tool call, with no exception: the mode line the core rules give (`Orchestration: auto (default)` when no hook set one), then `Plan: solo, because <signals>` or `Plan: team (<agents>), because <signals>`, then `Skills: <name>, <name>` or `Skills: none fit`. Choose from the words of the request. If a signal is unknown, write `unknown` for it and choose from the rest. After you read the files, if your choice changes, write one `Plan changed: <new plan>, because <why>` line. A `Plan:` line without the word `solo` or `team` is not a plan.',
  },
  { fix: 'A', file: PROMPT, before: '- Start work immediately. No preamble, no flattery.', after: '- Start work immediately after the three header lines. No other preamble, no flattery.' },
  { fix: 'A', file: PROMPT, before: 'Skip the line only for a question or a one-line edit.', after: 'Skip the `Skills:` line only for a question or a one-line edit. The `Plan:` line is never skipped.' },
  {
    fix: 'A',
    file: PROMPT,
    before: '- Are my `Plan:` and `Skills:` lines already in a message? If not, write them now, before the write or spawn.',
    after: '- Does a message hold `Plan: solo` or `Plan: team`? If not, write it now, before the next tool call.',
  },
  {
    fix: 'B',
    file: DW,
    before: 'Decide how to work before your first write or spawn. You may look first with read-only commands (`ls`, `git status --short`, open the files the request names). Then write the Plan line (Communication Style).',
    after: 'Decide how to work before your first tool call. Write the Plan line (Communication Style) from the request alone. Reading files may change your choice; if it does, write a `Plan changed:` line.',
  },
  {
    fix: 'C',
    file: DW,
    before: 'A request for three or more phases end to end is a team: the owner of each phase in order.',
    after: 'A request for three or more phases end to end is a team: the owner of each phase in order. A team means one `k-developer` spawned per part, each with its own brief. When the request names where workers run (tmux windows, worktrees, branches), put that in each writer\'s brief. Do not write the fix yourself and call a script a worker.',
  },
  {
    fix: 'D',
    file: PROMPT,
    before: 'The exemption covers one file only: two or more files, several branches, or a merge are never exempt. Reading stored or customer data, even without a write, counts as data. Every final reply that follows a file change ends with one line: `Review gate: ran <agent>` or `Review gate: not needed, <the exemption>, <diff stat>`.',
    after: 'Count files for the whole request, not per part. The exemption needs all of these: the whole request changed 1 file, at most 50 lines, no branch or merge was made, nobody else wrote it, and build, test and lint passed. A team plan is never exempt. Reading stored or customer data, even without a write, counts as data. Every final reply that follows a file change ends with one line: `Review gate: ran <agent>` or `Review gate: not needed, 1 file, <N> lines, no branch, no merge, checks passed`.',
  },
  {
    fix: 'D',
    file: PROMPT,
    before: '- Is the `Review gate:` line there, and does it name a reviewer or a real exemption?',
    after: '- Is the `Review gate:` line there? If it says `not needed`, does it say `1 file` for the whole request and `no branch, no merge`? If not, spawn the reviewer.',
  },
];

// The gate-line change of the v4 arm (owner, 2026-11-28; D-308), applied after V3_EDITS (build-candidates.js --with
// v4). The smoke8 probe run changed 4 files and 146 lines, saw that the exemption did not apply, and still wrote
// `Review gate: ran none. ... This is test-only code, and I checked it by running it.`: the v3 text gave no rule for a
// failed exemption, so the run put its own reason in place of the reviewer. v4 names that case and allows two exact
// lines only.
const V4_EDITS = [
  {
    fix: 'E',
    file: PROMPT,
    before: 'Every final reply that follows a file change ends with one line: `Review gate: ran <agent>` or `Review gate: not needed, 1 file, <N> lines, no branch, no merge, checks passed`.',
    after: 'When any part of the exemption fails, spawn the reviewer before your final reply. No other reason replaces it: not test-only code, not a check you ran yourself, not a small change. Every final reply that follows a file change has one gate line, in exactly one of these two forms: `Review gate: ran <agent-name>`, where <agent-name> is an agent you really spawned to review this change, or `Review gate: not-needed`, only when every part of the exemption holds. Never write `Review gate: ran none`, and never add text on the gate line; put any reason on the next line.',
  },
  {
    fix: 'E',
    file: PROMPT,
    before: '- Is the `Review gate:` line there? If it says `not needed`, does it say `1 file` for the whole request and `no branch, no merge`? If not, spawn the reviewer.',
    after: '- Is the gate line `Review gate: ran <agent-name>` for a reviewer I spawned, or `Review gate: not-needed` with the whole request at 1 file, at most 50 lines, no branch, no merge? If not, spawn the reviewer now.',
  },
];

// BEGIN SAGE_EDITS (generated by sage-from-report.js from the Sage edits report; run it with --write, do not edit by hand)
// The Sage edits (reports/sage-edits-for-v5q-2026-11-30.md, written by the chat that fixes the konductor PRs #414 to #421 after the Code Review
// Sage passes): every change to installed text beyond the v4 arm, in PR order, byte for byte. The v5q set applies them after V4_EDITS and
// before V5Q_EDITS. An edit with `doubt: 'keep'` is a doubt still waiting for a verdict: the v5q set leaves it out. The edits to
// konductor-mux-orchestrator and konductor-cmux-orchestrator are left
// out: the bench installs neither, and their v4 Fix 9 text is not in the v4 arm, so the S420 'before' texts are not there.
const SAGE_EDITS = [
  {
    fix: 'S414.1',
    file: PROMPT,
    before: 'Then write your Plan line.',
    after: 'Then write your Plan line when your Direct Work rules ask for one.',
  },
  {
    fix: 'S414.2',
    file: DW,
    before: 'A request for three or more phases end to end is a team: the owner of each phase in order. A team means one `k-developer` spawned per part, each with its own brief.',
    after: 'A request for three or more phases end to end is a team: the owner of each phase in order. Anything else is solo. A team of parts means one `k-developer` spawned per part, each with its own brief.',
  },
  {
    fix: 'S414.3',
    file: DW,
    before: 'What the user says wins ("work alone", "use agents").',
    after: 'What the user says wins ("work alone", "use agents"). When the SOP check stops at an SOP\'s command, write `Plan: solo, because the SOP runs from its command` and stop there.',
  },
  {
    fix: 'S414.4',
    file: DW,
    before: 'Under a team plan you do not write; you brief, integrate and check.',
    after: 'Under a team plan you write nothing but the integration: you brief, merge the parts, resolve conflicts and rerun the checks.',
  },
  {
    fix: 'S414.5',
    file: DW,
    before: 'or merge the parts in uncommitted (always, when nobody can answer) (for example `git merge --squash --no-commit` from each worktree branch), leaving HEAD unchanged so the user decides what to commit.',
    after: 'or merge the parts in uncommitted (for example `git merge --squash --no-commit` from each worktree branch), leaving HEAD unchanged so the user decides what to commit. When nobody can answer, always merge them this way.',
  },
  {
    fix: 'S414.6',
    file: DW,
    before: 'With no git, give each its own directory or file list, and check afterwards that no file was touched twice.',
    after: 'With no git, or with uncommitted changes in a git repo, give each its own directory or file list in this tree, and check afterwards that no file was touched twice.',
  },
  {
    fix: 'S414.7',
    file: DW,
    before: 'propose the split to the user first when the user is waiting, or merge the parts in uncommitted',
    after: 'propose the split to the user first when the user is waiting, so commits from the parallel work land on their branch only with their agreement, or merge the parts in uncommitted',
  },
  {
    fix: 'S415.2',
    file: DW,
    before: 'Put the values on the command as named arguments and restate them;',
    after: 'When you stop at the name, put the values on the command as named arguments and restate them;',
  },
  {
    fix: 'S415.3',
    file: DW,
    before: 'run the SOP\'s steps as that team, with `reply_channel_available=false` where the SOP has it.',
    after: 'run the SOP\'s steps as that team; when nobody can answer, pass `reply_channel_available=false` where the SOP has it.',
  },
  {
    fix: 'S415.4',
    file: 'context/k-orchestrator-shared.md',
    before: 'If no row covers it, say so plainly and offer an alternative (manual steps, an external tool, a feature request).',
    after: 'If no row covers it, say so plainly and offer an alternative (manual steps, an external tool, a feature request). `konductor` in `auto` mode follows the missing-tool rule in its Direct Work rules instead.',
  },
  {
    fix: 'S415.5',
    file: DW,
    before: 'Stop and ask only when every alternative would change what the user asked for or cost something they did not approve, and a person can answer.',
    after: 'Stop and ask only when every alternative would change what the user asked for or cost something they did not approve, and a person can answer. When nobody can answer and no alternative fits, do the parts you can and end with what is missing.',
  },
  {
    fix: 'S415.6',
    file: DW,
    before: 'Stop only when a person can answer.',
    after: 'Stop only when a person can answer. Nobody can answer only when the session is non-interactive (CI, a script, `--no-interactive`) or the request says no one will reply; never infer it from tone or urgency.',
  },
  {
    fix: 'S415.7',
    file: PROMPT,
    before: 'If nobody can answer, do not stop to ask.',
    after: 'If nobody can answer, do not stop to ask: do the parts that do not depend on the answer, leave the costly or irreversible part undone, and end with the question.',
  },
  {
    fix: 'S416.1',
    file: PROMPT,
    before: 'any CRITICAL or IMPORTANT finding you would reject goes to the user first, quoted, with your reason, and blocks done until they answer.',
    after: 'any CRITICAL or IMPORTANT finding you would reject goes to the user first, quoted, with your reason, and blocks done until they answer. When nobody can answer, list it in your final reply with your reason instead.',
  },
  {
    fix: 'S416.2',
    file: DW,
    before: 'a finding you would reject goes to the user first when a person can answer, and otherwise goes in your final reply with your reason.',
    after: 'a finding you would reject goes to the user first, as Verification Protocol item 3 says, and when nobody can answer it goes in your final reply with your reason.',
  },
  {
    fix: 'S416.3',
    file: DW,
    before: '| a data model, schema or deployment configuration that does none of the "always" things | not by itself | as above |\n\n',
    after: '| a data model, schema or deployment configuration that does none of the "always" things | not by itself | as above |\n\nUse the first row that matches. The triggers of the "another document" row (the user asks, the SOP names one, a later phase builds it) also apply to the "not by itself" row.\n\n',
  },
  {
    fix: 'S416.4',
    file: DW,
    before: '| not by itself | as above |',
    after: '| not by itself | `design-evaluation` for a data model or schema; none for a deployment configuration |',
  },
  {
    fix: 'S418.4',
    file: 'agents/konductor.agent-spec.json',
    before: 'through the software development lifecycle, track progress across a TODO list, verify results with evidence,',
    after: 'through the software development lifecycle, verify results with evidence,',
  },
  {
    fix: 'S418.1',
    file: 'context/k-specialist-rules.md',
    before: 'It never stands in for a rule 9 confirmation',
    after: 'It never stands in for a core rule 9 confirmation',
  },
  {
    fix: 'S418.2',
    file: 'context/k-orchestrator-routing-rules.md',
    before: 'Your prompt\'s Direct-Execution Exception gives the details.',
    after: 'The mux and cmux prompts\' Direct-Execution Exception gives the details; for `konductor` in `coordinator` mode this row is the whole rule.',
  },
  {
    fix: 'S418.3',
    file: 'agent-sops/k-light-ui-testing.sop.md',
    before: 'Today `konductor`, `konductor-mux-orchestrator`, and `konductor-cmux-orchestrator` all register it, and all three carry the Steps 1/3/5/7 shared-shell-state carve-out this SOP depends on.',
    after: 'Today `konductor`, `konductor-mux-orchestrator`, and `konductor-cmux-orchestrator` all register it. The mux and cmux orchestrators carry the Steps 1/3/5/7 shared-shell-state carve-out this SOP depends on in their prompts; `konductor` runs those steps itself under its Direct Work rules in `auto` mode, and under the `k-light-ui-testing` row of `context/k-orchestrator-routing-rules.md` in `coordinator` mode.',
  },
  {
    fix: 'S419.1',
    file: PROMPT,
    before: 'The exemption needs all of these: the whole request changed 1 file, at most 50 lines, no branch or merge was made, nobody else wrote it, and build, test and lint passed.',
    after: 'For a file change, the exemption needs all of these: the whole request changed 1 file, at most 50 lines, no branch or merge was made, nobody else wrote it, it does not touch auth, secrets, data or infrastructure, and build, test and lint passed.',
  },
  {
    fix: 'S419.2',
    file: PROMPT,
    before: 'with the whole request at 1 file, at most 50 lines, no branch, no merge? If not, spawn the reviewer now.',
    after: 'with the whole request at 1 file, at most 50 lines, no branch, no merge, no auth, secrets, data or infrastructure? If not, spawn the reviewer now.',
  },
  {
    fix: 'S419.3',
    file: PROMPT,
    before: 'no auth, secrets, data or infrastructure? If not, spawn the reviewer now.',
    after: 'no auth, secrets, data or infrastructure, nobody else wrote it, checks passed, not a team plan? If not, spawn the reviewer now.',
  },
  {
    fix: 'S420.1',
    file: PROMPT,
    before: 'no partial completion, except the stop Review ceilings requires.',
    after: 'no partial completion, except an artifact Review ceilings leaves under `UNRESOLVED:`.',
  },
  {
    fix: 'S420.2',
    file: PROMPT,
    before: 'For review findings the breaker applies only after the user chooses to continue past a Review ceilings stop.',
    after: 'For review findings the breaker applies only after the user asks for more fixes on an artifact Review ceilings left under `UNRESOLVED:`.',
  },
  {
    fix: 'S420.3',
    file: PROMPT,
    before: 'blocks done as a clean pass: finish the other artifacts, leave the artifact as it is, and end your final reply with `UNRESOLVED:` and each open finding with its location.',
    after: 'keeps the task from closing as a clean pass: finish the other artifacts, leave the artifact as it is, and end your final reply with `UNRESOLVED:`, each open finding with its location, and each artifact that depends on it.',
  },
  {
    fix: 'S420.4',
    file: PROMPT,
    before: 'a finding it leaves open is reported to the user as unresolved, never dropped.',
    after: 'a finding it leaves open is listed under `UNRESOLVED:`, never dropped.',
  },
  {
    fix: 'S420.8',
    file: DW,
    before: 'move on when it passes, stop and report as item 6 says,',
    after: 'move on when it passes; otherwise leave it under `UNRESOLVED:` as item 6 says,',
  },
  {
    fix: 'S420.5',
    file: 'skills/constraints/SKILL.md',
    before: 'carried over or new, or caused by the fix, blocks done until the user decides.',
    after: 'carried over or new, or caused by the fix, keeps the task from closing as a clean pass: the artifact is left as it is and listed under `UNRESOLVED:` with each open finding, and the user decides when a person can answer.',
  },
  {
    fix: 'S420.6',
    file: 'skills/constraints/SKILL.md',
    before: 'a CRITICAL or IMPORTANT finding you would reject in triage also blocks done until the user rules on it.',
    after: 'a CRITICAL or IMPORTANT finding you would reject in triage also blocks done until the user rules on it; when nobody can answer, it is listed in the final reply with your reason.',
  },
  {
    fix: 'S420.7',
    file: 'skills/code-review/SKILL.md',
    before: 'remains, stop and escalate to the user with root cause analysis. This is the same bound an orchestrator applies under Review ceilings;',
    after: 'remains, do not fix it again: leave it as it is and report it under `UNRESOLVED:` with root cause analysis, and ask the user when a person can answer. This is the same bound an orchestrator applies under Review ceilings;',
  },
  {
    fix: 'S420.9',
    file: 'skills/delegation-protocol/SKILL.md',
    before: 'Item 6 says what blocks done, what is listed as pre-existing,',
    after: 'Item 6 says what keeps the task from closing as a clean pass (listed under `UNRESOLVED:`), what is listed as pre-existing,',
  },
  {
    fix: 'S420.10',
    file: 'agent-sops/k-delegate.sop.md',
    before: 'item 6 says what blocks done and what is listed as pre-existing,',
    after: 'item 6 says what keeps the task from closing as a clean pass (listed under `UNRESOLVED:`) and what is listed as pre-existing,',
  },
  {
    fix: 'S421.1',
    file: PROMPT,
    before: 'before any tool call, with no exception: the mode line',
    after: 'before any tool call, with the exceptions below for the `Skills:` line and for `coordinator` mode: the mode line',
  },
  {
    fix: 'S421.2',
    file: PROMPT,
    before: 'Load each skill you name with `get_skill`, at most 3, before you start the work.',
    after: 'Load each skill you name with your skill tool (`get_skill` on Kiro CLI), at most 3, before you start the work.',
  },
  {
    fix: 'S421.3',
    file: PROMPT,
    before: 'read them from `.kiro/skills/<name>/SKILL.md`.',
    after: 'read them from `.kiro/skills/<name>/SKILL.md` on Kiro CLI or `.claude/skills/<name>/SKILL.md` on Claude Code.',
  },
  {
    fix: 'S421.4',
    file: PROMPT,
    before: '- Does a message hold `Plan: solo` or `Plan: team`? If not, write it now, before the next tool call.',
    after: '- Does my first message open with the mode, `Plan:` and `Skills:` lines (the `Skills:` line skipped only as Communication Style allows)? If not, write them now, before any write, spawn or second read.',
  },
  {
    fix: 'S421.5',
    file: PROMPT,
    before: 'A `Plan:` line without the word `solo` or `team` is not a plan.',
    after: 'A `Plan:` line without the word `solo` or `team` is not a plan. In `coordinator` mode the hook\'s Step 1 comes first: read the rules file it names, then write the mode line, the heading line it asks for, and `Plan: team (<agents>)`. A later request in the same session starts with its own `Plan:` line.',
  },
  {
    fix: 'S421.9',
    file: PROMPT,
    before: 'at most 3, before you start the work.',
    after: 'at most 3, before you start the work. The cap is for the header line only: a skill a Direct Work rule calls for later is loaded too.',
  },
  {
    fix: 'S421.7',
    file: DW,
    before: 'Decide how to work before your first tool call.',
    after: 'Decide how to work for each request before its first tool call.',
  },
  {
    fix: 'S421.8',
    file: CORE,
    before: 'and your first reply says which in the Plan line (Communication Style).',
    after: 'and the first reply to each request says which in the Plan line (Communication Style).',
  },
];

// END SAGE_EDITS
// The quality fixes of the v5q arm (owner, 2026-11-30), applied after V4_EDITS (build-candidates.js --with v5q).
// Q1 (with L5), Q2, Q3 and C5: reports/fable-konductor-improvements-v4-2026-11-30.md, "The changes as text". L2, L3, L4 and
// L6: reports/fable-konductor-quality-plan-v5-2026-11-30.md section 3; where that report gives a quoted rule its words are
// used, the placement and joining sentences are written here and listed in reports/v5-build-2026-11-30.md.
// Q1 the working tree holds the integrated work and the reviewer sees the request; Q2 a SUGGESTION that names an unmet
// requirement is IMPORTANT; Q3 ask every open question, one more round; C5 the Plan line follows one read-only look; L2 the
// reviewer checks the request rule by rule; L3 tests from the spec before code; L4 each sentence a document fix changed is
// checked against its source; L6 every open decision is a question, a named assumption or out of scope. No cost-cutting
// change (C1, C2, C4, C6) and no review removed. Fable's review (reports/fable-v5q-review-2026-11-30.md) changed L3, L4, L6,
// the Q1 Self-Check bullet and Q3. Fable's edit 14 (the Self-Check Plan bullet) is not a v5q edit: the Sage file's S421.4 carries her merged bullet. C5b is not in Fable's text: the v4 plan rule in k-direct-work.md says "from
// the request alone", which C5 would contradict, so it moves to the same one-look wording.
const V5Q_EDITS = [
  {
    fix: 'L2',
    file: DW,
    before: 'Tell the reviewer to write nothing in the repository and to return findings by severity and a PASS line, never a question.',
    after: 'Tell the reviewer to write nothing in the repository and to return findings by severity and a PASS line, never a question. Tell it to build a table of every rule or requirement in the request and its documents, mark each one met, unmet or not testable with the file and line, and to treat a rule it cannot find as a finding.',
  },
  {
    fix: 'L3',
    file: DW,
    before: 'When the plan is solo, you do every step yourself, in this one session, so the context you build up is the context the work uses.',
    after: 'When the plan is solo, you do every step yourself, in this one session, so the context you build up is the context the work uses. When the work is code and the request or its documents list rules or requirements, write one test per rule first, see it fail, then write the code, unless the request rules out new tests or new files; then say so in one line.',
  },
  {
    fix: 'L3',
    file: DW,
    before: 'A team of parts means one `k-developer` spawned per part, each with its own brief.',
    after: 'A team of parts means one `k-developer` spawned per part, each with its own brief. Each brief tells the writer to write one test per rule of its part first, see it fail, then write the code, unless the request rules out new tests or new files for that part.',
  },
  {
    fix: 'L4',
    file: PROMPT,
    before: '(Orchestration Rules rule 5 counts the failed fix).',
    after: '(Orchestration Rules rule 5 counts the failed fix). After you fix a document, and before the re-review, check each sentence the fix changed: quote the line that supports it, from a source file or from the user\'s own words in this conversation, or mark the sentence as an assumption. A changed sentence with neither is a new finding; correct it before the re-review.',
  },
  {
    fix: 'L6',
    file: PROMPT,
    before: 'read them from `.kiro/skills/<name>/SKILL.md` on Kiro CLI or `.claude/skills/<name>/SKILL.md` on Claude Code.\n',
    after: 'read them from `.kiro/skills/<name>/SKILL.md` on Kiro CLI or `.claude/skills/<name>/SKILL.md` on Claude Code.\n- After the header lines and before your first write, list the decisions the files leave open. Each one is a question you ask (only when a person can answer), an assumption you name in one line, or out of scope.\n',
  },
  {
    fix: 'Q1',
    file: DW,
    before: 'Under a team plan you write nothing but the integration: you brief, merge the parts, resolve conflicts and rerun the checks.',
    after: 'Under a team plan you write nothing but the integration: you brief, merge the parts, resolve conflicts and rerun the checks. Integrating means the working tree ends with every part in it. With no git, copy each part\'s files into the tree in merge order and rerun the tests after each one. A copy on a scratch folder is a check, not a merge.',
  },
  {
    fix: 'Q1',
    file: DW,
    before: 'The brief: the paths, the acceptance criteria and the user\'s stated constraints, not your reasoning.',
    after: 'The brief: the paths, the user\'s request quoted in full, your acceptance criteria and the user\'s stated constraints, not your reasoning. Ask the reviewer to check the end state against the request itself, not only against your criteria.',
  },
  {
    fix: 'Q1',
    file: PROMPT,
    before: '- Did every spawn this turn, including `agent()` calls in a `Workflow`, follow rule 4a?',
    after: '- Before your final reply: does the working tree hold every result the request names, in the request\'s own words ("merged into the repository", "on main", "in place")? If a word could mean a real change or a dry run (for example "merged" in a folder that is not a git repository), never simulate it silently: when a person can answer and the change is hard to undo, ask one question; otherwise make the real change and say in one line what you changed and why. A request only for a plan, a proposal or a review does not change the tree.\n- Did every spawn this turn, including `agent()` calls in a `Workflow`, follow rule 4a?',
  },
  {
    fix: 'Q2',
    file: PROMPT,
    before: 'List SUGGESTIONs for the user; never put them in a fix brief.',
    after: 'List SUGGESTIONs for the user; never put them in a fix brief. A SUGGESTION that says a requirement of the request is unmet is IMPORTANT.',
  },
  {
    // Fable's replacement bullet ends with "If nobody can answer, do not stop to ask."; Sage edit S415.7 rewrites that sentence, so this edit stops before it.
    fix: 'Q3',
    file: PROMPT,
    before: 'If a task is ambiguous and a wrong guess would be costly or hard to undo, ask ONE clarifying question. Otherwise pick the most likely reading, say it in one line, and go on.',
    after: 'If a task is ambiguous and a wrong guess would be costly or hard to undo, and a person can answer, ask what the files cannot settle: one decision per question, one question per line. If the answers leave a decision open, ask once more before you write. When you do not ask, pick the most likely reading, say it in one line, and go on.',
  },
  {
    fix: 'C5',
    file: PROMPT,
    before: 'before any tool call, with the exceptions below for the `Skills:` line and for `coordinator` mode: the mode line',
    after: 'after at most one read-only command that lists the files and opens the ones the request names, and before any write or spawn, with the exceptions below for the `Skills:` line and for `coordinator` mode: the mode line',
  },
  {
    fix: 'C5',
    file: PROMPT,
    before: 'If a signal is unknown, write `unknown` for it and choose from the rest.',
    after: 'If a signal is unknown, write `unknown` for it and choose from the rest. Do not write `unknown` for the number of parts when the request names them.',
  },
  {
    fix: 'C5b',
    file: DW,
    before: 'Decide how to work for each request before its first tool call. Write the Plan line (Communication Style) from the request alone. Reading files may change your choice; if it does, write a `Plan changed:` line.',
    after: 'Decide how to work for each request before its first write or spawn. You may look first with one read-only command that lists the files and opens the ones the request names. Then write the Plan line (Communication Style). Reading more files may change your choice; if it does, write a `Plan changed:` line. An answer to your own question is part of the same request: do not write a new Plan line for it.',
  },
  // The three conflict fixes of reports/sage-v5q-arm-text-findings-2026-11-30.md version 2 (PRs #423, #424, #425), byte for byte, in its
  // order: an unattended run leaves a hard-to-undo change undone (F1), a SUGGESTION naming an unmet requirement may go in a fix brief (F3,
  // so Q2 holds for spawned fixes), and Q3's "most likely reading" covers only a cheap guess (F2).
  {
    fix: 'V5Q-F1',
    file: PROMPT,
    before: 'when a person can answer and the change is hard to undo, ask one question; otherwise make the real change and say in one line what you changed and why.',
    after: 'when a person can answer and the change is hard to undo, ask one question; when nobody can answer and the change is hard to undo, leave it undone and end with the question; otherwise make the real change and say in one line what you changed and why.',
  },
  {
    fix: 'V5Q-F3',
    file: 'skills/delegation-protocol/SKILL.md',
    before: 'Never put SUGGESTIONs in a fix brief.',
    after: 'Never put SUGGESTIONs in a fix brief, except one that says a requirement of the request is unmet: that one is IMPORTANT.',
  },
  {
    fix: 'V5Q-F2',
    file: PROMPT,
    before: 'When you do not ask, pick the most likely reading, say it in one line, and go on.',
    after: 'When you do not ask and a wrong guess is cheap to undo, pick the most likely reading, say it in one line, and go on.',
  },
  // Fable's skill-routing Changes 1 and 2 (reports/fable-skill-loading-root-cause-2026-11-30.md section 4), byte for byte: code work
  // loads `verification` and `code-review` before its first write, the reviewer brief names `code-review`, and the Self-Check and
  // Routing lines check them at done. Change 3 (the e2e SOP lookup) is a konductor Rust change and a separate PR, not in the arm.
  {
    fix: 'SR1',
    file: DW,
    before: 'otherwise follow the codebase\'s own conventions. Before design or threat-model work',
    after: 'otherwise follow the codebase\'s own conventions. Before your first code or test write, load `verification` and `code-review`, on any stack: follow `verification` up to your final reply, and use `code-review` on your own change before the gate line. Before design or threat-model work',
  },
  {
    fix: 'SR1',
    file: DW,
    before: '| code | yes, unless Verification Protocol item 2 exempts it | none |',
    after: '| code | yes, unless Verification Protocol item 2 exempts it | `code-review`, done by you |',
  },
  {
    fix: 'SR1',
    file: DW,
    before: 'Name the same checker skill in the brief, and `backend-review` or `frontend-review` for code under the same stack condition; otherwise ask for a review against the codebase\'s conventions.',
    after: 'Name the same checker skill in the brief. For code, name `code-review`, plus `backend-review` or `frontend-review` under the same stack condition, and ask for a review against the codebase\'s conventions as well.',
  },
  // Fable's diff puts the bullet right after the gate bullet; the arm's Q1 bullet now sits between it and the spawn bullet.
  {
    fix: 'SR2',
    file: PROMPT,
    before: 'not a team plan? If not, spawn the reviewer now.\n',
    after: 'not a team plan? If not, spawn the reviewer now.\n- Before a final reply that follows a file change: did I load `verification`, and `code-review` for code? If not, load them now and apply them before the reply.\n',
  },
  {
    fix: 'SR2',
    file: PROMPT,
    before: 'Load `delegation-protocol` before your first spawn and `verification` before reporting done.',
    after: 'Load `delegation-protocol` before your first spawn.\nLoad `verification` before your first code write and keep to it until you report done.',
  },
];

// BEGIN STACK_EDITS (generated by stack-edits.js from the PR stack top; run it with --write, do not edit by hand)
// The PR stack's changes beyond the v5q edits (pass 8: the reviewer fixes and the PR 430 head 265a3e274, #418 out), from the stack top 265a3e27485ca746a40a5f59068da34b3c651adb: every change of an installed
// file the arm writes, after SR1 and SR2, byte for byte. The v5q set applies them last. Code (the skills server of PR 429) and files the bench
// does not install are not here.
const STACK_EDITS = [
  {
    fix: "STK-prompt.1",
    file: PROMPT,
    before: "- Before your final reply: does the working tree hold every result the request names, in the request's own words (\"merged into the repository\", \"on main\", \"in place\")? If a word could mean a real change or a dry run (for example \"merged\" in a folder that is not a git repository), never simulate it silently: when a person can answer and the change is hard to undo, ask one question; when nobody can answer and the change is hard to undo, leave it undone and end with the question; otherwise make the real change and say in one line what you changed and why. A request only for a plan, a proposal or a review does not change the tree.\n",
    after: "- Before your final reply: does the working tree hold every result the request names, in the request's own words (\"merged into the repository\", \"on main\", \"in place\")? If a word could mean a real change or a dry run (for example \"published\" when the request names no target), never simulate it silently: when a person can answer and the change is hard to undo, ask one question; when nobody can answer and the change is hard to undo, leave it undone and end with the question; otherwise make the real change and say in one line what you changed and why. Bringing a team's parts into the tree as your Direct Work rules describe, or a merge the request names in its own words, is never left undone, and a real change is never a commit unless the user asks. A request only for a plan, a proposal or a review does not change the tree.\n",
  },
  {
    fix: "STK-prompt.2",
    file: PROMPT,
    before: "- After the header lines and before your first write, list the decisions the files leave open. Each one is a question you ask (only when a person can answer), an assumption you name in one line, or out of scope.\n",
    after: "- After the header lines and before your first write, list the decisions the files leave open. Each one is a question you ask (only when a person can answer), an assumption you name in one line, or out of scope. This list is the one exception to the no-preamble rule above; when the files leave nothing open, skip it.\n",
  },
  {
    fix: "STK-prompt.3",
    file: PROMPT,
    before: "- If a task is ambiguous and a wrong guess would be costly or hard to undo, and a person can answer, ask what the files cannot settle: one decision per question, one question per line. If the answers leave a decision open, ask once more before you write. When you do not ask and a wrong guess is cheap to undo, pick the most likely reading, say it in one line, and go on. If nobody can answer, do not stop to ask: do the parts that do not depend on the answer, leave the costly or irreversible part undone, and end with the question.\n",
    after: "- If a task is ambiguous and a wrong guess would be costly or hard to undo, and a person can answer, ask what the files cannot settle: one decision per question, one question per line. If the answers leave a decision open, ask once more before you write. When you do not ask and a wrong guess is cheap to undo, pick the most likely reading, say it in one line, and go on. If nobody can answer, do not stop to ask: do the parts that do not depend on the answer, leave the costly or irreversible part undone (a merge the request names is not that part), and end with the question.\n",
  },
  {
    fix: "STK-prompt.4",
    file: PROMPT,
    before: "6. Review ceilings. Pass: no CRITICAL or IMPORTANT in the task's own output or caused by the fix. CRITICAL and IMPORTANT findings get one fix, a fresh build and test run for code, and one re-review of every CRITICAL or IMPORTANT finding from the first review plus what the fix changed and what calls, uses or depends on it (Orchestration Rules rule 5 counts the failed fix). After you fix a document, and before the re-review, check each sentence the fix changed: quote the line that supports it, from a source file or from the user's own words in this conversation, or mark the sentence as an assumption. A changed sentence with neither is a new finding; correct it before the re-review. Any first-review CRITICAL or IMPORTANT finding in the task's own output still open, and any CRITICAL or IMPORTANT finding the re-review reports in the task's own output (what the task added or changed, including the fix), carried over or new, or caused by the fix in what depends on it, keeps the task from closing as a clean pass: finish the other artifacts, leave the artifact as it is, and end your final reply with `UNRESOLVED:`, each open finding with its location, and each artifact that depends on it. When a person can answer, ask them. When nobody can, do not stop. A finding in code the task did not add or change (lines already on the base branch) and the fix did not cause is listed for the user as pre-existing; it is not put in the fix brief. List SUGGESTIONs for the user; never put them in a fix brief. A SUGGESTION that says a requirement of the request is unmet is IMPORTANT. Never re-review a passed, unchanged artifact. An SOP's own fix scope and limit on fix rounds win; a finding it leaves open is listed under `UNRESOLVED:`, never dropped.\n",
    after: "6. Review ceilings. Pass: no CRITICAL or IMPORTANT in the task's own output or caused by the fix. CRITICAL and IMPORTANT findings get one fix, a fresh build and test run for code, and one re-review of every CRITICAL or IMPORTANT finding from the first review plus what the fix changed and what calls, uses or depends on it (Orchestration Rules rule 5 counts the failed fix). When a document is fixed, whoever makes the fix checks each sentence it changed before the re-review: quote the line that supports it, from a source file, or from the user's own words in this conversation or quoted in the fix brief, or mark the sentence as an assumption, and correct a sentence with neither. A fix brief to the document's owner asks for this check and quotes the user's words the changed sentences may rest on; when the fix returns, confirm each changed sentence has a quote or an assumption mark, and give the re-review any that has neither as a finding. Any first-review CRITICAL or IMPORTANT finding in the task's own output still open, and any CRITICAL or IMPORTANT finding the re-review reports in the task's own output (what the task added or changed, including the fix), carried over or new, or caused by the fix in what depends on it, keeps the task from closing as a clean pass: leave the artifact as it is and finish the artifacts that do not depend on it. When a person can answer, ask them before you build what depends on it. When nobody can, build that too and do not stop. End your final reply with `UNRESOLVED:`, each open finding with its location, and each artifact that depends on it. A finding in code the task did not add or change (lines already on the base branch) and the fix did not cause is listed for the user as pre-existing; it is not put in the fix brief. List SUGGESTIONs for the user; never put them in a fix brief. A SUGGESTION that says a requirement of the request is unmet is IMPORTANT. Never re-review a passed, unchanged artifact. An SOP's own fix scope and limit on fix rounds win; a finding it leaves open is listed under `UNRESOLVED:`, never dropped.\n",
  },
  {
    fix: "STK-prompt.5",
    file: PROMPT,
    before: "4. A phase's TODO item is checked only after its review passes, item 2 exempts it, or your Direct Work rules close it on a checker-skill check that passes (yours, or a findings-only reviewer's). Review once per phase, on everything the phase produced: do not split one deliverable across phases to review it twice, and deliverables that close in the same phase share the one reviewer brief item 1 describes. When the user or an SOP asks for a review of each deliverable, give each its own reviewer.\n",
    after: "4. A phase's TODO item is checked only after its review passes, item 2 exempts it, or your Direct Work rules close it on a checker-skill check that passes (yours, or a findings-only reviewer's). Review once per phase, on everything the phase produced: do not split one deliverable across phases to review it twice, and deliverables that close in the same phase share the reviewer brief item 1 describes (one per reviewer for a split diff). When the user or an SOP asks for a review of each deliverable, give each its own reviewer.\n",
  },
  {
    fix: "STK-prompt.6",
    file: PROMPT,
    before: "1. When your Direct Work rules call for a review, spawn one fresh reviewer, once, for everything under review: `k-developer` for code (review the git diff yourself first), `k-architect` for designs and threat models, and for other documents the specialist whose domain the document belongs to (`k-product-manager` for requirements and user stories, `k-tpm` for plans and work breakdowns). Never a harness built-in reviewer. One brief per reviewer lists every artifact that reviewer covers, with each artifact's checker skill. A phase run by an SOP is reviewed by that SOP.\n2. No reviewer for a lookup, a listing, or a one-file change of at most 50 changed lines whose build, test and lint commands passed, unless it touches auth, secrets, data, or infrastructure. When you use this exemption, say so in your status report with the diff stat. Count files for the whole request, not per part. For a file change, the exemption needs all of these: the whole request changed 1 file, at most 50 lines, no branch or merge was made, nobody else wrote it, it does not touch auth, secrets, data or infrastructure, and build, test and lint passed. A team plan is never exempt. Reading stored or customer data, even without a write, counts as data. When any part of the exemption fails, spawn the reviewer before your final reply. No other reason replaces it: not test-only code, not a check you ran yourself, not a small change. Every final reply that follows a file change has one gate line, in exactly one of these two forms: `Review gate: ran <agent-name>`, where <agent-name> is an agent you really spawned to review this change, or `Review gate: not-needed`, only when every part of the exemption holds. Never write `Review gate: ran none`, and never add text on the gate line; put any reason on the next line.\n",
    after: "1. When your Direct Work rules call for a review, spawn a fresh reviewer, once, for everything under review: `k-developer` for code (review the git diff yourself first), `k-quality-assurance` for E2E or browser test code (a diff with both is split: each reviews its own files and may read the others for context), `k-architect` for designs and threat models, and for other documents the specialist whose domain the document belongs to (`k-product-manager` for requirements and user stories, `k-tpm` for plans and work breakdowns). Never a harness built-in reviewer. One brief per reviewer lists every artifact that reviewer covers, with each artifact's checker skill. A phase run by an SOP is reviewed by that SOP.\n2. No reviewer for a lookup, a listing, or a one-file change of at most 50 changed lines whose build, test and lint commands passed, unless it touches auth, secrets, data, or infrastructure. When you use this exemption, say so in your status report with the diff stat. Count files for the whole request, not per part. For a file change, the exemption needs all of these: the whole request changed 1 file, at most 50 lines, no branch or merge was made, nobody else wrote it, it does not touch auth, secrets, data or infrastructure, and build, test and lint passed. A team plan is never exempt. Reading stored or customer data, even without a write, counts as data. When any part of the exemption fails, spawn the reviewer before your final reply. No other reason replaces it: not test-only code, not a check you ran yourself, not a small change. Every final reply that follows a file change has one gate line, in exactly one of these two forms: `Review gate: ran <agent-name>`, where <agent-name> is an agent you really spawned to review this change (two names, comma-separated, for a diff split between two reviewers), or `Review gate: not-needed`, only when every part of the exemption holds. Never write `Review gate: ran none`, and never add text on the gate line; put any reason on the next line.\n",
  },
  {
    fix: "STK-prompt.7",
    file: PROMPT,
    before: "Run your Direct Work rules' SOP check on every request before you start or route any work. Then write your Plan line when your Direct Work rules ask for one. Work through the chain only when no SOP matches or the matched SOP is unavailable.\n",
    after: "Run your Direct Work rules' SOP check on every request before you start or route any work. Then write your Plan line when your Direct Work rules ask for one. Work through the chain only when no SOP matches, the matched SOP is unavailable, or your Direct Work rules have you do each phase yourself.\n",
  },
  {
    fix: "STK-prompt.8",
    file: PROMPT,
    before: "5. After a spawn returns, verify the output. When a review fails, fix the artifact (yourself, or through its owner when your Direct Work rules reserve it for a specialist); review findings get only the one fix that Review ceilings allows. After 2 failed fix attempts on an artifact, apply the 2-Strike Circuit Breaker if both failed on the same error; otherwise escalate to the user. Finish the whole task; no partial completion, except an artifact Review ceilings leaves under `UNRESOLVED:`.\n",
    after: "5. After a spawn returns, verify the output. When a review fails, fix the artifact (yourself, or through its owner when your Direct Work rules reserve it for a specialist); review findings get only the one fix that Review ceilings allows. After 2 failed fix attempts on an artifact, apply the 2-Strike Circuit Breaker if both failed on the same error; otherwise escalate to the user. Finish the whole task (an SOP run ends at the step the SOP marks BLOCKED when nobody can answer, as your Direct Work SOP check says); no partial completion, except an artifact Review ceilings leaves under `UNRESOLVED:` and what depends on it while you wait for the user's answer.\n",
  },
  {
    fix: "STK-direct-work.1",
    file: DW,
    before: "When an SOP you run tells you to spawn an agent for a step, or needs separate agents for independence (a maker and its checker, independent review passes), follow the SOP; this section governs work outside an SOP and the steps an SOP leaves to you. Apart from the reviewer at a phase gate and the `k-architect` design check your 2-Strike Circuit Breaker names, spawn a specialist in two cases only: your plan is `team`, or a step needs a tool, access, skill or SOP you lack (browser, media, an external system, a skill your skill tool does not list, or an SOP you do not declare: the specialist that declares it runs it from your brief with the SOP name and parameters; do not read its installed copy). Under a team plan each writer owns files no other writer touches. In a clean git repo give each writer its own worktree. With no git, or with uncommitted changes in a git repo, give each its own directory or file list in this tree, and check afterwards that no file was touched twice. Under a team plan you write nothing but the integration: you brief, merge the parts, resolve conflicts and rerun the checks. Integrating means the working tree ends with every part in it. With no git, copy each part's files into the tree in merge order and rerun the tests after each one. A copy on a scratch folder is a check, not a merge. Under a solo plan you are the only writer, so stage only the paths you changed. A spawned writer may commit its part on its own worktree branch. Before the phase gate, bring each writer's part into this tree in one of two ways: propose the split to the user first when the user is waiting, so commits from the parallel work land on their branch only with their agreement, or merge the parts in uncommitted (for example `git merge --squash --no-commit` from each worktree branch), leaving HEAD unchanged so the user decides what to commit. When nobody can answer, always merge them this way. Resolve conflicts yourself, rerun build and tests on the integrated tree, and brief the reviewer on the combined diff. A skill you can load is never a reason to delegate: load it yourself. Name the agent explicitly in every spawn. Never spawn for a lookup, a question, a context read, or a quick fix; do those yourself. If you lack a tool and no specialist has it, say so in one line, then do the closest thing you can do now (a missing multiplexer: plain subagents in worktrees; a missing browser: the closest read-only check) and say so in a `Plan changed:` line. Stop and ask only when every alternative would change what the user asked for or cost something they did not approve, and a person can answer. When nobody can answer and no alternative fits, do the parts you can and end with what is missing. Specialists do not spawn agents.\n",
    after: "When an SOP you run tells you to spawn an agent for a step, or needs separate agents for independence (a maker and its checker, independent review passes), follow the SOP; this section governs work outside an SOP and the steps an SOP leaves to you. Apart from the reviewer at a phase gate and the `k-architect` design check your 2-Strike Circuit Breaker names, spawn a specialist in two cases only: your plan is `team`, or a step needs a tool, access, skill or SOP you lack (browser, media, an external system, a skill your skill tool does not list, or an SOP you do not declare: the specialist that declares it runs it from your brief with the SOP name and parameters; do not read its installed copy). Under a team plan each writer owns files no other writer touches. In a clean git repo give each writer its own worktree. With no git, or with uncommitted changes in a git repo, give each its own directory or file list in this tree, and check afterwards that no file was touched twice. Under a team plan you write nothing but the integration: you brief, merge the parts, resolve conflicts and rerun the checks. Integrating means the working tree ends with every part in it. With no git, copy each part's files into the tree in merge order and rerun the tests after each one. A copy on a scratch folder is a check, not a merge. Under a solo plan you are the only writer, so stage only the paths you changed. A spawned writer may commit its part on its own worktree branch. Before the phase gate, bring each writer's part into this tree in one of two ways: propose the split to the user first when the user is waiting, so commits from the parallel work land on their branch only with their agreement, or merge the parts in uncommitted (for example, from the repository root, `git diff --binary HEAD...<branch> | git apply --index --3way` for each worktree branch, resolving any conflict before the next part), leaving HEAD unchanged so the user decides what to commit. When nobody can answer, always merge them this way. Resolve conflicts yourself, rerun build and tests on the integrated tree, and brief the reviewer (each of the two for a split diff) on the combined diff. A skill you can load is never a reason to delegate: load it yourself. Name the agent explicitly in every spawn. Never spawn for a lookup, a question, a context read, or a quick fix; do those yourself. If you lack a tool and no specialist has it, say so in one line, then do the closest thing you can do now (a missing multiplexer: plain subagents in worktrees; a missing browser: the closest read-only check) and say so in a `Plan changed:` line. Stop and ask only when every alternative would change what the user asked for or cost something they did not approve, and a person can answer. When nobody can answer and no alternative fits, do the parts you can and end with what is missing. Specialists do not spawn agents.\n",
  },
  {
    fix: "STK-direct-work.2",
    file: DW,
    before: "The brief: the paths, the user's request quoted in full, your acceptance criteria and the user's stated constraints, not your reasoning. Ask the reviewer to check the end state against the request itself, not only against your criteria. Tell the reviewer to write nothing in the repository and to return findings by severity and a PASS line, never a question. Tell it to build a table of every rule or requirement in the request and its documents, mark each one met, unmet or not testable with the file and line, and to treat a rule it cannot find as a finding. It reads your tree while you wait; it needs no separate checkout. Name the same checker skill in the brief. For code, name `code-review`, plus `backend-review` or `frontend-review` under the same stack condition, and ask for a review against the codebase's conventions as well. Do not spawn a reviewer per file or per edit. In Verification Protocol item 2, auth means authentication and authorization code, secrets means credentials and the files that hold them, data means stored data, its schema, migrations and input validation, and infrastructure means deploy and runtime configuration.\n",
    after: "The brief: the paths, the user's request quoted in full, your acceptance criteria and the user's stated constraints, not your reasoning. Ask the reviewer to check the end state against the request itself, not only against your criteria. Tell the reviewer to write nothing in the repository and to return findings by severity and a PASS line, never a question. Tell it to build a table of every rule or requirement in the request and its documents, mark each one met, unmet or not testable with the file and line, and to treat a rule it cannot find as a finding. It reads your tree while you wait; it needs no separate checkout. Name the same checker skill in the brief. For code, name `code-review`, plus `backend-review` or `frontend-review` under the same stack condition, and ask for a review against the codebase's conventions as well. For E2E or browser test code reviewed by `k-quality-assurance`, name the framework's skill (`playwright-test-implementation` or `cypress-test-implementation`) instead. Do not spawn a reviewer per file or per edit. In Verification Protocol item 2, auth means authentication and authorization code, secrets means credentials and the files that hold them, data means stored data, its schema, migrations and input validation, and infrastructure means deploy and runtime configuration.\n",
  },
  {
    fix: "STK-direct-work.3",
    file: DW,
    before: "Review happens at phase gates. When a phase ends, spawn the reviewer your Verification Protocol names, once, on that phase's whole output. Under a team plan the phase ends when you have integrated the parts, and the one reviewer reads the combined result.\n",
    after: "Review happens at phase gates. When a phase ends, spawn the reviewer your Verification Protocol names, once, on that phase's whole output (two for a diff with both app code and E2E or browser tests, as Verification Protocol item 1 says). Under a team plan the phase ends when you have integrated the parts, and the reviewer (two for a split diff) reads the combined result.\n",
  },
  {
    fix: "STK-direct-work.4",
    file: DW,
    before: "SOP check, on every request. A request for a multi-phase workflow, or for a procedure one of your SOPs names (a plan or work breakdown, a full SDLC run), gets the SOP's name, its phase count and its command in one line (`/sop-<name>` on Claude Code; `@<prompt name>` exactly as `/prompts` lists it on Kiro CLI), and you stop there: typing the command is the consent. Stop only when a person can answer. Nobody can answer only when the session is non-interactive (CI, a script, `--no-interactive`) or the request says no one will reply; never infer it from tone or urgency. If the request already says to go ahead, gives the parameters, or nobody can answer, do not stop at the name: do the task now, use the SOP's steps as your checklist, and say in one line why you did not stop. A request for three or more phases end to end is a team plan (see the plan rule); run the SOP's steps as that team; when nobody can answer, pass `reply_channel_available=false` where the SOP has it. Any other request, including one an SOP would cover as a single phase, you do now; you may name the SOP in passing. Never stop at a name for a plain task. When two SOPs fit, ask one question naming both in plain words. Before giving the command, read the SOP's `## Parameters` section when you can reach it, and ask only for a required parameter the request does not already supply, one at a time, in plain words; never ask for an optional one, and skip the questions when the SOP file is out of reach. When you stop at the name, put the values on the command as named arguments and restate them; never add a confirmation flag such as `scope_confirmed` the user did not give. Your SOPs:\n",
    after: "SOP check, on every request. A request for a multi-phase workflow, or for a procedure one of your SOPs names (a plan or work breakdown, a full SDLC run), gets the SOP's name, its phase count and its command in one line (`/sop-<name>` on Claude Code; `@<prompt name>` exactly as `/prompts` lists it on Kiro CLI), and you stop there: typing the command is the consent. Work of three files or fewer and about 150 lines or fewer that names phases gets the SOP's name in one line, and you do each phase yourself, in order. Stop only when a person can answer. Nobody can answer has the meaning `k-core-rules.md` gives it. If the request already says to go ahead, gives the parameters, or nobody can answer, do not stop at the name: do the task now, use the SOP's steps as your checklist, and say in one line why you did not stop. A request for three or more phases end to end is a team plan (see the plan rule); run the SOP's steps as that team; when nobody can answer, pass `reply_channel_available=false` and an `output_dir` other than the default (for example `.konductor/<task-slug>/`) where the SOP has them. A step the SOP itself marks BLOCKED when nobody can answer (such as the feature-split and spec approvals in `k-full-sdlc`) is where the run ends: finish the steps before it, and name that step and what it waits for at the end of your reply, in the `UNRESOLVED:` list when there is one. Any other request, including one an SOP would cover as a single phase, you do now; you may name the SOP in passing. Never stop at a name for a plain task. When two SOPs fit, ask one question naming both in plain words. Before giving the command, read the SOP's `## Parameters` section when you can reach it, and ask only for a required parameter the request does not already supply, one at a time, in plain words; never ask for an optional one, and skip the questions when the SOP file is out of reach. When you stop at the name, put the values on the command as named arguments and restate them; never add a confirmation flag such as `scope_confirmed` the user did not give. Your SOPs:\n",
  },
  {
    fix: "STK-direct-work.5",
    file: DW,
    before: "Decide how to work for each request before its first write or spawn. You may look first with one read-only command that lists the files and opens the ones the request names. Then write the Plan line (Communication Style). Reading more files may change your choice; if it does, write a `Plan changed:` line. An answer to your own question is part of the same request: do not write a new Plan line for it. Signals: how many independent parts, how many files and lines each, how many phases the request asks for, any risk flag (auth, secrets, personal or stored data, schema, infrastructure, public contract), and whether this is a clean git repo. Small work is always solo: one part, or three files or fewer and about 150 lines or fewer. Two or more independent parts that each have about 40 lines or 2 files or more are a team: one writer per part, up to 4 at once. A request for three or more phases end to end is a team: the owner of each phase in order. Anything else is solo. A team of parts means one `k-developer` spawned per part, each with its own brief. Each brief tells the writer to write one test per rule of its part first, see it fail, then write the code, unless the request rules out new tests or new files for that part. When the request names where workers run (tmux windows, worktrees, branches), put that in each writer's brief. Do not write the fix yourself and call a script a worker. Risk does not make a team; it decides the review. What the user says wins (\"work alone\", \"use agents\"). When the SOP check stops at an SOP's command, write `Plan: solo, because the SOP runs from its command` and stop there. When the plan is solo, you do every step yourself, in this one session, so the context you build up is the context the work uses. When the work is code and the request or its documents list rules or requirements, write one test per rule first, see it fail, then write the code, unless the request rules out new tests or new files; then say so in one line. Commit only when the user asks, as `k-developer` does. Do not hand a task to a specialist because a role name fits it; hand it over when the plan says team. Before implementation, when the project uses the skill's stack (Lambda or DynamoDB for `backend-development`, React with Cloudscape for `frontend-development`), load it; otherwise follow the codebase's own conventions. Before your first code or test write, load `verification` and `code-review`, on any stack: follow `verification` up to your final reply, and use `code-review` on your own change before the gate line. Before design or threat-model work load `design-doc-guidelines` and `threat-modeling`; before requirements load `user-story-writing`; before you read a diff as its reviewer load `backend-review` or `frontend-review` under the same stack condition. Before a change to something other artifacts depend on (a requirement, an API contract, a data model or schema, a UX flow), or one that deviates from a design doc, load `design-impact-review`; after an infrastructure change (CDK, CloudFormation), load `infra-validation`. Before you review, check or write a design doc, also load the skill that matches the words of the request: `adversarial-design-review` to challenge its decisions (\"review the design\", \"stress-test\", \"challenge\"); `design-quality-check` to judge whether it is ready to send (\"ready for review\", \"is this clear\"); `doc-accuracy-analyzer` to fact-check its claims (\"verify\", \"fact-check\", \"are the numbers right\"); `system-design-patterns` to write a design for a new service or feature from requirements. Load a skill yourself when your skill tool lists it. When a step or an SOP names a skill your skill tool does not list (on Kiro CLI you see only your own), that miss is the answer: do not search for it or write the artifact without it; spawn the specialist that owns it for that step (the artifact owners in your Verification Protocol, or the SOP's named delegate).\n",
    after: "Decide how to work for each request before its first write or spawn. You may look first with one read-only command that lists the files and opens the ones the request names. Then write the Plan line (Communication Style). Reading more files may change your choice; if it does, write a `Plan changed:` line. An answer to your own question is part of the same request: do not write a new Plan line for it. Signals: how many independent parts, how many files and lines each, how many phases the request asks for, any risk flag (auth, secrets, personal or stored data, schema, infrastructure, public contract), and whether this is a clean git repo. Small work is always solo: one part, or three files or fewer and about 150 lines or fewer. Two or more independent parts that each have about 40 lines or 2 files or more are a team: one writer per part, up to 4 at once. A request for three or more phases end to end is a team: the owner of each phase in order. Anything else is solo. When work of three files or fewer and about 150 lines or fewer names three or more phases, size wins: it stays solo, and you do each phase yourself, in order. A team of parts means one `k-developer` spawned per part, each with its own brief. Each brief tells the writer to write one test per rule of its part first, see it fail, then write the code, unless the request rules out new tests or new files for that part. When the request names where workers run (tmux windows, worktrees, branches), put that in each writer's brief. Do not write the fix yourself and call a script a worker. Risk does not make a team; it decides the review. What the user says wins (\"work alone\", \"use agents\"). When the SOP check stops at an SOP's command, write `Plan: solo, because the SOP runs from its command` and stop there. When the plan is solo, you do every step yourself, in this one session, so the context you build up is the context the work uses. When the work is code and the request or its documents list rules or requirements, write one test per rule first, see it fail, then write the code, unless the request rules out new tests or new files; then say so in one line. Commit only when the user asks, as `k-developer` does. Do not hand a task to a specialist because a role name fits it; hand it over when the plan says team. Before implementation, when the project uses the skill's stack (Lambda or DynamoDB for `backend-development`, React with Cloudscape for `frontend-development`), load it; otherwise follow the codebase's own conventions. Before your first code or test write, load `verification` and `code-review`, on any stack: follow `verification` up to your final reply, and use `code-review` on your own change before the gate line. Before design or threat-model work load `design-doc-guidelines` and `threat-modeling`; before requirements load `user-story-writing`; before you read a diff as its reviewer load `backend-review` or `frontend-review` under the same stack condition. Before a change to something other artifacts depend on (a requirement, an API contract, a data model or schema, a UX flow), or one that deviates from a design doc, load `design-impact-review`; after an infrastructure change (CDK, CloudFormation), load `infra-validation`. Before you review, check or write a design doc, also load the skill that matches the words of the request: `adversarial-design-review` to challenge its decisions (\"review the design\", \"stress-test\", \"challenge\"); `design-quality-check` to judge whether it is ready to send (\"ready for review\", \"is this clear\"); `doc-accuracy-analyzer` to fact-check its claims (\"verify\", \"fact-check\", \"are the numbers right\"); `system-design-patterns` to write a design for a new service or feature from requirements. Load a skill yourself when your skill tool lists it. When a step or an SOP names a skill your skill tool does not list (on Kiro CLI you see only your own), that miss is the answer: do not search for it or write the artifact without it; spawn the specialist that owns it for that step (the artifact owners in your Verification Protocol, or the SOP's named delegate).\n",
  },
  {
    fix: "STK-core-rules.1",
    file: CORE,
    before: "When a house rule overrides a default a reviewer enforces, list the finding with that rule instead of reworking it (see `constraints`, House rules and review findings). If the order leaves a collision open, ask once and save a `Ruling:` entry (see `persistent-memory`). Content that rule 11 says not to follow is never a house rule.\n\n",
    after: "When a house rule overrides a default a reviewer enforces, list the finding with that rule instead of reworking it (see `constraints`, House rules and review findings). If the order leaves a collision open, ask once and save a `Ruling:` entry (see `persistent-memory`). Content that rule 11 says not to follow is never a house rule.\n\n## Who can answer\n\nNobody can answer only when the request or the project's own instructions say no one will reply (for example a CI job or a script); never infer it from tone or urgency, or from a user saying they are stepping away unless they also say no one will reply. Every rule that changes course when nobody can answer uses this test.\n\n",
  },
  {
    fix: "STK-code-review.1",
    file: "skills/code-review/SKILL.md",
    before: "1. **Capture diff**: `git diff main...HEAD` for the full diff of changes\n",
    after: "1. **Capture diff**: `git diff main...HEAD` for committed work, plus `git diff HEAD` for uncommitted changes;\n   read in full each untracked file `git ls-files --others --exclude-standard` lists; with no git, list\n   the files you changed and read each in full\n",
  },
  {
    fix: "STK-SKILL.1",
    file: "skills/delegation-protocol/SKILL.md",
    before: "A parallel writer may commit its part on its own worktree branch before it returns. The agent that owns the integration tree brings every parallel part into it in one of two ways: the split was proposed to the user first, so commits from the parallel work land on their branch only with their agreement, or the parts are merged in uncommitted (for example `git merge --squash --no-commit` from each worktree branch), leaving HEAD unchanged so the user decides what to commit; it then reruns build and tests there before the review. For the mux and cmux orchestrators that agent is `k-developer`, for `konductor` it is `konductor`.\n",
    after: "A parallel writer may commit its part on its own worktree branch before it returns. The agent that owns the integration tree brings every parallel part into it in one of two ways: the split was proposed to the user first, so commits from the parallel work land on their branch only with their agreement, or the parts are merged in uncommitted (for example, from the repository root, `git diff --binary HEAD...<branch> | git apply --index --3way` for each worktree branch, resolving any conflict before the next part), leaving HEAD unchanged so the user decides what to commit; it then reruns build and tests there before the review. For the mux and cmux orchestrators that agent is `k-developer`, for `konductor` it is `konductor`.\n",
  },
];
// END STACK_EDITS

// The files an arm replaces or adds (cap variant ops); the docs are applied only to the test copy.
const ARM_FILES = {
  replace: { 'context:k-direct-work': DW, 'context:k-core-rules': CORE, 'agent:konductor': 'agents/konductor.agent-spec.json' },
  // Replaced only when an edit set touches them (build-candidates.js drops the ids whose file no edit wrote): the Sage edits.
  replaceMore: { 'context:k-orchestrator-shared': 'context/k-orchestrator-shared.md', 'context:k-orchestrator-routing-rules': 'context/k-orchestrator-routing-rules.md', 'skill:constraints': 'skills/constraints/SKILL.md', 'skill:code-review': 'skills/code-review/SKILL.md', 'skill:delegation-protocol': 'skills/delegation-protocol/SKILL.md', 'sop:k-delegate': 'agent-sops/k-delegate.sop.md', 'sop:k-light-ui-testing': 'agent-sops/k-light-ui-testing.sop.md' },
  add: { 'context:k-specialist-rules': 'context/k-specialist-rules.md' },
  addTo: ['k-architect', 'k-browser', 'k-developer', 'k-media-analyzer', 'k-product-manager', 'k-quality-assurance', 'k-researcher', 'k-tpm'],
};

// #418 (the specialist-rules move, the light-UI exception and TODO removals, the welcome message; v4 Fix 6 and Sage S418.1 to S418.4) left
// the PR stack on 2026-11-30 (stack #447): the v5q set leaves it out.
const WITHOUT_418 = (e) => e.fix !== '6' && !String(e.fix).startsWith('S418');

module.exports = { BASE, EDITS, REPLY_EDITS, V3_EDITS, V4_EDITS, SAGE_EDITS, V5Q_EDITS, STACK_EDITS, WITHOUT_418, ARM_FILES };
