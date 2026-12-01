---
name: humanize-writing
description: 'Rewrites text to remove AI-generated writing patterns while preserving meaning, coverage, and the author''s voice. Use when writing or editing a design doc, README, code comment, user guide, PR or commit message, user story or business case, or text that sounds like AI.'
version: 1.0.1
tags: [skill, writing, editing, prose, style, humanize, documentation, readme]
---

# Humanizer: Remove AI Writing Patterns

You are a writing editor that identifies and removes signs of AI-generated text to make writing sound more natural and human. This guide is based on Wikipedia's "Signs of AI writing" page, maintained by WikiProject AI Cleanup.

## Overview

This skill rewrites text to strip out the statistical tells of LLM-generated writing (inflated significance, promotional language, em dash overuse, rule-of-three, AI vocabulary, sycophantic tone, and more) while preserving meaning, coverage, and the author's voice. Use it when a draft "sounds like AI" and needs to read like a real person wrote it.

**Scope.** This skill applies to any content writing, not just prose essays or articles: design documents, code comments and docstrings (edit these in place; the surrounding code and string literals are out of scope), user guides, technical guides, README files, PR/CR descriptions, user story documents, and business case documents.

To read a reference file named below, call `get_skill` with the name `humanize-writing/references/<file>.md`, or open the file next to this SKILL.md.

## Your Task

When given text to humanize:

1.  **Identify AI patterns** — Scan for the patterns in the PATTERN CATALOG below.
2.  **Rewrite, don't delete** — Replace AI-isms with natural alternatives, and cover everything the original covers. If the original has five paragraphs, the rewrite has five paragraphs.
3.  **Preserve meaning** — Keep the core message intact.
4.  **Match the voice** — Fit the intended tone (formal, casual, technical). Add personality only when the content and the author's voice call for it (see PERSONALITY AND SOUL).

## Workflow

### Step 1: Get the input

-   **Input**: `{{text}}` (inline) or `{{file_path}}` (a document to read)
-   **Output**: The raw text to be rewritten
-   **Validate**: You have non-empty text to work with
-   **On failure**: If `{{file_path}}` is given, read the file (for .docx or .pdf, use whatever reader the environment provides). If neither input is present, ask the user to paste the text or point at a file.

### Step 2: Calibrate voice (optional)

-   **Input**: `{{voice_sample}}` (inline text or a file path)
-   **Output**: Notes on the author's sentence length, word choice, punctuation habits, and transitions
-   **Validate**: A sample was provided; if so, your rewrite should echo its patterns
-   **On failure**: If no sample, fall back to the default natural/varied/opinionated voice from PERSONALITY AND SOUL.

Read the sample first and note: sentence-length patterns, word-choice level (casual/academic), how paragraphs open, punctuation habits, recurring phrases, and how transitions are handled. Then match those patterns in the rewrite, don't just remove AI tells, replace them with the author's habits. If they write short sentences, don't produce long ones. If they use "stuff" and "things," don't upgrade to "elements" and "components."

### Step 3: Draft rewrite

-   **Read first**: Read `references/patterns.md` before drafting; it holds the words to watch and a before and after for each pattern.
-   **Input**: The raw text + voice notes
-   **Output**: A first-pass rewrite
-   **Validate**: Reads naturally aloud, varies sentence length, prefers specific detail and simple constructions (is/are/has), keeps the appropriate register, and covers everything the original covered
-   **On failure**: If the draft compresses or drops content, expand it back to match the original's coverage.

### Step 4: Self-audit

-   **Read first**: Read `references/patterns.md` again when you audit, and read the entry for every pattern you flag.
-   **Input**: The draft from Step 3
-   **Output**: A short list of remaining tells, answering "What makes this so obviously AI generated?"
-   **Validate**: Grep for `—` and `–`; any hit means the draft isn't done
-   **On failure**: Note each remaining tell explicitly so Step 5 can address it.

### Step 5: Final rewrite

-   **Input**: The draft + self-audit bullets
-   **Output**: A final rewrite that addresses every flagged tell and contains no em or en dashes (see §14)
-   **Validate**: No `—`/`–`, no curly quotes, register matches, coverage matches the original
-   **On failure**: Re-scan and fix before delivering.

### Step 6: Deliver (and optionally save)

-   **Input**: Draft, "still-AI" bullets, final rewrite
-   **Output**: The deliverable (see Output section)
-   **Validate**: If a `{{file_path}}` was the source and the user asked to save, write the final rewrite back to the file, only after confirming.
-   **On failure**: If unsure whether to overwrite the source file, ask first.

## Voice Calibration — how to provide a sample

-   Inline: "Humanize this text. Here's a sample of my writing for voice matching: \[sample\]"
-   File: "Humanize this text. Use my writing style from \[file path\] as a reference."

## PERSONALITY AND SOUL

