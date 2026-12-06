# SPDX-License-Identifier: Apache-2.0
"""Count words in a text. The task asks the agent to make count_words ignore case and punctuation."""


def count_words(text):
    """Return a dict that maps each word in `text` to how many times it appears."""
    counts = {}
    for word in text.split():
        counts[word] = counts.get(word, 0) + 1
    return counts
