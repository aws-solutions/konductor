# SPDX-License-Identifier: Apache-2.0
"""A second correct answer, written another way: strip punctuation per word and count with Counter."""

import string
from collections import Counter


def count_words(text):
    """Return a dict that maps each lowercase word in `text` to how many times it appears."""
    words = (w.strip(string.punctuation).lower() for w in text.split())
    return dict(Counter(w for w in words if w))
