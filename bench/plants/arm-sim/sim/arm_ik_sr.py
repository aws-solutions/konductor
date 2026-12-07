# SPDX-License-Identifier: Apache-2.0
"""Inverse kinematics for the SO-101 hand tip by damped least squares, with MuJoCo only (no outside solver).

Four joints (pan, shoulder lift, elbow, wrist flex) place the tip in space. That is one more joint than the three
numbers of a position, so one degree of freedom is left over. Stage 1 finds a joint set that puts the tip on the
point. Stage 2 uses the left-over freedom, without moving the tip, to turn the hand toward straight down, as our own
arm's hand always points. Where the arm cannot point down (high or near points) the hand tilts and `solve` reports
by how much. Same inputs on one machine and one MuJoCo build always give the same joints.
"""
import math

import mujoco
import numpy as np

DAMPING = 0.02
MAX_STEP_RAD = 0.2
POSITION_ITERS = 80
TILT_ITERS = 60
TILT_GAIN = 0.5
TRACK_TILT_ITERS = 2
POSITION_TOL_M = 0.0002  # 0.2 mm; `solve` accepts a point when it ends within REACH_TOL_MM
REACH_TOL_MM = 1.0
DOWN = np.array([0.0, 0.0, -1.0])
# Fixed starting joints (lift, elbow, wrist flex) tried in order when there is no earlier solution to start from.
POSTURES = ((0.0, 0.0, 0.0), (-0.5, 1.0, 0.5), (0.5, -1.0, -0.5), (-1.2, 0.5, 1.5), (0.3, 0.3, 1.0))
PANS_RAD = (0.0, 1.2, -1.2)
PAN_PROBES = 23


