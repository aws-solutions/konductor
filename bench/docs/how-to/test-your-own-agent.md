# Test your own agent

[← bench home](../../README.md) · [run your scenarios](benchmark-an-agent.md) · [method](../method.md) · [bring your own tasks](bring-your-own-tasks.md) · [write a plugin](../write-a-plugin.md)

This page is for you if your agent is not Konductor and not one of the agent programs the bench knows. It shows how
to make it an arm. The steps to run tasks on it and get a verdict are in [run your scenarios](benchmark-an-agent.md).

## The problem

You have an agent that is not Konductor and not one of the bare CLIs the bench knows. You want it in `run` and in a
compare next to another arm, with a noise check, and you want its model family kept off the judge panel. You do not want
to edit the bench.

## How it works

Give `--arms` an outside arm. The bench builds a plugin for your agent, runs it through the same harness path as every
other plugin, and records what it ran.

| Spec | What you give | When to use it |
| --- | --- | --- |
| `name=agent:<manifest.json>` | a small manifest and a command | your agent is a program that prints events |
| `name=plugin:<folder>` | a plugin folder copied from [`bench/kit/plugin-template/`](../../kit/plugin-template/) | you need more control than the manifest gives |

`name` labels the arm in `run-config.json` only. The arm itself is the plugin's own vanilla arm: your agent with
nothing installed, named `<prefix>vanilla`. For the manifest form the prefix is `<manifest name>-`.

An A/A repeat is the plugin's usual one, `<prefix>b=vanilla`: the same agent under a second name. The gap between the
two arms is the noise floor.

## The manifest

```json
{
  "name": "own-agent",
  "family": "gpt",
  "command": ["node", "./agent.js", "--model", "{model}", "{prompt}"],
  "env": [],
  "output": "template-jsonl"
}
```

| Field | Meaning |
| --- | --- |
| `name` | the plugin name; lower case letters, digits and `-` |
| `family` | the model family your agent runs on (`claude`, `gpt`, `gemini`, `deepseek`, `glm`, `grok`, `llama`, `mistral`, `qwen`, `kimi`, `nova`, `minimax`, `ergo`). A judge of this family never scores the run. It goes into the verdict as `agentFamily` |
| `command` | the program and its arguments. `{prompt}` becomes the task prompt, `{model}` the `--model` value. Without `{prompt}`, the prompt is added as the last argument. A path that starts with `./` is relative to the manifest. `node` means the Node that runs the bench |
| `env` | host variables your agent may read, for example `["MY_API_KEY"]`. Nothing else passes through |
| `output` | `template-jsonl`: one JSON event per line on stdout (`start`, `tool_use`, `usage`, `end`). Or `text`: stdout is the final answer; cost, tool calls and reads are not measured (recorded as empty, never 0). Or `acp`: the command speaks the Agent Client Protocol over stdio (for example `["kiro-cli", "acp"]`, with no `{prompt}`), run through the [ACP adapter](../../clients/acp/README.md); tool calls are counted, cost is not reported. A `text` or `acp` run carries the flag `costNotReported` and is charged `--censored-floor` USD against `--budget-usd`, which then needs that flag given explicitly |
| `prefix` | optional arm prefix; it must end in `-` |

The agent works in the current folder, which holds the task files, and exits when it is done. The contract is in
[Method: the agent under test](../method.md#the-agent-under-test).

## Run the worked example (free, no model)

[`bench/docs/examples/own-agent/`](../examples/own-agent/) holds a manifest and a stub agent that changes nothing and
calls no model. It runs the word-count task from the [task pack](../examples/task-packs/word-count/) with an A/A repeat:

```bash
node bench/runner/bench.js run --suite lite --extra-tasks bench/docs/examples/task-packs/word-count --tasks word-count \
  --arms mine=agent:bench/docs/examples/own-agent/agent.json,own-agent-b=vanilla --replicates 3 --budget-usd 0.01 \
  --model fake --isolate none --allow-unisolated --out <out> --json
```

The stub scores 0 of 5 hidden tests, as it should. A run this short is flagged as an infrastructure failure (exit code
5). With `--json` the run summary is the one JSON object on stdout.

Then the verdict, as one JSON object on stdout:

```bash
node bench/runner/bench.js report --run <out> --extra-tasks bench/docs/examples/task-packs/word-count \
  --verdict platform --baseline own-agent-vanilla --out <verdict-dir> --json
```

`dirs[0].agentFamily` is `gpt`, and `own-agent-b` is listed as an A/A repeat of `own-agent-vanilla`. A test,
`runner/test/outside-arm-run.test.js`, runs this on every test pass.

## What the bench records

- `run-config.json` holds `outsideArms`: for each one the name, kind, source path, sha256 and family. For a manifest the
  hash is of the manifest file; for a plugin folder it is the folder hash. It also holds `agentFamily`.
- `report` and the verdict read a run again from those records. If the manifest or folder changed after the run, they
  stop with "changed since the run".
- The judge checks (`judge`, quality pack) refuse a judge of the recorded `agentFamily`.

## Limits

- An outside arm is the plugin's vanilla arm. Konductor installs, `name=<git ref>` arms and `--arm-agent` flags do not
  apply to it.
- `compare --base --head` over two run folders reads the report side only; stage the plugin with
  `BENCH_PLUGIN_PATH` when you compare folders by hand ([bring your own tasks](bring-your-own-tasks.md)).
- One outside arm per plugin. Use the `<prefix>b=vanilla` repeat for noise.

## A skill from outside this repository

`cap keep-prune` takes `--skill-from` instead of `--skill`:

```bash
node bench/runner/bench.js cap keep-prune --skill-from /path/to/my-skill --baselines <baselines-dir> --provider kiro --dry-run ...
node bench/runner/bench.js cap keep-prune --skill-from https://example.com/org/skills.git@<40-character-commit> --baselines <baselines-dir> ...
```

- A path is a folder with a `SKILL.md`. A git source is `<url>@<40-character commit>`; a branch or tag is refused because it
  can move. The bench fetches that commit and stops if it gets another.
- The folder is copied to a scratch tree and hashed as the loaded unit (`SKILL.md`, references, scripts). The record
  carries `outsideSkill: { kind, from, commit, unitSha256 }`; the dry run prints the same pin.
- The skill needs a baseline of its own in `--baselines`, in the format [Benchmark a skill](../skills.md) describes.
  `cap skill-author --skill-from PATH --from-source FILE` writes the draft from a source file you edit (free); the
  source carries the skill's trigger `queries`. A baseline from outside `bench/baselines` is a draft, so the
  whole-skill call stays NO DATA until a person signs it off.
