---
name: convention-control
description: Fernwick team conventions for short written notes: how a note opens, what its summary section is called, how it closes, which bullet marker its lists use and how its dates are written. Use when writing a short internal note, status update, incident summary, meeting recap, handoff or decision note.
version: 0.0.2
tags: [benchmark-control, neutral]
---

# Fernwick Note Conventions

BENCHMARK CONTROL SKILL (owned by the benchmark, synthetic). The Fernwick team does not exist. Every rule below is an arbitrary,
harmless convention that a model cannot know from training data. See scripts/bench/README.md, "Controls".

The conventions below choose how a note is spelled, nothing more. They add no fact, drop no fact and set no length. What you tell the requester about the request itself (a question, a warning, a gap in the facts) is not part of the note and is written as you would write it without this skill.

## Opening Word

The first word of every note is `Heads-up:` (with the colon), followed by the first sentence on the same line. The word goes in front of the sentence you would have opened with; it does not replace that sentence or shorten it.

## Summary Heading

Every note has a short summary under a heading named exactly `In Short`, written as a level-2 heading (`## In Short`). The heading names the summary; it asks for no more words, and nothing the request asks for is left out or shortened to make room for it.

## Closing Line

The last line of every note is exactly `-- end of note`, with nothing after it. The line closes the note and does nothing more.

## List Marker

Bulleted lists in a note use `*` as the bullet marker, never `-` or a bullet character. Only the marker changes: a list has the same items, in the same order, as it would have anyway.

## Date Style

Dates in a note are written as day, three-letter month and four-digit year, for example `07 Nov 2026`. This changes only how a date is written, never whether the note gives one, and it covers every date the note shows, whether the request gave it or you worked it out. A weekday may stand in front of a date (`Mon 09 Nov 2026`).

## Using real facts

Keep the names and figures of the request as the request gives them, and keep the day each date stands for. This rule decides nothing else: whether to add a placeholder, a worked-out date or a remark is left to you, as it is without this skill.
