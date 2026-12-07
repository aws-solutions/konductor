# SPDX-License-Identifier: Apache-2.0
"""Check of metered_strands_evals.install with a fake stream (no model, no network). Run with the Python of the strands-evals venv:
~/strands-evals-venv/bin/python bench/agenteval/test/metered_strands_evals_check.py"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "python"))
import metered_strands_evals as m  # noqa: E402
from strands.models.bedrock import BedrockModel  # noqa: E402


async def fake_stream(self, *args, **kwargs):
    yield {"contentBlockDelta": {}}
    yield {"metadata": {"usage": {"inputTokens": 100, "outputTokens": 7, "cacheReadInputTokens": 3}}}
    yield {"metadata": {"usage": {"inputTokens": 50, "outputTokens": 1}}}


async def run():
    return [e async for e in BedrockModel.stream(object())]


BedrockModel.stream = fake_stream
m.install()
events = asyncio.run(run())
assert len(events) == 3, events
assert m.TOTALS == {"inputTokens": 150, "outputTokens": 8, "cacheRead": 3, "cacheWrite": 0}, m.TOTALS
print("ok")
