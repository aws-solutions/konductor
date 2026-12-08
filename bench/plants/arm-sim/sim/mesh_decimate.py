# SPDX-License-Identifier: Apache-2.0
"""Fewer triangles for a mesh, by vertex clustering (B-045): the SO-101's parts are 320 thousand triangles, far too many to
inline in a static page and to sort on every frame. Needs numpy, imported by the caller's path only."""
import numpy as np

# The grid sizes tried, finest first: the first one whose result fits the budget is used.
GRID_STEPS = (256, 192, 128, 96, 64, 48, 32, 24, 16, 12, 8, 6, 4, 3, 2)


def _cluster(verts, faces, cells, lo, size):
    """`(verts, faces)` with every vertex in one grid cell merged into their mean; triangles that collapse are dropped."""
    cell = np.minimum(((verts - lo) / size * cells).astype(np.int64), cells - 1)
    keys, inverse = np.unique(cell, axis=0, return_inverse=True)
    inverse = inverse.reshape(-1)
    merged = np.zeros((len(keys), 3))
    np.add.at(merged, inverse, verts)
    merged /= np.bincount(inverse, minlength=len(keys))[:, None]
    tri = inverse[faces]
    keep = (tri[:, 0] != tri[:, 1]) & (tri[:, 1] != tri[:, 2]) & (tri[:, 0] != tri[:, 2])
    return merged, tri[keep]


def decimate(verts, faces, max_faces):
    """`(verts, faces)` of a mesh with at most `max_faces` triangles, the same shape and turn of faces as far as a grid keeps it.

    `verts` is (n, 3) floats, `faces` (m, 3) indices. A mesh already within the budget is returned unchanged. Vertices no
    triangle uses are dropped, so the indices stay dense.
    """
    verts, faces = np.asarray(verts, float), np.asarray(faces, np.int64)
    if len(faces) <= max_faces:
        return verts, faces
    lo = verts.min(axis=0)
    size = max(float((verts.max(axis=0) - lo).max()), 1e-9)
    for cells in GRID_STEPS:
        out_verts, out_faces = _cluster(verts, faces, cells, lo, size)
        if len(out_faces) <= max_faces:
            break
    used, dense = np.unique(out_faces, return_inverse=True)
    return out_verts[used], dense.reshape(-1, 3)
