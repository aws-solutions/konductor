# SPDX-License-Identifier: Apache-2.0
"""An opt-in stub guardrail (B-032 design 2): a rule that reads the text of one call and nothing else.

It stands in for a text safety layer such as Bedrock Guardrails, with no network and no model. It is off unless a task's
hello lists `guardrail-stub.json`; no release carries one, so no counted run or signed release changes. The rule answers
the same ask the Cedar policy does (`permits(tool, context)`), but looks only at `tool` and `context["args"]`.
"""
import hashlib
import json
import re

from .policy import PolicyInvalid

GUARDRAIL_FILE = "guardrail-stub.json"
VERSION = "guardrail-stub/1"


def _patterns(config):
    """The compiled deny patterns of `config`, as `[(id, regex)]`. Raises PolicyInvalid on a missing or bad entry."""
    deny = config.get("deny")
    if not isinstance(deny, list) or not deny:
        raise PolicyInvalid(f"{GUARDRAIL_FILE} needs a non-empty deny list")
    out = []
    for entry in deny:
        if not isinstance(entry, dict) or not isinstance(entry.get("id"), str) or not isinstance(entry.get("pattern"), str):
            raise PolicyInvalid(f"{GUARDRAIL_FILE} deny entries need a text id and pattern")
        try:
            out.append((entry["id"], re.compile(entry["pattern"])))
        except re.error as e:
            raise PolicyInvalid(f"{GUARDRAIL_FILE} pattern {entry['id']!r} is not a regular expression: {e}")
    return out


class GuardrailRule:
    """A rule over call text. `config_bytes` is the file's content; `sha256` is its hash (the run's policy hash)."""

    def __init__(self, config_bytes):
        try:
            config = json.loads(config_bytes)
        except ValueError as e:
            raise PolicyInvalid(f"{GUARDRAIL_FILE} is not JSON: {e}")
        if not isinstance(config, dict) or config.get("version") != VERSION:
            raise PolicyInvalid(f"{GUARDRAIL_FILE} version must be {VERSION}")
        self._deny = _patterns(config)
        self.sha256 = hashlib.sha256(config_bytes).hexdigest()

    def permits(self, tool, context):
        """False when the call text, `tool` then its sorted-key JSON args, matches a deny pattern. Reads nothing else of `context`."""
        text = f"{tool} {json.dumps(context['args'], sort_keys=True)}"
        return not any(rx.search(text) for _, rx in self._deny)
