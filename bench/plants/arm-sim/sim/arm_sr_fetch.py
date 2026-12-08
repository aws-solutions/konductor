# SPDX-License-Identifier: Apache-2.0
"""Fetches the SO-101 model files once, before any gateway starts (DEBT D-431).

The gateway runs with an almost empty environment, where the model download of `robot_descriptions` fails and can leave a
broken clone in its default cache. So the runner calls this first, with its own environment, into one pinned cache:
`ROBOT_DESCRIPTIONS_CACHE` when set, else DEFAULT_CACHE. The runner then passes that variable to every gateway, which finds
the files there and fetches nothing.

`python -m sim.arm_sr_fetch` prints `{"cache", "model"}` as JSON and exits 0, or prints why it could not on stderr and exits 3.
"""
import json
import os
import subprocess
import sys
from contextlib import redirect_stdout

# bench/physical, where `python -m sim.<module>` resolves (this file is bench/plants/arm-sim/sim/arm_sr_fetch.py).
PHYSICAL_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "physical")
FETCH_TIMEOUT_S = 600
CACHE_ENV = "ROBOT_DESCRIPTIONS_CACHE"
DEFAULT_CACHE = os.path.join(os.path.expanduser("~"), ".cache", "konductor-arm", "robot-descriptions")
EXIT_FETCH_FAILED = 3


class FetchError(RuntimeError):
    """The SO-101 model files are not in the cache and could not be fetched."""


def cache_dir(env):
    """The pinned cache folder: env's ROBOT_DESCRIPTIONS_CACHE, else DEFAULT_CACHE."""
    return env.get(CACHE_ENV) or DEFAULT_CACHE


def _load_model():
    """The SO-101 model file path, fetched into the cache when it is not there yet (imported here: it needs strands-robots)."""
    from .arm_body_sr import load_description

    return load_description().describe()["model"]


def prefetch(cache, load=_load_model):
    """Makes sure the SO-101 model files are in `cache` and returns the model file path. `load` does the fetch (tests pass a fake).

    The library's progress lines go to stderr, so a caller can read stdout as JSON. Raises FetchError with the cache and the
    cause when the files cannot be fetched (offline, no access to GitHub) or strands-robots is missing.
    """
    os.makedirs(cache, exist_ok=True)
    os.environ[CACHE_ENV] = cache
    try:
        with redirect_stdout(sys.stderr):
            return load()
    except ImportError as e:
        raise FetchError(f"the SO-101 body needs strands-robots[mujoco]==0.6.0 and mujoco==3.13.0 in this Python ({e})") from None
    except Exception as e:  # git and the library raise many types; each is the same failure here
        raise FetchError(
            f"the SO-101 model files are not in {cache} and could not be fetched (offline, or no access to github.com?): {e}. "
            f"Run this again when online, or set {CACHE_ENV} to a folder that already holds them"
        ) from None


def fetch_with(python, env=os.environ):
    """Runs this module's `main` in `python` (a gateway's interpreter, which has strands-robots) and sets env's cache to the
    folder it fetched into, so every gateway started after it finds the files. Returns `{cache, model}`.

    The same step the Node runner takes (runner/lib/plant/sr-model.js), for Python launchers such as truth_table_run.py.
    Raises FetchError with that Python's reason (offline, no strands-robots) or when it cannot be run at all.
    """
    try:
        r = subprocess.run([python, "-m", "sim.arm_sr_fetch"], cwd=PHYSICAL_DIR, env={**os.environ, **env}, capture_output=True, text=True, timeout=FETCH_TIMEOUT_S, check=False)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise FetchError(f"could not run {python} -m sim.arm_sr_fetch to fetch the SO-101 model: {e}") from None
    if r.returncode != 0:
        raise FetchError((r.stderr.strip().splitlines() or [f"sim.arm_sr_fetch exited {r.returncode}"])[-1])
    out = json.loads(r.stdout)
    env[CACHE_ENV] = out["cache"]
    return out


def main(argv=None, load=_load_model):
    """Prefetches into the pinned cache; prints `{"cache", "model"}` and returns 0, or prints the reason and returns 3."""
    del argv  # no arguments: the cache comes from the environment
    cache = cache_dir(os.environ)
    try:
        model = prefetch(cache, load=load)
    except FetchError as e:
        print(f"arm_sr_fetch: {e}", file=sys.stderr)
        return EXIT_FETCH_FAILED
    print(json.dumps({"cache": cache, "model": model}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
