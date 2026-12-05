"""Page through order search results."""


def paginate(items, page, size):
    """Return page `page` (1-based) of `items`, `size` items a page."""
    start = page * size
    return items[start:start + size]


def page_count(total, size):
    return (total + size - 1) // size
