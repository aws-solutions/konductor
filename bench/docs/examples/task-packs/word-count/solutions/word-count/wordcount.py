# SPDX-License-Identifier: Apache-2.0
"""Count words in a text, ignoring case and punctuation (the reference answer)."""

import re


def count_words(text):
    """Return a dict that maps each lowercase word in `text` to how many times it appears."""
    counts = {}
    for word in re.findall(r"[a-z0-9']+", text.lower()):
        word = word.strip("'")
        if word:
            counts[word] = counts.get(word, 0) + 1
    return counts
