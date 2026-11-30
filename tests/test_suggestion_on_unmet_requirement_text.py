# SPDX-License-Identifier: Apache-2.0
"""A review SUGGESTION that says a requirement of the request is unmet counts as IMPORTANT, in all three orchestrators."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SENTENCE = (
    "List SUGGESTIONs for the user; never put them in a fix brief. "
    "A SUGGESTION that says a requirement of the request is unmet is IMPORTANT."
)


def test_every_orchestrator_raises_an_unmet_requirement_to_important():
    for name in ("konductor", "konductor-mux-orchestrator", "konductor-cmux-orchestrator"):
        spec = json.loads((ROOT / "agents" / f"{name}.agent-spec.json").read_text(encoding="utf-8"))
        assert SENTENCE in spec["config"]["systemPrompt"], name
