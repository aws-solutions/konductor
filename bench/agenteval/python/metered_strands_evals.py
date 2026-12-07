# SPDX-License-Identifier: Apache-2.0
"""Runs the strands-evals command line and writes the Bedrock token usage of the run to the file GEN_USAGE_FILE names.

The generator spends through its own Bedrock client and prints no usage, so the plant generator pilot cannot read what a call
cost. This wrapper counts the usage events (`metadata.usage`) that strands' BedrockModel.stream yields, which also carries
structured output, and writes {inputTokens, outputTokens, cacheRead, cacheWrite} at exit, even when the command fails.
Everything else is the stock command: the same arguments, output and exit code. Without GEN_USAGE_FILE it only runs it.

Needs the Python of the virtualenv that holds strands-agents-evals (see bench/agenteval/python/strands-evals-metered).
"""
import atexit
import json
import os
import sys

TOTALS = {"inputTokens": 0, "outputTokens": 0, "cacheRead": 0, "cacheWrite": 0}
FIELDS = {"inputTokens": "inputTokens", "outputTokens": "outputTokens", "cacheReadInputTokens": "cacheRead", "cacheWriteInputTokens": "cacheWrite"}


def count(usage):
    """Adds one usage dict of a stream's metadata event to TOTALS."""
    for source, target in FIELDS.items():
        value = usage.get(source)
        if isinstance(value, int) and value > 0:
            TOTALS[target] += value


def install():
    """Wraps BedrockModel.stream so every usage event it yields is counted, and passes each event on unchanged."""
    from strands.models.bedrock import BedrockModel

    original = BedrockModel.stream

    async def stream(self, *args, **kwargs):
        async for event in original(self, *args, **kwargs):
            usage = event.get("metadata", {}).get("usage") if isinstance(event, dict) else None
            if isinstance(usage, dict):
                count(usage)
            yield event

    BedrockModel.stream = stream


def write_usage(path):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(TOTALS, f)


def main():
    path = os.environ.get("GEN_USAGE_FILE")
    if path:
        install()
        atexit.register(write_usage, path)
    from strands_evals.cli.main import main as cli_main

    return cli_main()


if __name__ == "__main__":
    sys.exit(main())
