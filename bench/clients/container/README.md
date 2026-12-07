# Run the bench without Node

[← cli contract](../../docs/cli-contract.md)

The `Dockerfile` here pins Node 22.12 and copies `bench/`. Its entrypoint is the CLI, so the image takes the same
commands and flags as [the contract](../../docs/cli-contract.md).

```bash
docker build -f bench/clients/container/Dockerfile -t konductor-bench .
docker run --rm konductor-bench --help
docker run --rm -v "$PWD/out:/out" konductor-bench report --run /out/run --json
```

What it does not hold: model logins, `kiro-cli` or other agent programs, and the repository files a Konductor arm
installs (`agents/`, `skills/`). A paid run of such an arm needs those mounted or baked into your own image on top of
this one. Reading results, `report`, `compare`, `judge --plan` and `cap keep-prune` with the stub provider need none of them.

Not built or run in CI yet; the recipe is checked by reading only.
