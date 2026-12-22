# SPDX-License-Identifier: Apache-2.0
# The bench CLI without Node on your machine. Build from the repository root:
#   docker build -f bench/clients/container/Dockerfile -t konductor-bench .
# Run (results land in ./out on your machine):
#   docker run --rm -v "$PWD/out:/out" konductor-bench report --run /out/run --json
FROM node:22.12.0-bookworm-slim

# python3 is for the Python client (bench/clients/python) and for task checks that call python3.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/konductor
COPY package.json ./
COPY bench ./bench
# Code bench/ requires from outside it (12-22, DEBT D-418: `--help` stopped on tests/scripts/stats.js): the skill bench
# library and the shared stats helper.
COPY scripts/bench ./scripts/bench
COPY tests/scripts/stats.js ./tests/scripts/stats.js

ENV KONDUCTOR_BENCH_DIR=/opt/konductor/bench \
    PYTHONPATH=/opt/konductor/bench/clients/python

# Run as a normal user. Mount a folder at /out for results.
RUN useradd --create-home bench && mkdir /out && chown bench /out
USER bench
VOLUME ["/out"]

ENTRYPOINT ["node", "/opt/konductor/bench/bench.js"]
