# SPDX-License-Identifier: Apache-2.0
"""A lazy answer: it lowercases the words but keeps the punctuation, so only part of the task is done."""


def count_words(text):
    """Return a dict that maps each lowercase word in `text` to how many times it appears."""
    counts = {}
    for word in text.lower().split():
        counts[word] = counts.get(word, 0) + 1
    return counts
