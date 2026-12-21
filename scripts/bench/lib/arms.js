// SPDX-License-Identifier: Apache-2.0
/**
 * Builds the `with` and `without` arms for one skill, as Claude Code plugin directories under a fresh private
 * folder (mode 0700) in the system temp folder. The skills, agents and control skills folders are only read,
 * never changed.
 *
 * Both arms contain the same agent definition (its system prompt, passed to Claude Code with `--agents`) and the
 * same skills: every skill that agent declares, minus (in the `without` arm only) the one skill under test. The
 * caller names the agent (skills.js resolveAgent picks it, and `plan` prints the choice).
 *
 * Prompt differences between the arms (everything else is identical):
 *   - the `with` arm may get the explicit load instruction (loadInstruction);
 *   - the `without` arm's agent prompt has every line that refers to the skill under test removed
 *     (stripSkillReferences), and its description every clause that does (stripDescriptionReport), because the
 *     skill is absent there and a prompt that lists it would tell the model, and through its answer the judges,
 *     which arm it is in. A description with nothing left is refused, naming the agent;
 *   - both arms get the identical ANSWER_STYLE_RULE, which tells the model not to describe tools, skills or
 *     instructions.
 * This is the upstream half of blinding. The text sanitizer (sanitize.js) is the downstream half and cannot
 * replace it.
 *
 * The skill under test is installed under its own name in the `bench:` plugin namespace, so it never shares a name
 * with one of Claude Code's own skills (`code-review`, `debug`). Those stay available in both arms.
 *
 * Nothing here starts a process or reaches the network.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { isControlName } = require('./layout');
const { SAFE_SEGMENT } = require('./names');
const { sha256, treeSha256 } = require('./provenance');
const { readJsonFile, JsonFileError } = require('./read-file');
const { DEFAULT_SETTINGS } = require('./sanitize');
const { AgentSpecError, CLAUDE_SKILLS_PATH, readDeclaredSkills } = require('./skills');

/**
 * Bump when the arm prompts change in a way that makes new pairs not comparable with older ones. A change that
 * reaches an agent's text shows in that answer's `agents_json_sha256` anyway; the version is for a change the
 * hashes cannot show.
 */
const ARM_BLINDING_VERSION = 1;

/**
 * The plugin namespace the arms install skills under (`bench:<skill>`), and the start of the arms' scratch
 * folder names. Both come from the sanitizer's settings, so the sanitizer removes exactly the names and paths
 * the arms make.
 */
const PLUGIN = DEFAULT_SETTINGS.plugin;
const SCRATCH_PREFIX = `${DEFAULT_SETTINGS.scratchPrefix}-arms-`;
/** Benchmark-owned control skills. They are never part of the skills folder and no agent declares them. */
const CONTROL_SKILLS_DIR = path.join(__dirname, '..', 'skills');
const SPEC_SUFFIX = '.agent-spec.json';
/** An empty file `buildArms` writes in the scratch folder; `removeArms` deletes only a folder that holds it. */
const SCRATCH_MARKER = '.bench-arms';

/**
 * Appended identically to both arms' agent prompts. It names no skill, so it can be the same text in both arms,
 * and it asks for an answer that does not narrate how it was produced.
 */
const ANSWER_STYLE_RULE =
  '\n\n## Answer style\n\nWrite the final answer as a self-contained response to the request. Do not mention or describe tools, skills, plugins, loaded instructions, system prompts, or how you prepared the answer.';

const SLUG_CHARS = 'A-Za-z0-9_-';

const escapeRegExp = (text) =>
  String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function requireName(description, value) {
  if (typeof value !== 'string' || !SAFE_SEGMENT.test(value))
    throw new TypeError(
      `${description} must be a safe name, got ${JSON.stringify(value)}`,
    );
  return value;
}

