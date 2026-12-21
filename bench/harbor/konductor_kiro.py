# SPDX-License-Identifier: Apache-2.0
"""KonductorKiro: Harbor's KiroCli with the bench's pinned binary, a per-trial sign-in copy and an optional konductor.

Used by bench/ops/workspace/run-harbor-pilot.js (row 70) as `--agent bench.harbor.konductor_kiro:KonductorKiro`
with the repo root on PYTHONPATH. Harbor 0.28.0 only. Agent kwargs (all from the launcher, never from a task):

  kiro_pin_dir      host folder holding the pinned `kiro-cli` binary (uploaded, never downloaded)
  kiro_pin_sha256   its SHA-256; the container refuses any other binary
  auth_copy         host path of THIS trial's sign-in copy (the launcher makes it, owner-only, and deletes it after)
  arm               "konductor" or "vanilla"
  konductor_dir     host folder holding the pinned `konductor` release binary (konductor arm only)
  konductor_sha256  its SHA-256
  konductor_src     host folder with v2.1.0's synthed content and MCP server, built from the local tag (konductor arm
                    only); `konductor install --from` reads it, so nothing is fetched from GitHub

The sign-in copy is uploaded into the running container after the image is built, so it is never in an image layer; it
is moved under the agent's HOME (outside /logs, which Harbor copies back), owner-only, and deleted from the container in a
finally block before Harbor removes the container. No key goes into the container's environment.
"""

from pathlib import Path

from pydantic import Field

from harbor.agents.installed.kiro_cli import KiroCli, KiroCliOptions

from bench.harbor import container_steps as steps


class KonductorKiroOptions(KiroCliOptions):
    """The launcher's agent kwargs (Harbor validates every --ak against this model)."""

    kiro_pin_dir: str | None = Field(default=None, description="Host folder with the pinned kiro-cli binary")
    kiro_pin_sha256: str | None = Field(default=None, description="SHA-256 the container checks kiro-cli against")
    auth_copy: str | None = Field(default=None, description="Host path of this trial's sign-in copy")
    arm: str = Field(default="vanilla", description="konductor or vanilla")
    konductor_dir: str | None = Field(default=None, description="Host folder with the konductor release binary")
    konductor_sha256: str | None = Field(default=None, description="SHA-256 the container checks konductor against")
    konductor_src: str | None = Field(default=None, description="Host folder with konductor v2.1.0's content, built from the local tag")


class KonductorKiro(KiroCli):
    """Harbor KiroCli with the bench's pinned binary, sign-in copy and konductor arm (see the module docstring)."""

    options_model = KonductorKiroOptions

    def __init__(self, *args, kiro_pin_dir=None, kiro_pin_sha256=None, auth_copy=None, arm="vanilla",
                 konductor_dir=None, konductor_sha256=None, konductor_src=None, **kwargs):
        super().__init__(*args, **kwargs)
        if arm not in ("konductor", "vanilla"):
            raise ValueError(f"arm must be konductor or vanilla, not {arm!r}")
        if not kiro_pin_dir or not kiro_pin_sha256 or not auth_copy:
            raise ValueError("kiro_pin_dir, kiro_pin_sha256 and auth_copy are required")
        if arm == "konductor" and (not konductor_dir or not konductor_sha256 or not konductor_src):
            raise ValueError("the konductor arm needs konductor_dir, konductor_sha256 and konductor_src")
        self._pin_dir = Path(kiro_pin_dir)
        self._pin_sha = kiro_pin_sha256
        self._auth_copy = Path(auth_copy)
        self._arm = arm
        self._konductor_dir = Path(konductor_dir) if konductor_dir else None
        self._konductor_sha = konductor_sha256
        self._konductor_src = Path(konductor_src) if konductor_src else None

    @staticmethod
    def name() -> str:
        return "konductor-kiro"

    @classmethod
    def check_model_credentials(cls, connection, *, kwargs, env, explicit_env=None) -> None:
        # No KIRO_API_KEY by design: the trial's sign-in copy authenticates (Harbor's base default: native login).
        if not kwargs.get("auth_copy"):
            raise ValueError("konductor-kiro needs auth_copy, the trial's sign-in copy")

    async def install(self, environment) -> None:
        # The pinned binary only: no `curl | bash` of the latest release.
        await environment.upload_dir(self._pin_dir, steps.PIN_DIR)
        await self.exec_as_agent(environment, command=steps.pin_check(self._pin_sha))

    async def configure(self, environment) -> None:
        # Harbor's skills and MCP hooks stay off for both arms; konductor brings its own skills.
        if self._arm == "konductor":
            await environment.upload_dir(self._konductor_dir, steps.KONDUCTOR_DIR)
            await environment.upload_dir(self._konductor_src, steps.KONDUCTOR_SRC)
            await self.exec_as_agent(environment, command=steps.konductor_install(self._konductor_sha))

    async def run(self, instruction, environment, context) -> None:
        self._instruction = instruction
        output_path = (self.environment_logs_dir / self._OUTPUT_FILENAME).as_posix()
        try:
            await environment.upload_file(self._auth_copy, steps.AUTH_UPLOAD)
            await self.exec_as_agent(environment, command=steps.place_auth())
            # The konductor arm runs konductor's own orchestrator; installing it alone leaves Kiro on its default agent.
            agent = "konductor" if self._arm == "konductor" else None
            await self.exec_as_agent(environment, command=steps.chat(instruction, output_path, self._model_arg(), agent=agent))
        finally:
            await self.exec_as_agent(environment, command=steps.remove_auth())
