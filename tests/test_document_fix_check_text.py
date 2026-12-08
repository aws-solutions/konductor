# SPDX-License-Identifier: Apache-2.0
"""After a document fix and before the re-review, each changed sentence is checked against a source line or the
user's own words, or marked as an assumption, in all three orchestrators."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SENTENCE = (
    "When a document is fixed, whoever makes the fix checks each sentence it changed before the re-review: quote "
    "the line that supports it, from a source file, or from the user's own words in this conversation or quoted in "
    "the fix brief, or mark the "
    "sentence as an assumption, and correct a sentence with neither. A fix brief to the document's owner asks for "
    "this check and quotes the user's words the changed sentences may rest on; when the fix returns, confirm each "
    "changed sentence has a quote or an assumption mark, and give the re-review any that has neither as a finding."
)


def test_every_orchestrator_checks_fix_changed_sentences_inside_item_6():
    # Right after the fix clause, so the check stays between the one fix and the re-review.
    for name in ("konductor", "konductor-mux-orchestrator", "konductor-cmux-orchestrator"):
        spec = json.loads((ROOT / "agents" / f"{name}.agent-spec.json").read_text(encoding="utf-8"))
        prompt = spec["config"]["systemPrompt"]
        assert "(Orchestration Rules rule 5 counts the failed fix). " + SENTENCE in prompt, name
        item_6 = next(line for line in prompt.splitlines() if line.startswith("6. Review ceilings."))
        assert SENTENCE in item_6, name