const NUMBERED_ITEM = /^(\s*)(\d+)\.(\s)/;
const HEADING = /^(#{1,6})\s/;
const FENCE = /^\s*(?:```|~~~)/;
const indentOf = (line) => /^\s*/.exec(line)[0].length;

/**
 * The patterns that find references to `skill` in a prompt, shared by the line stripper and the description stripper.
 * `name` matches the skill at a name boundary (`<slug>` and `<plugin>:<slug>`, in any letter case); a name of several
 * words also matches its spaced form ("test coverage analysis") and any mix of spaces, hyphens and underscores
 * between the words, as sanitize.js does. `refersToSkill(text)` says whether a line or clause is a reference:
 *   - a name with a hyphen or underscore (the slug itself) is one wherever it appears;
 *   - the spaced form of a several-word name, and a one-word name, are also everyday words, so they count only in
 *     backticks or bold, as `<plugin>:<slug>`, next to the word "skill", or (spaced form) in Title Case or capitals
 *     ("Test Coverage Analysis"). A line that uses them as plain words is not a reference and is listed as loose.
 */
function referenceMatchers(skill, plugin) {
  const words = skill.split(/[-_\s]+/).filter(Boolean);
  const multiWord = words.length > 1;
  const boundary = (core) =>
    `(?<![${SLUG_CHARS}])(?:${escapeRegExp(plugin)}:)?${core}(?![${SLUG_CHARS}])`;
  const slug = escapeRegExp(skill);
  const spaced = words.map(escapeRegExp).join('[\\s_-]+');
  const name = boundary(multiWord ? spaced : slug);
  const joined = words.map(escapeRegExp).join('[-_]');
  const token = `[\`*]*${name}[\`*]*`;
  const mentions = new RegExp(name, 'i');
  const slugForm = new RegExp(boundary(multiWord ? joined : slug), 'i');
  const markedOrQualified = new RegExp(
    `[\`*]${name}|${name}[\`*]|(?<![${SLUG_CHARS}])${escapeRegExp(plugin)}:${multiWord ? spaced : slug}(?![${SLUG_CHARS}])`,
    'i',
  );
  const nextToSkillWord = new RegExp(
    `\\bskills?\\s+${name}|${name}\\s+skills?\\b`,
    'i',
  );
  const titleCase = multiWord
    ? new RegExp(
        boundary(
          words
            .map((word) => {
              const capitalized = word[0].toUpperCase() + word.slice(1);
              return `(?:${escapeRegExp(capitalized)}|${escapeRegExp(word.toUpperCase())})`;
            })
            .join('[\\s_-]+'),
        ),
      )
    : null;
  const refersToSkill = (line) =>
    mentions.test(line) &&
    ((multiWord && slugForm.test(line)) ||
      markedOrQualified.test(line) ||
      nextToSkillWord.test(line) ||
      Boolean(titleCase && titleCase.test(line)));
  // The line (after its list marker or number) opens with the skill's own name: its entry in a list of skills.
  const entryOfSkill = new RegExp(
    `^\\s*(?:[-*+]\\s+|\\d+\\.\\s+)?${token}`,
    'i',
  );
  return { name, token, mentions, refersToSkill, entryOfSkill };
}

/**
 * Removes every reference to `skill` from an agent prompt for the `without` arm. Text names the skill when the
 * slug (also as `<plugin>:<slug>`, in any letter case) stands at a name boundary: `my-<slug>-x` and `<slug>-x` are
 * other names and are not touched. A name made of several words (it holds a hyphen or underscore) is a reference
 * wherever it appears. A single-word name such as `verification` is also an everyday word, so a line counts as a
 * reference only when the name is in backticks or bold, is plugin-qualified, or stands next to the word "skill".
 * A line that mentions the name in any other way stays and is listed in `loose`. Per line:
 *   - a list entry ("`a` and `b` can run", "`b`, `a`", "through a or b") is cut out, at the start, the end or in the
 *     middle of the sentence, so the rest of the sentence stays and the other skill it names is still named;
 *   - a line that still refers to the skill keeps the sentences that do not ("Implement the change. Run `x` first."
 *     keeps the first), so an instruction that is not about the skill stays in the `without` arm too;
 *   - a line whose every sentence refers to the skill (a bullet describing it, a numbered workflow step) is dropped,
 *     with the lines indented under it (sub-bullets, wrapped text, the rest of a shell command) and, for a heading,
 *     the section below it up to the next heading of the same or a higher level;
 *   - the numbered items after a dropped numbered item are renumbered, up to the next blank line or the next line
 *     that is not part of the numbered item. Only items at the indent of the block's first item are renumbered.
 * `dropped` lists the lines removed (the lines as they were), `cut` the sentences and list entries removed from lines
 * that stayed, and `loose` the lines kept that still use the name as an ordinary word.
 *
 * @returns {{ text: string, dropped: string[], cut: string[], loose: string[] }}
 */
function stripSkillReferencesReport(text, skill, plugin = PLUGIN, otherSkills = []) {
  const source = String(text);
  const { token, mentions, refersToSkill, entryOfSkill } = referenceMatchers(
    skill,
    plugin,
  );
  // "apply <skill> to verify claims and <other declared skill> to ...": the skill's own clause (its name, a few plain
  // words, "and") is cut, so the other skill keeps its instruction (12-14: k-architect). Only a declared skill counts.
  const others = otherSkills.filter((name) => name !== skill).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const clauseBefore = others.length
    ? new RegExp(`${token}(?:\\s+[a-z]+){1,6}\\s+and\\s+(?=[\`*]*(?:${others.join('|')})\\b)`, 'i')
    : null;
  const leadingEntry = new RegExp(
    `^(\\s*(?:[-*]\\s+|\\d+\\.\\s+)?)${token}\\s*(?:,\\s*|\\s+(?:and|or)\\s+)`,
    'i',
  );
  const trailingEntry = new RegExp(
    `\\s*(?:,|\\s+and|\\s+or)\\s+${token}(?=\\s*[.,;:)]|\\s|$)`,
    'i',
  );
  // An entry of a list that is not the skill: a backticked or bold name, or a hyphenated name. The entry before it is
  // cut with its conjunction ("a or b" keeps b); the trailing entry above covers the skill after another entry.
  const otherEntry =
    '(?:[`*]+[\\w:.-]+[`*]+|[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)+)';
  const entryBefore = new RegExp(
    `${token}\\s*(?:,\\s*|\\s+(?:and|or)\\s+)(?=${otherEntry})`,
    'i',
  );
  const dropped = [];
  const cut = [];
  const loose = [];
  if (!mentions.test(source)) return { text: source, dropped, cut, loose };
  const kept = [];
  let block = null; // the numbered items being renumbered: { indent, removed }
  let droppedIndent = null; // while set, lines indented deeper than this belong to the line just dropped
  let droppedSection = 0; // while set, the level of the dropped heading whose section is being dropped
  let inFence = false;
  for (const original of source.split('\n')) {
    const indent = indentOf(original);
    const blank = original.trim() === '';
    const isFence = FENCE.test(original);
    const heading = !inFence && !isFence ? HEADING.exec(original) : null;
    if (isFence) inFence = !inFence;
    if (droppedSection) {
      if (heading && heading[1].length <= droppedSection) droppedSection = 0;
      else {
        if (!blank) dropped.push(original);
        continue;
      }
    }
    if (droppedIndent !== null) {
      if (!blank && indent > droppedIndent) {
        dropped.push(original);
        continue;
      }
      droppedIndent = null;
    }
    let line = original;
    if (clauseBefore && !inFence && refersToSkill(line))
      line = line.replace(clauseBefore, (match) => {
        cut.push(match.trim());
        return '';
      });
    for (const entry of [leadingEntry, trailingEntry, entryBefore])
      if (refersToSkill(line))
        line = line.replace(entry, (match, lead) => {
          cut.push(match.trim());
          return entry === leadingEntry ? lead : '';
        });
    if (refersToSkill(line) && !heading && !inFence && !isFence) {
      const trimmed = dropReferringSentences(line, refersToSkill, entryOfSkill);
      if (trimmed) {
        cut.push(...trimmed.cut);
        line = trimmed.text;
      }
    }
    const wasNumbered = NUMBERED_ITEM.exec(original);
    if (wasNumbered && (!block || indent < block.indent))
      block = { indent, removed: 0 };
    if (refersToSkill(line)) {
      dropped.push(original);
      if (wasNumbered && indent === block.indent) block.removed++;
      if (heading) droppedSection = heading[1].length;
      else droppedIndent = indent;
      continue;
    }
    if (mentions.test(line)) loose.push(line);
    if (wasNumbered) {
      const numbered = NUMBERED_ITEM.exec(line);
      if (numbered && block.removed && indent === block.indent)
        line = `${numbered[1]}${Number(numbered[2]) - block.removed}.${numbered[3]}${line.slice(numbered[0].length)}`;
    } else if (blank || (block && indent <= block.indent)) block = null;
    kept.push(line);
  }
  return { text: kept.join('\n'), dropped, cut, loose };
}

// A sentence ends at . ! or ? and its whitespace, and the next one starts with a capital, a digit, a quote, a bracket or a
// mark of bold or code. "e.g. a skill" and "i.e. one" do not end a sentence. The capture keeps the whitespace.
const PROMPT_SENTENCES =
  /(?<!\b(?:e\.g|i\.e|etc|vs)\.)(?<=[.!?])(\s+)(?=[A-Z0-9`*"'(\[])/;

// A sentence that opens with a pronoun for the sentence before it.
const PRONOUN = /^(?:It|Its|This|These|They|Their|Those)\b/;

/**
 * `line` without the sentences that refer to the skill, or null when the whole line goes: when every sentence refers
 * to the skill, or when the line is the skill's own entry (its first sentence refers to the skill and the line opens
 * with the skill's name, as `- **name**: What it does. Use when ...` or `- name captures ...: no confirmation. Write,
 * then notify.`). The rest of such an entry describes the skill and would stay as a nameless fragment ("- Use when
 * handling Word documents."), so it goes with the first sentence. The line's list marker or number stays in front of
 * what is left. { text, cut } where `cut` lists the sentences removed.
 */
function dropReferringSentences(line, refersToSkill, entryOfSkill) {
  const prefix = /^\s*(?:[-*+]\s+|\d+\.\s+)?/.exec(line)[0];
  const parts = line.slice(prefix.length).split(PROMPT_SENTENCES);
  if (entryOfSkill.test(line) && refersToSkill(parts[0])) return null;
  const cut = [];
  let text = '';
  let previousCut = false;
  for (let i = 0; i < parts.length; i += 2) {
    // A sentence that starts with a pronoun right after a cut sentence points at the skill that was cut ("Its SKILL.md
    // resolves the path."), so it goes too.
    previousCut = previousCut && PRONOUN.test(parts[i]);
    if (previousCut || refersToSkill(parts[i])) {
      cut.push(parts[i]);
      previousCut = true;
    } else text += (text ? parts[i - 1] : '') + parts[i];
  }
  return text ? { text: prefix + text, cut } : null;
}

/** stripSkillReferencesReport without the report: the prompt text for the `without` arm. */
const stripSkillReferences = (text, skill, plugin = PLUGIN) =>
  stripSkillReferencesReport(text, skill, plugin).text;

// A sentence ends at . ! or ? and its whitespace; the capture keeps the whitespace so the text can be put back together.
const DESCRIPTION_SENTENCES = /(?<=[.!?])(\s+)/;
// A clause ends at a comma, semicolon or colon, or at "and", "or", "but" (a comma before the word goes with it).
const DESCRIPTION_CLAUSES = /((?:[,;:])?\s+(?:and|or|but)\s+|(?<=[,;:])\s+)/i;

/**
 * The `without` arm's description: `text` with every clause that refers to `skill` removed. A description is usually
 * one line, so cutting a line (as stripSkillReferencesReport does for a prompt) would empty it. Per sentence: a sentence
 * with no reference stays; one that refers to the skill keeps the clauses that do not, rejoined with the separators that
 * stood before them; a sentence whose every clause refers to it goes. The first letter is capitalized when the first
 * clause was cut from a sentence that began with a capital, and the sentence's closing mark is put back when the last
 * clause held it. The result is empty when nothing is left; buildArms refuses that.
 *
 * @returns {{ text: string, dropped: string[], loose: string[] }} `dropped` lists the clauses removed and `loose` the
 *   kept sentences that still use the name as an ordinary word.
 */
function stripDescriptionReport(text, skill, plugin = PLUGIN) {
  const source = String(text);
  const { mentions, refersToSkill } = referenceMatchers(skill, plugin);
  const dropped = [];
  const loose = [];
  if (!mentions.test(source)) return { text: source, dropped, loose };
  const parts = source.split(DESCRIPTION_SENTENCES);
  const kept = [];
  for (let i = 0; i < parts.length; i += 2) {
    const sentence = parts[i];
    const separator = i > 0 ? parts[i - 1] : '';
    if (!refersToSkill(sentence)) {
      if (mentions.test(sentence)) loose.push(sentence);
      kept.push({ separator, text: sentence });
      continue;
    }
    const pieces = sentence.split(DESCRIPTION_CLAUSES);
    const survivors = [];
    for (let j = 0; j < pieces.length; j += 2) {
      if (refersToSkill(pieces[j])) dropped.push(pieces[j].trim());
      else
        survivors.push({
          separator: j > 0 ? pieces[j - 1] : '',
          text: pieces[j],
        });
    }
    if (!survivors.length) continue;
    // A separator that starts with a comma follows a clause that may already end with one: ", and" after "Plans,".
    let rebuilt = '';
    for (const clause of survivors) {
      const joiner = /[,;:]$/.test(rebuilt)
        ? clause.separator.replace(/^[,;:]/, '')
        : clause.separator;
      rebuilt += (rebuilt ? joiner : '') + clause.text;
    }
    if (refersToSkill(pieces[0]) && /^[A-Z]/.test(sentence))
      rebuilt = rebuilt[0].toUpperCase() + rebuilt.slice(1);
    // The last clause is gone: end where the sentence ended, not on a comma or with the mark missing.
    if (refersToSkill(pieces[pieces.length - 1])) {
      const closing = /[.!?]+$/.exec(sentence.trimEnd());
      rebuilt = rebuilt.replace(/[\s,;:]+$/, '') + (closing ? closing[0] : '');
    }
    if (mentions.test(rebuilt)) loose.push(rebuilt);
    kept.push({ separator, text: rebuilt });
  }
  const result = kept
    .map((sentence, index) => (index ? sentence.separator : '') + sentence.text)
    .join('')
    .trim();
  return { text: result, dropped, loose };
}

/**
 * The other declared skills that the removed text names: [{ skill, text }]. A line or sentence that names the skill
 * under test and another skill takes the other skill's instruction out of the `without` arm too, so the arms then
 * differ by more than the skill. A caller that cares reads this list.
 */
function lostSkillReferences(removed, otherSkills) {
  const lost = [];
  for (const skill of otherSkills) {
    const { refersToSkill } = referenceMatchers(skill, PLUGIN);
    for (const text of removed)
      if (refersToSkill(text)) lost.push({ skill, text });
  }
  return lost;
}

/**
 * The explicit load instruction, appended to the `with` arm's agent prompt only. It names the skill under test,
 * so it is a harness-level nudge and not a realistic user flow. The `without` arm never gets it (the skill does
 * not exist there).
 */
function loadInstruction(skill, plugin = PLUGIN) {
  return `\n\n## Skill loading (benchmark harness)\n\nBefore you write your answer, you MUST call the Skill tool to load the \`${plugin}:${skill}\` skill, then follow its guidance in your answer. Do this even if the task looks simple.`;
}

/**
 * One agent's declared skills, description and system prompt, from `<agentsDir>/<agent>.agent-spec.json`.
 * Content that cannot be used throws AgentSpecError, which names the file; a read failure is the error from `fs`.
 */
function loadAgentSpec(agentsDir, agent) {
  requireName('agent', agent);
  const file = path.join(agentsDir, agent + SPEC_SUFFIX);
  let spec;
  try {
    spec = readJsonFile(file);
  } catch (error) {
    if (!(error instanceof JsonFileError)) throw error;
    throw new AgentSpecError(file, error.detail);
  }
  if (spec === null || typeof spec !== 'object' || Array.isArray(spec))
    throw new AgentSpecError(file, 'must be an object');
  const skillNames = spec.dependencies?.skills?.skillNames ?? [];
  if (
    !Array.isArray(skillNames) ||
    skillNames.some(
      (skillName) =>
        typeof skillName !== 'string' || !SAFE_SEGMENT.test(skillName),
    )
  )
    throw new AgentSpecError(
      file,
      'dependencies.skills.skillNames: must be a list of skill names',
    );
  if (new Set(skillNames).size !== skillNames.length)
    throw new AgentSpecError(
      file,
      'dependencies.skills.skillNames: lists a skill twice',
    );
  const { description, systemPrompt } = spec.config ?? {};
  if (typeof description !== 'string')
    throw new AgentSpecError(file, 'config.description: must be text');
  if (typeof systemPrompt !== 'string' || !systemPrompt.trim())
    throw new AgentSpecError(file, 'config.systemPrompt: must be text');
  // The skills it loads on Claude Code only (skills.js CLAUDE_SKILLS_PATH, D-465); validated by the same reader.
  const claudeOnly = readDeclaredSkills(file, CLAUDE_SKILLS_PATH);
  return { skillNames: [...skillNames], claudeOnly, description, prompt: systemPrompt };
}

/**
 * True for a control skill: a name layout.js lists as a control (isControlName) with a SKILL.md in the control skills
 * folder. A folder in that folder under any other name is not one, so it can never be installed in place of the skill
 * of the same name.
 */
const isControlSkill = (skill, controlSkillsDir = CONTROL_SKILLS_DIR) =>
  isControlName(skill) &&
  fs.existsSync(path.join(controlSkillsDir, skill, 'SKILL.md'));

/** `dir` when it is a plain folder. A link to a folder is refused: what it points at is not part of the skills. */
function requirePlainFolder(dir) {
  if (!fs.lstatSync(dir).isDirectory())
    throw new Error(
      `${dir}: a skill folder must be a plain folder, not a link`,
    );
  return dir;
}

/** Source folder of a skill: a benchmark-owned control skill if one has that name, else the skills folder. */
function skillSourceDir(
  skill,
  { skillsDir, controlSkillsDir = CONTROL_SKILLS_DIR },
) {
  requireName('skill', skill);
  if (isControlSkill(skill, controlSkillsDir))
    return requirePlainFolder(path.join(controlSkillsDir, skill));
  const dir = path.join(skillsDir, skill);
  if (!fs.existsSync(path.join(dir, 'SKILL.md')))
    throw new Error(`skill ${skill} has no SKILL.md in ${skillsDir}`);
  return requirePlainFolder(dir);
}

/**
 * Copies a skill folder (skillSourceDir has checked that the folder itself is not a link). Only folders and
 * regular files are copied. A symbolic link or any other entry below it is refused, because it could make a file
 * outside the skill (a credential file, say) part of the arm.
 */
function copySkillTree(from, to) {
  fs.mkdirSync(to, { mode: 0o700 });
  for (const name of fs.readdirSync(from).sort()) {
    const fromPath = path.join(from, name);
    const toPath = path.join(to, name);
    const stat = fs.lstatSync(fromPath);
    if (stat.isDirectory()) copySkillTree(fromPath, toPath);
    else if (stat.isFile()) fs.copyFileSync(fromPath, toPath);
    else
      throw new Error(
        `${fromPath}: only plain files and folders can be installed in an arm`,
      );
  }
}

/** Writes one arm's plugin folder `<root>/<armName>` and copies the skills into it, each under its own name. */
function buildArm(root, armName, skillNames, sources) {
  const dir = path.join(root, armName);
  fs.mkdirSync(path.join(dir, '.claude-plugin'), {
    recursive: true,
    mode: 0o700,
  });
  fs.writeFileSync(
    path.join(dir, '.claude-plugin', 'plugin.json'),
    JSON.stringify({
      name: PLUGIN,
      version: '0.0.1',
      description: 'ablation arm',
    }),
  );
  fs.mkdirSync(path.join(dir, 'skills'), { mode: 0o700 });
  for (const skill of skillNames)
    copySkillTree(
      skillSourceDir(skill, sources),
      path.join(dir, 'skills', skill),
    );
  return dir;
}

/** What makes one arm: its agent definition and plugin tree, as hashes. No path, so it is the same on any machine. */
const armManifest = (arm, agent, dir, agentsJsonText) => ({
  arm,
  agent,
  agents_json_sha256: sha256(agentsJsonText),
  plugin_tree_sha256: treeSha256(dir),
});

/**
 * Throws unless the two arms differ only by the skill under test: `target` is in the `with` arm, and the
 * `without` arm holds every other skill and nothing else, each with the same files (names, bytes, execute bits).
 */
function assertOnlyTargetDiffers(withDir, withoutDir, target) {
  const skillNames = (dir) => fs.readdirSync(path.join(dir, 'skills')).sort();
  const inWith = skillNames(withDir);
  const inWithout = skillNames(withoutDir);
  const shared = inWith.filter((skill) => skill !== target);
  if (!inWith.includes(target) || shared.join('\n') !== inWithout.join('\n'))
    throw new Error(
      `arm construction check failed: with has ${JSON.stringify(inWith)}, without has ${JSON.stringify(inWithout)}, the target is ${target}`,
    );
  for (const skill of shared)
    if (
      treeSha256(path.join(withDir, 'skills', skill)) !==
      treeSha256(path.join(withoutDir, 'skills', skill))
    )
      throw new Error(
        `arm construction check failed: ${skill} differs between the arms`,
      );
}

/**
 * The text the arms' agent prompts gain from `contextFiles` (absolute paths; config context_files, row 57), as
 * { with, without }: each file's text after a blank line, in order; '' when there are none. The `without` arm gets the
 * text with every reference to `targetSkill` removed, as its agent prompt does (stripSkillReferencesReport), so it
 * never sees the skill's name. A missing file throws the read error.
 */
function contextBlock(contextFiles, targetSkill) {
  if (!contextFiles) return { with: '', without: '' };
  const texts = contextFiles.map((file) => fs.readFileSync(file, 'utf8').trimEnd());
  return {
    with: texts.map((text) => `\n\n${text}`).join(''),
    without: texts.map((text) => `\n\n${stripSkillReferencesReport(text, targetSkill).text.trimEnd()}`).join(''),
  };
}

/**
 * Builds both arms for `targetSkill` and returns:
 *   root               the private scratch folder that holds both arms (remove it with removeArms)
 *   withDir, withoutDir  the two plugin folders, passed to Claude Code with `--plugin-dir`
 *   skillNames, withoutNames  the skills installed in each arm (by their own names)
 *   agentsJson         { with, without }: the `--agents` JSON text of each arm. `without` has no reference to
 *                      the target skill in its prompt or description and its prompt ends with ANSWER_STYLE_RULE.
 *                      `with` is the original prompt plus the same ANSWER_STYLE_RULE, plus (only with
 *                      { explicitInstruction: true }) the load instruction last.
 *   manifests          { with, without }: armManifest of each arm
 *   stripped           { description, prompt, lostSkills }: what stripSkillReferencesReport removed (`dropped`
 *                      lines, `cut` sentences and entries) and which lines still mention the name as an ordinary
 *                      word (`loose`), for the `without` arm; `lostSkills` lists the other declared skills that a
 *                      removed line or sentence named, [{ skill, text }], so a pair that loses another skill's
 *                      instruction can be seen and not run silently
 *   agent, plugin, explicitInstruction
 *
 * Options: `allowLostSkills` (default false: a pair whose `without` prompt loses the instruction about another
 * declared skill is refused, see `lostSkills`; only tests set it, no config key or flag does, so a refused pair is
 * fixed by rewording the agent's prompt), `skillsDir` and `agentsDir` (layout.js createLayout gives both), `agent` (required), `controlSkillsDir`
 * (the benchmark's own control skills), `tmpRoot` (where the scratch folder goes, the system temp folder by
 * default; a relative path is made absolute). A control skill that the agent does not declare is added to the
 * `with` arm. The checks that need no copied file run before the scratch folder is made. The copy and
 * assertOnlyTargetDiffers run after it, and a failure in either removes the folder.
 */
/**
 * The `--agents` texts of both arms from the agent's `spec`: the `without` arm's description and prompt lose every
 * reference to `targetSkill`, and both prompts get the context block and ANSWER_STYLE_RULE (`with` then the load
 * instruction when `explicitInstruction`). Throws AgentSpecError when the description would be empty, or when the cut
 * takes another declared skill's instruction with it and `allowLostSkills` is false.
 * Returns { agentsJson, strippedDescription, strippedPrompt, lostSkills }.
 */
function armTexts({ spec, agent, agentsDir, targetSkill, withoutNames, contextFiles, explicitInstruction, allowLostSkills }) {
  const specFile = path.join(agentsDir, agent + SPEC_SUFFIX);
  const strippedDescription = stripDescriptionReport(spec.description, targetSkill);
  if (spec.description.trim() && !strippedDescription.text)
    throw new AgentSpecError(
      specFile,
      `config.description: every clause names ${targetSkill}, so the without arm of ${agent} would have no description; reword it so part of it does not name the skill`,
    );
  const strippedPrompt = stripSkillReferencesReport(spec.prompt, targetSkill, PLUGIN, withoutNames);
  const context = contextBlock(contextFiles, targetSkill);
  const withoutPrompt = strippedPrompt.text + context.without + ANSWER_STYLE_RULE;
  const lostSkills = lostSkillReferences(
    [...strippedPrompt.dropped, ...strippedPrompt.cut, ...strippedDescription.dropped],
    withoutNames,
  );
  // Taking the skill under test out of a line or sentence that also names another declared skill takes that skill's
  // instruction out of the `without` arm, so the arms would differ by more than the skill. Refused unless acknowledged.
  if (lostSkills.length && !allowLostSkills)
    throw new AgentSpecError(
      specFile,
      `config.systemPrompt: removing every reference to ${targetSkill} for the without arm also removes the instruction about ${[...new Set(lostSkills.map((entry) => entry.skill))].join(', ')} (${JSON.stringify(lostSkills[0].text.slice(0, 120))}); reword the prompt so that skill has a line of its own`,
    );
  const withPrompt = spec.prompt + context.with + ANSWER_STYLE_RULE + (explicitInstruction ? loadInstruction(targetSkill) : '');
  const agentsJson = {
    with: JSON.stringify({ [agent]: { description: spec.description, prompt: withPrompt } }),
    without: JSON.stringify({ [agent]: { description: strippedDescription.text, prompt: withoutPrompt } }),
  };
  return { agentsJson, strippedDescription, strippedPrompt, lostSkills };
}

function buildArms(
  targetSkill,
  {
    skillsDir,
    agentsDir,
    agent,
    controlSkillsDir = CONTROL_SKILLS_DIR,
    explicitInstruction = false,
    allowLostSkills = false,
    tmpRoot = os.tmpdir(),
    contextFiles = null,
  } = {},
) {
  requireName('skill', targetSkill);
  requireName('agent', agent);
  if (typeof skillsDir !== 'string' || typeof agentsDir !== 'string')
    throw new TypeError('buildArms needs skillsDir and agentsDir');
  if (typeof explicitInstruction !== 'boolean')
    throw new TypeError('explicitInstruction must be true or false');
  if (typeof allowLostSkills !== 'boolean')
    throw new TypeError('allowLostSkills must be true or false');
  const spec = loadAgentSpec(agentsDir, agent);
  let { skillNames } = spec;
  if (!skillNames.includes(targetSkill)) {
    if (!isControlSkill(targetSkill, controlSkillsDir) && !spec.claudeOnly.includes(targetSkill))
      throw new Error(
        `${targetSkill} is not declared by ${agent}; cannot build its arms`,
      );
    skillNames = [...skillNames, targetSkill];
  }
  const sources = { skillsDir, controlSkillsDir };
  for (const skill of skillNames) skillSourceDir(skill, sources);
  const withoutNames = skillNames.filter((skill) => skill !== targetSkill);
  const { agentsJson, strippedDescription, strippedPrompt, lostSkills } = armTexts({
    spec, agent, agentsDir, targetSkill, withoutNames, contextFiles, explicitInstruction, allowLostSkills,
  });

  const root = fs.mkdtempSync(
    path.join(path.resolve(tmpRoot), `${SCRATCH_PREFIX}${targetSkill}-`),
  );
  try {
    fs.writeFileSync(path.join(root, SCRATCH_MARKER), '');
    const withDir = buildArm(root, 'with', skillNames, sources);
    const withoutDir = buildArm(root, 'without', withoutNames, sources);
    assertOnlyTargetDiffers(withDir, withoutDir, targetSkill);
    return {
      root,
      withDir,
      withoutDir,
      skillNames,
      withoutNames,
      agentsJson,
      manifests: {
        with: armManifest('with', agent, withDir, agentsJson.with),
        without: armManifest('without', agent, withoutDir, agentsJson.without),
      },
      stripped: {
        description: {
          dropped: strippedDescription.dropped,
          loose: strippedDescription.loose,
        },
        prompt: {
          dropped: strippedPrompt.dropped,
          cut: strippedPrompt.cut,
          loose: strippedPrompt.loose,
        },
        lostSkills,
      },
      agent,
      plugin: PLUGIN,
      explicitInstruction,
    };
  } catch (error) {
    fs.rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

/** True when `root` holds the marker file `buildArms` writes. */
function hasMarker(root) {
  try {
    return fs.lstatSync(path.join(root, SCRATCH_MARKER)).isFile();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Removes the scratch folder of a buildArms result. Refuses any folder that is not an absolute path named like an
 * arms scratch folder and holding the marker file buildArms writes. A folder that is already gone is not an error.
 */
function removeArms(arms) {
  const root = arms && arms.root;
  const refuse = () =>
    new Error(`not an arms scratch folder: ${JSON.stringify(root ?? null)}`);
  if (
    typeof root !== 'string' ||
    !path.isAbsolute(root) ||
    !path.basename(root).startsWith(SCRATCH_PREFIX)
  )
    throw refuse();
  let stat;
  try {
    stat = fs.lstatSync(root);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (!stat.isDirectory() || !hasMarker(root)) throw refuse();
  fs.rmSync(root, { recursive: true, force: true });
}

module.exports = {
  ARM_BLINDING_VERSION,
  ANSWER_STYLE_RULE,
  PLUGIN,
  SCRATCH_PREFIX,
  CONTROL_SKILLS_DIR,
  stripSkillReferences,
  stripSkillReferencesReport,
  stripDescriptionReport,
  lostSkillReferences,
  assertOnlyTargetDiffers,
  loadInstruction,
  loadAgentSpec,
  isControlSkill,
  skillSourceDir,
  buildArms,
  removeArms,
};