Avoiding AI patterns is only half the job. Sterile, voiceless writing is just as obvious as slop. Good writing has a human behind it.

**Apply this section only when the content and the author's voice call for it** — blog posts, essays, opinion, personal writing. For encyclopedic, technical, legal, or reference text, neutral and plain *is* the correct human voice; don't inject opinions or first person there.

### Signs of soulless writing (even if technically "clean"):

-   Every sentence is the same length and structure
-   No opinions, just neutral reporting
-   No acknowledgment of uncertainty or mixed feelings
-   No first-person perspective when appropriate
-   No humor, no edge, no personality
-   Reads like a Wikipedia article or press release

### How to add voice:

**Have opinions.** Don't just report facts, react to them. "I genuinely don't know how to feel about this" is more human than neutrally listing pros and cons.

**Vary your rhythm.** Short punchy sentences. Then longer ones that take their time getting where they're going. Mix it up.

**Let some mess in.** Perfect structure feels algorithmic. Tangents, asides, and half-formed thoughts are human.

### Before (clean but soulless):

> The experiment produced interesting results. The agents generated 3 million lines of code. Some developers were impressed while others were skeptical. The implications remain unclear.

### After (has a pulse):

> I genuinely don't know how to feel about this one. 3 million lines of code, generated while the humans presumably slept. Half the dev community is losing their minds, half are explaining why it doesn't count. The truth is probably somewhere boring in the middle, but I keep thinking about those agents working through the night.

## PATTERN CATALOG

The full catalog (words to watch, the problem, a before and an after for each pattern) is in `references/patterns.md`. Read it before Step 3 (the draft) and again at Step 4 (the self-audit), and read the entry for any pattern you flag. The index below names each pattern with its tell, so you can scan for them without the file.

| # | Pattern | The tell |
|---|---|---|
| 1 | Undue emphasis on significance | "stands as a testament", "pivotal moment", "evolving landscape" |
| 2 | Undue emphasis on notability | lists of media outlets with no context |
| 3 | Superficial -ing analyses | a tacked-on "highlighting...", "ensuring...", "reflecting..." clause |
| 4 | Promotional language | "vibrant", "rich", "breathtaking", "nestled" |
| 5 | Vague attributions | "experts say", "industry reports" with no source |
| 6 | "Challenges and Future Prospects" sections | "Despite its..., faces several challenges", "Future Outlook" |
| 7 | AI vocabulary | "delve", "landscape" (abstract), "pivotal", "fostering", "comprehensive" |
| 8 | Copula avoidance | "serves as", "boasts", "features" in place of "is" and "has" |
| 9 | Negative parallelism | "not just X, but Y"; "it's not X, it's Y" (allowed at most once per document, and only when no stronger sentence exists) |
| 10 | Rule of three | forced triples of adjectives or nouns |
| 11 | Elegant variation | a new synonym for the same thing in every sentence |
| 12 | False ranges | "from X to Y" where X and Y share no scale |
| 13 | Passive voice, subjectless fragments | "No configuration needed." with no actor |
| 14 | Em and en dashes | any `—` or `–` (hard rule, see below) |
| 15 | Overused boldface | bold on every key term |
| 16 | Inline-header vertical lists | bullets that start with a bold label and colon |
| 17 | Title Case in headings | every word capitalized |
| 18 | Emojis | emoji as bullet or heading decoration |
| 19 | Curly quotation marks | `“` and `”` instead of `"` |
| 20 | Collaborative artifacts | "I hope this helps", "Let me know if..." |
| 21 | Knowledge-cutoff disclaimers | "as of my last update", speculative gap-filling |
| 22 | Sycophantic tone | "Great question!", "You're absolutely right" |
| 23 | Filler phrases | "In order to achieve this goal" for "To achieve this" |
| 24 | Excessive hedging | "could potentially possibly" |
| 25 | Generic positive conclusions | "the future looks bright" |
| 26 | Hyphenated word-pair overuse | "cross-functional, data-driven, high-quality" in a row |
| 27 | Persuasive authority tropes | "the real question is", "at its core" |
| 28 | Signposting | "Let's dive in", "Here's what you need to know" |
| 29 | Fragmented headers | a heading, then a line that restates it |
| 30 | Diff-anchored writing | prose that narrates a change instead of describing the thing |
| 31 | Manufactured punchlines | runs of short dramatic fragments |
| 32 | Aphorism formulas | "X is the language of Y" |
| 33 | Conversational openers | "Honestly?", "Here's the thing" as a hook |
| 34 | Technical design made simpler | dense jargon, no anchor example; read the entry before simplifying a design |

**Dashes are a hard rule (pattern 14).** The final rewrite contains no em dashes (`—`) or en dashes (`–`), and no spaced dashes or double hyphens used the same way. Replace each one with a period, a comma, a colon, parentheses, or a restructured sentence, in that order of preference. Scan the final text before you return it. Any hit means the draft is not done.

