# SPDX-License-Identifier: Apache-2.0
"""The SO-101 cell as one self-contained MJCF text for the 3D replay page (B-045).

`arm_body_sr` builds the cell with the SO-101 from `strands-robots`, whose parts are STL files. The page has no files, so each
mesh is written into the text as vertices and faces (`vertex` and `face` of a `<mesh>`), thinned by `mesh_decimate` to
`MESH_MAX_FACES` triangles. Needs MuJoCo, numpy and `strands-robots[mujoco]==0.6.0` (Python 3.12); `arm_replay3d` imports this
module only for an `sr` run, so the default arm needs none of them.
"""
import re

import mujoco
import numpy as np

from .arm_body_sr import _cell_spec
from .mesh_decimate import decimate

# Triangles kept per mesh. 13 meshes, 17 drawn parts: about 25 thousand triangles in all, a few MB of text.
MESH_MAX_FACES = 1500
# A file mesh as MuJoCo writes it: `<mesh name="..." content_type="model/stl" file="....stl"/>` (name first).
# The page's MuJoCo is 3.13.0, older than the Python one that writes `input="pos"` on the SO-101's actuators, and it refuses
# that attribute. The gain and bias it stands for are written out beside it, and the replay never uses an actuator.
ACTUATOR_INPUT = re.compile(r' input="[^"]*"')
MESH_TAG = re.compile(r'<mesh name="([^"]+)"[^>]*\bfile="[^"]*"[^>]*/>')


def _asset_vertices(model, mesh_id):
    """The mesh's vertices as the asset file has them: MuJoCo stores them moved into the part's inertia frame (`mesh_pos`, `mesh_quat`)."""
    first = model.mesh_vertadr[mesh_id]
    verts = model.mesh_vert[first : first + model.mesh_vertnum[mesh_id]].astype(float)
    rot = np.zeros(9)
    mujoco.mju_quat2Mat(rot, model.mesh_quat[mesh_id])
    return verts @ rot.reshape(3, 3).T + model.mesh_pos[mesh_id]


def _asset_faces(model, mesh_id):
    first = model.mesh_faceadr[mesh_id]
    return model.mesh_face[first : first + model.mesh_facenum[mesh_id]].astype(np.int64)


def sr_cell_xml(block_xy_mm, max_faces=MESH_MAX_FACES):
    """The SO-101 cell with the block at `block_xy_mm`, every mesh inlined and thinned to `max_faces` triangles."""
    spec = _cell_spec(block_xy_mm)
    model = spec.compile()
    xml = spec.to_xml()

    def inline(match):
        mesh_id = model.mesh(match.group(1)).id
        verts, faces = decimate(_asset_vertices(model, mesh_id), _asset_faces(model, mesh_id), max_faces)
        numbers = lambda a, fmt: " ".join(fmt % v for v in a.reshape(-1))  # noqa: E731
        return f'<mesh name="{match.group(1)}" vertex="{numbers(np.round(verts, 6), "%g")}" face="{numbers(faces, "%d")}"/>'

    return ACTUATOR_INPUT.sub("", MESH_TAG.sub(inline, xml))
