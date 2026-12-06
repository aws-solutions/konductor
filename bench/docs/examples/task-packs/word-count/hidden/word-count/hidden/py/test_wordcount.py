# SPDX-License-Identifier: Apache-2.0
"""Hidden tests for the word-count task. The agent never sees this file; the bench lays it over the agent's files."""

import unittest

from wordcount import count_words


class CountWords(unittest.TestCase):
    def test_ignores_case(self):
        self.assertEqual(count_words("The the THE"), {"the": 3})

    def test_ignores_punctuation(self):
        self.assertEqual(count_words("Hello, world! Hello."), {"hello": 2, "world": 1})

    def test_case_and_punctuation_together(self):
        self.assertEqual(count_words("Yes! yes? YES."), {"yes": 3})

    def test_only_punctuation_is_no_word(self):
        self.assertEqual(count_words("... !!"), {})

    def test_keeps_an_inner_apostrophe(self):
        self.assertEqual(count_words("don't stop, don't"), {"don't": 2, "stop": 1})


if __name__ == "__main__":
    unittest.main()
