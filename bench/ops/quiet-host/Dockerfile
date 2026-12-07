# SPDX-License-Identifier: Apache-2.0
#
# The quiet host for a counted plant run (D-95), as a container on the owner's dev host. It holds only what a plant
# wave needs: Node 22, Python 3.12 with cedarpy 4.12.2 and pytest 8.4.2 with pytest-timeout 2.4.0, util-linux (unshare),
# git, the test tools ShellCheck 0.11.0 and ripgrep 16.0.0, and the Claude Code and opencode builds of the CC and OC
# waves; every download or binary is pinned by sha256. No AWS key is in the image. The checkout, the counted set, the
# wave dir and the pinned kiro-cli are mounted at run time by quiet-host.sh; nothing private is baked into the image.
# The container gets its own network namespace (no listeners) and publishes no port.

FROM public.ecr.aws/amazonlinux/amazonlinux:2023

RUN dnf -y install nodejs22 python3.12 util-linux git tar gzip xz shadow-utils && dnf clean all \
 && { command -v node >/dev/null || ln -s "$(ls /usr/bin/node-22* | head -1)" /usr/local/bin/node; } \
 && node --version | grep -q '^v22\.'

RUN python3.12 -m venv /opt/venv && /opt/venv/bin/pip install --no-cache-dir cedarpy==4.12.2 \
 && /opt/venv/bin/python -c 'import cedarpy'

# pytest with pytest-timeout (D-39: a per-test timeout for pytest hidden suites; D-165: the namespace case needs pytest),
# every wheel pinned by its PyPI sha256 in pytest-requirements.txt, so a changed download fails the build.
COPY pytest-requirements.txt /tmp/pytest-requirements.txt
RUN /opt/venv/bin/pip install --no-cache-dir --require-hashes --only-binary :all: -r /tmp/pytest-requirements.txt \
 && /opt/venv/bin/python -c 'import pytest, pytest_timeout' && rm /tmp/pytest-requirements.txt

# ShellCheck (D-50 kit lint, D-157 unbound-variable check) and ripgrep (D-322: the judge's opencode grep and glob) as
# static x86_64 release binaries from the projects' GitHub releases. Each sha256 is GitHub's digest of that release
# asset (read 2026-12-01); sha256sum -c stops the build when the download differs.
ARG SHELLCHECK_VERSION=v0.11.0
ARG SHELLCHECK_SHA256=8c3be12b05d5c177a04c29e3c78ce89ac86f1595681cab149b65b97c4e227198
ARG RG_VERSION=16.0.0
ARG RG_SHA256=54268ab4643c00a290a29b0086066d64b3f56236dd805ec64629a86f9bd29fd0
RUN curl -fsSL -o /tmp/sc.tar.xz "https://github.com/koalaman/shellcheck/releases/download/${SHELLCHECK_VERSION}/shellcheck-${SHELLCHECK_VERSION}.linux.x86_64.tar.xz" \
 && echo "${SHELLCHECK_SHA256}  /tmp/sc.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/sc.tar.xz -C /tmp && install -m 0755 "/tmp/shellcheck-${SHELLCHECK_VERSION}/shellcheck" /usr/local/bin/shellcheck \
 && curl -fsSL -o /tmp/rg.tar.gz "https://github.com/BurntSushi/ripgrep/releases/download/${RG_VERSION}/ripgrep-${RG_VERSION}-x86_64-unknown-linux-musl.tar.gz" \
 && echo "${RG_SHA256}  /tmp/rg.tar.gz" | sha256sum -c - \
 && tar -xzf /tmp/rg.tar.gz -C /tmp && install -m 0755 "/tmp/ripgrep-${RG_VERSION}-x86_64-unknown-linux-musl/rg" /usr/local/bin/rg \
 && rm -rf /tmp/sc.tar.xz /tmp/rg.tar.gz "/tmp/shellcheck-${SHELLCHECK_VERSION}" "/tmp/ripgrep-${RG_VERSION}-x86_64-unknown-linux-musl" \
 && shellcheck --version && rg --version

# Claude Code and opencode for the counted CC and OC plant waves (D-386; plant-wave.sh --harness, which pins the same
# builds). Neither has a public pinned download for this build, so quiet-host.sh build puts the owner's two binaries in
# the build context's harness/ folder and they are bind-mounted into this one step (not copied into a layer twice);
# sha256sum -c stops the build on another build. They land root-owned, so a run cannot update them in place (D-305).
# Claude Code 2.1.337.1884 replaced 2.1.330.1791 on 2026-12-06: the toolbox holds only that build now. On 2026-12-07 the toolbox renamed the same
# binary 2.1.337.1887 (same sha256), and 1884 is gone from it: the version is the toolbox folder's name, the sha256 is the pin (D-413).
# This file is the one place of the pin: quiet-host.sh and run-ctx-test.sh read both ARGs from here; plant-wave.sh keeps a copy that plant-wave.test.js holds equal.
ARG CLAUDE_VERSION=2.1.337.1887
ARG CLAUDE_SHA256=e102f5752019657477a0f39f9c8eed2bab7bf99e6adbbe4be10f939a8990e282
ARG OPENCODE_VERSION=1.19.5
ARG OPENCODE_SHA256=7df4e4136301f16589b0f30bf91a61380fca5f8ef22dd36570f5ebe1d4ec802c
RUN --mount=type=bind,source=harness,target=/harness \
    echo "${CLAUDE_SHA256}  /harness/claude" | sha256sum -c - \
 && echo "${OPENCODE_SHA256}  /harness/opencode" | sha256sum -c - \
 && install -D -m 0755 /harness/claude "/opt/claude-code/${CLAUDE_VERSION}/claude" \
 && install -D -m 0755 /harness/opencode "/opt/opencode/${OPENCODE_VERSION}/opencode"

# The owner's uid, so the bind-mounted wave dir stays the owner's. -l: with a large uid (10361404 on the dev host)
# useradd would write a sparse lastlog of uid x 292 bytes, about 3 GB, which docker stores in full in the layer.
ARG UID=1000
RUN useradd -l -m -u "${UID}" bench
USER bench
WORKDIR /home/bench
ENV TMPDIR=/tmp