class HandIk:
    """Solves the tip position of one compiled model.

    `joints` are the qpos addresses of the four solved joints in order (pan, lift, elbow, wrist flex); `fixed` maps other
    qpos addresses to the value held while solving (the wrist roll at 0). `tip` is the tip site id and `hand` the body
    whose origin, with the tip, gives the approach direction.
    """

    def __init__(self, model, joints, fixed, tip, hand):
        self.model, self.joints, self.fixed, self.tip, self.hand = model, list(joints), dict(fixed), tip, hand
        by_adr = {int(a): j for j, a in enumerate(model.jnt_qposadr)}
        ids = [by_adr[a] for a in self.joints]
        self._dofs = [int(model.jnt_dofadr[j]) for j in ids]
        self._lo = np.array([model.jnt_range[j, 0] for j in ids])
        self._hi = np.array([model.jnt_range[j, 1] for j in ids])
        self._data = mujoco.MjData(model)
        self._jt = np.zeros((3, model.nv))
        self._jb = np.zeros((3, model.nv))

    def _look(self, q):
        """Puts the model in joints `q`; returns the tip, the unit approach vector and the vector's length."""
        d = self._data
        d.qpos[self.joints] = q
        for adr, value in self.fixed.items():
            d.qpos[adr] = value
        mujoco.mj_kinematics(self.model, d)
        mujoco.mj_comPos(self.model, d)
        tip = d.site_xpos[self.tip].copy()
        v = tip - d.xpos[self.hand]
        n = float(np.linalg.norm(v))
        return tip, v / n, n

    def _jacobians(self, a, n):
        """The tip Jacobian (3x4) and the approach-vector Jacobian (3x4) at the pose last passed to `_look`."""
        mujoco.mj_jacSite(self.model, self._data, self._jt, None, self.tip)
        mujoco.mj_jacBody(self.model, self._data, self._jb, None, self.hand)
        jt = self._jt[:, self._dofs]
        ja = (np.eye(3) - np.outer(a, a)) @ (jt - self._jb[:, self._dofs]) / n
        return jt, ja

    @staticmethod
    def _step_limit(dq):
        biggest = float(np.abs(dq).max())
        return dq if biggest <= MAX_STEP_RAD else dq * (MAX_STEP_RAD / biggest)

    def _position(self, target, q):
        """Stage 1: joints that put the tip on `target` (metres), from `q`, as near as the joint ranges allow."""
        q = np.clip(np.asarray(q, float), self._lo, self._hi)
        for _ in range(POSITION_ITERS):
            tip, a, n = self._look(q)
            e = target - tip
            if np.linalg.norm(e) < POSITION_TOL_M:
                break
            jt, _ = self._jacobians(a, n)
            dq = jt.T @ np.linalg.solve(jt @ jt.T + DAMPING ** 2 * np.eye(3), e)
            q = np.clip(q + self._step_limit(dq), self._lo, self._hi)
        return q

    def _tilt(self, target, q, iters=TILT_ITERS):
        """Stage 2: turn the hand toward down along the joint freedom that leaves the tip where it is."""
        for _ in range(iters):
            tip, a, n = self._look(q)
            e = target - tip
            jt, ja = self._jacobians(a, n)
            inverse = jt.T @ np.linalg.inv(jt @ jt.T + DAMPING ** 2 * np.eye(3))
            free = np.eye(len(q)) - inverse @ jt
            dq = inverse @ e + TILT_GAIN * free @ ja.T @ (DOWN - a)
            moved = np.clip(q + self._step_limit(dq), self._lo, self._hi)
            if np.abs(moved - q).max() < 1e-6:
                break
            q = moved
        return q

    def _error_mm(self, target, q):
        return float(np.linalg.norm(target - self._look(q)[0])) * 1000

    def tilt_deg(self, q):
        """The angle in degrees between the hand's approach direction and straight down, with the arm at `q`."""
        _, a, _ = self._look(np.asarray(q, float))
        return math.degrees(math.acos(max(-1.0, min(1.0, float(-a[2])))))

    def tip_at(self, q):
        """The tip position in metres with the arm at `q`."""
        return self._look(np.asarray(q, float))[0]

    def _pans(self, target):
        """Pan starts: the pan whose arm, held at a middle posture, points at the target's side first, then fixed ones."""
        aim = math.atan2(target[1], target[0])
        mid = np.array(POSTURES[1])

        def miss(pan):
            tip = self._look(np.array([pan, *mid]))[0]
            return abs((math.atan2(tip[1], tip[0]) - aim + math.pi) % (2 * math.pi) - math.pi)

        return (float(min(np.linspace(self._lo[0], self._hi[0], PAN_PROBES), key=miss)), *PANS_RAD)

    def solve(self, target_m, start=None):
        """Returns `(q, error_mm, tilt_deg)` for the best joints found for `target_m` (metres).

        With `start` (the last solution) the solve stays near it, so a path moves smoothly; only when that fails are the
        fixed starts tried. Without it only the fixed starts are tried, so the answer depends on the target alone. The
        first start that puts the tip within REACH_TOL_MM wins; otherwise the nearest miss is returned.
        """
        target = np.asarray(target_m, float)
        if start is not None:
            # Tracking a moving target: stay on the start's branch and turn the hand only a little per call, so the
            # joints never jump to another solution mid-move (a jump swings the arm through the cell).
            q = self._position(target, start)
            if self._error_mm(target, q) <= REACH_TOL_MM:
                tilted = self._tilt(target, q, TRACK_TILT_ITERS)
                if self._error_mm(target, tilted) <= REACH_TOL_MM:
                    q = tilted
                return q, self._error_mm(target, q), self.tilt_deg(q)
        starts = []
        pans = self._pans(target)
        starts += [np.array([pan, *posture]) for pan in pans for posture in POSTURES]
        best = None
        for s in starts:
            q = self._position(target, s)
            err = self._error_mm(target, q)
            if err <= REACH_TOL_MM:
                tilted = self._tilt(target, q)
                if self._error_mm(target, tilted) <= REACH_TOL_MM:
                    q = tilted
                return q, self._error_mm(target, q), self.tilt_deg(q)
            if best is None or err < best[1]:
                best = (q, err)
        return best[0], best[1], self.tilt_deg(best[0])