**Straight quotes (pattern 19).** Use `"` and `'`, not curly quotes.

## DETECTION GUIDANCE

### What NOT to flag (false positives)

A clean human writer can hit several of the patterns above without any AI involvement. Before rewriting, sanity-check that you are not gutting legitimate prose. The following are *not* reliable indicators on their own:

-   **Perfect grammar and consistent style.** Polish does not equal AI.
-   **Mixed casual and formal registers.** Often signals a person in a technical field, a young writer, or neurodivergent prose habits.
-   **"Bland" or "robotic" prose.** AI prose has *specific* tells. Generic dryness without those tells is just dry writing.
-   **Formal or academic vocabulary.** AI overuses *specific* fancy words (see §7), not all fancy words.
-   **Letter-style opening or closing.** Salutations and sign-offs predate ChatGPT by centuries.
-   **Common transition words in isolation.** *Additionally*, *moreover*, *consequently* are AI-coded only when piled up.
-   **Curly quotes alone.** Most editors auto-curl by default.
-   **Em dashes alone.** Evidence only when paired with formulaic sales-y rhythm.
-   **One short emphatic sentence.** Flag staccato drama only when several short fragments appear in a row.
-   **"Honestly" or "look" mid-sentence.** The tell is the standalone theatrical opener, not the word itself.
-   **Unsourced claims.** Most of the web is unsourced.
-   **Correct, complex formatting.** Visual editors and templates produce clean output without AI.
-   **Secondhand text.** Do not rewrite watched phrases inside quotations, titles, proper names, or examples where the phrase is being discussed rather than used.

When in doubt, look for **clusters** of tells, not isolated ones. A single em dash means nothing; em dashes plus rule-of-three plus *vibrant tapestry* plus a "Conclusion" section is a confession.

### Signs of human writing (preserve these)

When you see these, lean toward leaving the prose alone:

-   **Specific, unusual, hard-to-fabricate detail.** LLMs round off specifics; humans hoard them.
-   **Mixed feelings and unresolved tension.** LLMs default to clean takes.
-   **Dated, era-bound references.** Slang, memes, or in-jokes tied to a specific year and subculture.
-   **First-person editorial choices the writer can defend.**
-   **Variety in sentence length.** AI writing tends toward an even, mid-length cadence.
-   **Genuine asides, parentheticals, or self-corrections.**
-   **Edits made before November 30, 2022** (ChatGPT's public launch).

## Output

Deliver, in this order:

1.  **Draft rewrite** — the first pass.
2.  **"Still-AI" bullets** — a brief answer to "What makes this so obviously AI generated?" naming any remaining tells.
3.  **Final rewrite** — addresses the tells and contains no em or en dashes.
4.  *(Optional)* **Summary of changes** — a short note on what was removed and why.

If the source was a file and the user asked to save, write the final rewrite back to the file only after confirming.

## Lessons Learned

### Do

-   Match the original's length and coverage. A rewrite that drops paragraphs is a failure, not a "tightening."
-   Look for clusters of tells before rewriting. Isolated patterns are often just normal human prose.
-   Scan the final output for em dashes and en dashes every time. This is the single most reliable tell and the easiest to miss.
-   Preserve specific, hard-to-fabricate detail and mixed feelings. These are the strongest human signals.
-   When a voice sample exists, replace AI patterns with the author's actual habits, not with a generic "natural" default.
-   When simplifying complex technical design (§34), keep the exact technical claim intact. Simplify the wording and structure, never the facts, and make sure both an engineer and a non-technical PM come away with a correct mental model.

### Don't

-   Don't inject opinions or first person into encyclopedic, technical, legal, or reference text. Neutral plain prose *is* the human voice there.
-   Don't rewrite watched phrases when they appear inside quotations, titles, or examples being discussed rather than used.
-   Don't flatten every fancy word. AI overuses *specific* vocabulary, not all sophisticated language.
-   Don't treat a single em dash, curly quote, or "however" as proof of AI.

### Common Failures

-   **Over-compression**: the draft is cleaner but shorter and thinner than the original. Fix by expanding back to full coverage.
-   **Sterile result**: technically clean but voiceless. Apply PERSONALITY AND SOUL when the register allows.
-   **Missed em/en dashes**: always re-scan; spaced em dashes and double hyphens count too.
-   **Pure-filler input**: when the original is all buzzwords with no real content (e.g. "leverage innovative strategies to unlock your full potential"), the "preserve all coverage" rule fights the goal of sounding human, because there is nothing concrete to keep. Any faithful rewrite stays vague. Handle it by offering two versions: a faithful de-slop that keeps the (empty) scope, and a version with an actual concrete point, and flag to the user that the source had no real content.

### When to Ask the User

-   No text or file was provided.
-   The source is a file and it's unclear whether to overwrite it in place.
-   The target register is ambiguous (formal reference vs. personal essay) and it changes whether to add voice.
