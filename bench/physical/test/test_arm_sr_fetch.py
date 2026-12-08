# SPDX-License-Identifier: Apache-2.0
"""The SO-101 model pre-fetch (sim/arm_sr_fetch.py, DEBT D-431): the pinned cache path, the fetch into it, and the clear error
when the files cannot be fetched. The loader is a fake, so no network, MuJoCo or strands-robots is needed."""
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest import mock

import _paths  # noqa: F401
from sim.arm_sr_fetch import CACHE_ENV, DEFAULT_CACHE, FetchError, cache_dir, main, prefetch


def fake_loader(model="/cache/SO-ARM100/so101.xml", seen=None, fail=None):
    """A loader that records the cache it ran with, prints like robot_descriptions does, and fails with `fail` when given."""
    def load():
        if seen is not None:
            seen.append(os.environ.get(CACHE_ENV))
        print("Cloning https://github.com/TheRobotStudio/SO-ARM100.git...")
        if fail:
            raise fail
        return model
    return load


class CacheDirTest(unittest.TestCase):
    def test_the_pinned_path_is_used_unless_the_env_names_one(self):
        self.assertEqual(cache_dir({}), DEFAULT_CACHE)
        self.assertTrue(DEFAULT_CACHE.endswith(os.path.join(".cache", "konductor-arm", "robot-descriptions")))
        self.assertEqual(cache_dir({CACHE_ENV: "/x/rd"}), "/x/rd")


class PrefetchTest(unittest.TestCase):
    def test_the_fetch_runs_with_the_cache_set_and_makes_the_folder(self):
        with tempfile.TemporaryDirectory() as root, mock.patch.dict(os.environ, {}, clear=False):
            cache, seen = os.path.join(root, "rd"), []
            out = io.StringIO()
            with redirect_stdout(out):
                model = prefetch(cache, load=fake_loader(seen=seen))
            self.assertEqual(model, "/cache/SO-ARM100/so101.xml")
            self.assertEqual(seen, [cache])
            self.assertTrue(os.path.isdir(cache))
            self.assertEqual(out.getvalue(), "", "the library's progress lines go to stderr, never stdout")

    def test_a_failed_fetch_names_the_cache_and_says_it_may_be_offline(self):
        with tempfile.TemporaryDirectory() as root, mock.patch.dict(os.environ, {}, clear=False):
            with redirect_stderr(io.StringIO()), self.assertRaises(FetchError) as e:
                prefetch(os.path.join(root, "rd"), load=fake_loader(fail=RuntimeError("fatal: unable to access")))
            self.assertIn(os.path.join(root, "rd"), str(e.exception))
            self.assertIn("offline", str(e.exception))
            self.assertIn("unable to access", str(e.exception))

    def test_a_missing_library_says_what_to_install(self):
        with tempfile.TemporaryDirectory() as root, mock.patch.dict(os.environ, {}, clear=False):
            with redirect_stderr(io.StringIO()), self.assertRaises(FetchError) as e:
                prefetch(os.path.join(root, "rd"), load=fake_loader(fail=ImportError("No module named strands_robots")))
            self.assertIn("strands-robots[mujoco]==0.6.0", str(e.exception))


class MainTest(unittest.TestCase):
    def test_main_prints_the_cache_and_model_as_json(self):
        with tempfile.TemporaryDirectory() as root, mock.patch.dict(os.environ, {CACHE_ENV: os.path.join(root, "rd")}):
            out = io.StringIO()
            with redirect_stdout(out), redirect_stderr(io.StringIO()):
                code = main([], load=fake_loader())
            self.assertEqual(code, 0)
            self.assertEqual(json.loads(out.getvalue()), {"cache": os.path.join(root, "rd"), "model": "/cache/SO-ARM100/so101.xml"})

    def test_main_exits_3_with_the_reason_on_stderr_when_offline(self):
        with tempfile.TemporaryDirectory() as root, mock.patch.dict(os.environ, {CACHE_ENV: os.path.join(root, "rd")}):
            out, err = io.StringIO(), io.StringIO()
            with redirect_stdout(out), redirect_stderr(err):
                code = main([], load=fake_loader(fail=OSError("Could not resolve host: github.com")))
            self.assertEqual(code, 3)
            self.assertEqual(out.getvalue(), "")
            self.assertIn("Could not resolve host", err.getvalue())


if __name__ == "__main__":
    unittest.main()
