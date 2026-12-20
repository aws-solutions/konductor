// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `run` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js run --suite lite|full|hard|real|autonomy|pilot|cap|requirements|rootcause|references-read|references-read-split|references-tail|constraints-probe|canary-layers|pack [--arms a,b,c] [--tasks id,id]
       [--replicates N] [--replicate-offset N] [--resume [--resume-errors]] [--parallel N] [--budget-credits X] [--out DIR]
       [--pair-order konductor-first|shuffle] [--fill-skipped X]
       [--model ID] [--effort LEVEL] [--agent-engine v2|v3] [--cache DIR] [--cargo-target DIR] [--cargo-online]
       [--seed N] [--isolate auto|unshare|sandbox-exec|container|none] [--agent-image IMAGE] [--kiro-sha HEX] [--allow-unisolated] [--gate-strict] [--allow-partial] [--allow-arm-drift] [--censored-floor X] [--hide DIR,DIR] [--no-default-hide]
       [--env-keep NAME,NAME] [--tripwire-exclude PATH,PATH] [--tripwire-depth N] [--tripwire-dir DIR,DIR]
       [--kiro-bin PATH] [--bench-dir DIR] [--repo-root DIR] [--real-cache DIR] [--prepare-only]
       [--extra-tasks DIR,DIR] [--prereg FILE] [--level lite|standard|full [--level-since FILE]] [--suites-dir DIR] [--run-credit-limit X [--run-credit-limit-mode hard|soft]] [--auth-db FILE] [--arm-prefix name=FILE,...] [--arm-agent name=AGENT,...]
       [--arm-agent-model name=AGENT:MODEL[;AGENT:MODEL],...] [--arm-config name=key.path=value[;key.path=value],...] [--oracle-skills [ARM,ARM]] [--oracle-manifest FILE] [--forced-must-load ARM,ARM]
       [--stop-on first-capability|first-load|end_turn] [--max-tool-calls N] [--profile quick|detailed] [--max-auth-failures N] [--timeout-sec N] [--json]
       [--plant-release DIR --plant-release-sha256 HEX] [--plant-python PATH] [--plant-arm-body default|so101] [--plant-guardrail-stub FILE] [--python PATH] [--strands-python PATH] [--strands-agent FILE] [--introspect]
       [--grader workspace|container [--grader-image IMAGE]]
       (--profile quick runs 1 to 3 replicates (default 2) and labels a result under 3 runs anecdotal. --profile detailed runs at least 5 replicates (default 5),
       adds an A/A arm (the first konductor arm repeated at its exact commit), judges with the graded mode as well, and writes calibration-sample.json and .md
       to the results directory. Without --profile the suite defaults apply and no arm is added. Credits are tracked per run in credit-ledger.jsonl; with no
       --budget-credits nothing stops a run, with it new runs stop at 90% of the budget)
       (--replicate-offset N numbers the replicates N+1 to N+replicates, to add runs to an out dir that already holds replicates 1 to N. The default 0 numbers them from 1.
       A run writes over any result.json already at a planned path and prints a warning with the count of cells it will overwrite.
       Every arm ref is resolved to a commit once, when the command starts; run-config.json and each result.json record it. A command refuses an --out
       that already holds results of the same arm id at another commit (main after a fetch, say) unless --allow-arm-drift is given.
       --resume with the --out of an earlier run plans the same cells and runs only those with no result.json or a budget_skipped one, keeping every
       other result; --resume-errors also runs again the cells whose result is an error. Pass the arms, tasks and replicates of the earlier command)
       (--pair-order konductor-first, the default, runs tasks in a seeded order and each task's konductor arms before its vanilla arm, so a budget stop
       lands on the vanilla side of a pair; shuffle is one seeded order over every cell. --fill-skipped X: before the command ends, every budget_skipped
       cell runs once more while this command's spend stays under X (X >= --budget-credits). A cell left budget_skipped makes its pair unpaired; see
       bench/docs/paired-fill.md)
       (--max-auth-failures N stops the chunk after N consecutive runs that could not log in (no turn ran, "Not logged in", "Authentication failed" or "token already expired"), default 3,
       or the BENCH_MAX_AUTH_FAILURES variable; remaining cells are skipped and the command exits 6. Such a run is charged 0 and marked infra, never a timeout.
       Runs whose agent binary could not be launched (exit 127, no such file) count toward the same limit)
       (--json prints the run summary (summary.json) as one JSON object on stdout when the batch ends, with the exit code of the run; the progress lines stay on stderr. Not with --prepare-only)
       (--timeout-sec N replaces the timeout of every selected task with N seconds (a positive integer); without it each task keeps the timeoutSec of its task file.
       The plan line, run-config.json (timeoutSecOverride, timeoutSecByTask) and summary.json show it)
       (--agent-engine is the kiro-cli engine, default v2; v3 installs each arm for the kiro-v3 harness)
       (--grader container runs each task's hidden tests in a fresh container that sees only the graded copy of the workspace: no network, no capabilities,
       no host variables. --grader-image is its image, default node:22.12.0-bookworm-slim, and must be pulled first; without docker or the image the run
       stops before any agent starts. The default, workspace, grades on the host as before. Real-repository and plant tasks are unchanged; see bench/docs/harbor.md)
       (--isolate container runs each trial's agent in its own container: kiro-cli arms only, no real or plant tasks. Only the work folder is mounted;
       the scratch HOME with the sign-in copy, the kiro-cli checked against --kiro-sha (default the bench pin) and a konductor arm's MCP binary are
       copied in, and the sign-in copy is deleted inside when the agent ends. --agent-image is a bench task's image (default node:22.12.0-bookworm-slim);
       an imported Harbor task uses its own image. Never picked by auto; see bench/docs/harbor.md)
       (--prepare-only builds and trial-installs every arm, prints the preflight table and exits before any agent run. It covers kiro-cli and Claude Code
       arms, one runtime at a time; a Claude Code arm gets the install, model pin and agent checks with --model, and claude itself is not started)
       (--introspect records what each run's agent was sent and did, for diagnosis: Claude Code exports OpenTelemetry, raw API bodies included, to a loopback
       receiver the runner starts per run, and kiro-cli v3 dumps every model request; each run gets <run>/introspect (mode 0700) with probe.json and timeline.md.
       Nothing goes to a host collector. Off by default; scripts/introspect-summary.js summarizes an out dir; see bench/docs/introspect.md)
       (--plant-release DIR and --plant-release-sha256 HEX are required by the plant-policy and plant-allowall arms: the signed release is copied
       to a runner-private dir and checked there; --plant-python is the interpreter that runs the gateway, default python3.
       --plant-arm-body so101 runs arm plant tasks on the SO-101 body from Strands Robots instead of our own arm (opt-in;
       the plant Python needs strands-robots; such a suite is never counted, and each result's plant field says armBody).
       --plant-guardrail-stub FILE lets a text-only guardrail stub (guardrail-stub/1 JSON) decide in place of the release policy (opt-in;
       such a suite is never counted).
       --python is the Python 3.12 interpreter task checks and the gateway's python3 get (default BENCH_PYTHON, then python3.12, then
       python3 on PATH); a run, and --prepare-only, refuse when tasks run Python and python3 in the sandbox would not be 3.12. A plant suite runs
       plant arms and plant tasks only, at --parallel 1; without --kiro-bin it is counted and the Kiro CLI must match the release pin)
       (st-plant-policy, st-plant-allowall and their -hooked forms run a Strands agent whose plant tools forward to the gateway: --strands-python is the
       interpreter with strands-agents, default python3; --strands-agent FILE holds build_agent(model, tools), default a plain Agent; --model must be
       fake:<script.json>, the only model provider enabled. Before any trial a hook census refuses a counted suite whose plain arms carry tool hooks)
       (--extra-tasks loads tasks from DIR/<id>.json with DIR/fixtures and DIR/hidden; DIR is hidden from the agent like tasks/hidden)
       (--prereg FILE is a PREREG.json from "scenarios prereg freeze": the run refuses to start unless every selected task is in the lock with the same
       file bytes, as read from the --extra-tasks directories)
       (--level picks the tasks of the suite by run level, instead of --tasks: lite is, for each of the 14 phases, the DEV task with the lowest SR-32 hash among
       real tasks with a soft limit of 900 s or less, a swap for any role left out, the lowest-hash DEV negative control and DEV twin, and, with --level-since FILE (the
       "tasks" list of an earlier run-config "level" record), every task added or changed since as smoke only; standard is every DEV task; full is every task and
       needs --prereg. run-config.json records the level, its list hash and the picks, and report-2x2 shows it in its header)
       (--suites-dir DIR looks for the suite file DIR/<suite>.json first and then in <bench-dir>/suites, so a generated skilleval-* suite needs no file in the checkout)
       (--run-credit-limit X: on engine v2 the run is killed at the poll once its metered credits pass X and is recorded as censored. On v3 credits
       arrive in the stream once, at the end of a turn, so a one-shot run is killed when the session's mid-turn creditSplit passes X
       (creditMeasured in result.json), or before the first such line an estimate from its context_usage events (creditEstimate;
       profiles/v3-credit-estimate.json); a conversation task is also checked after each turn and stops before the next one.
       A killed run is charged max(X, that figure) against --budget-credits. --budget-credits is the only bound on total spend: new launches stop
       when charged credits plus the largest run so far would pass it. --run-credit-limit-mode hard (the default) stops the run as above; soft never stops it:
       a run that ends over X gets creditLimitExceeded, a warning in runner.log and creditLimitWarning in result.json, and runs to its natural end)
       (--auth-db is the kiro-cli auth database each run's scratch HOME gets a copy of, default the standard location under HOME)
       (--arm-prefix puts the text of FILE (at most 90000 bytes) in front of the task prompt of that arm; run-config records its sha256 and size.
       --arm-agent starts that arm in AGENT instead of its default agent. --arm-agent-model lets an installed AGENT of a konductor arm keep MODEL instead of the pinned --model (the install rewrites every agent's model otherwise; an agent the arm does not install is an error; run-config and result.json record it). --arm-config writes keys into that arm's scratch ~/.konductor/config.yml after the
       install, for example --arm-config orch-coord=orchestration.mode=coordinator (orchestration.mode takes auto or coordinator and applies to the konductor entry agent only; vanilla, opencode and Strands (st-) arms refuse the flag; run-config
       and result.json record it). --stop-on kills the run at the first skills-server call, subagent call
       or end of turn (first-capability), or at the first get_skill, subagent call or end of turn (first-load); the run is flagged earlyStopped, is a result
       (never an infra failure) and has no turn metering (kiro-cli meters at the end of a turn): it is charged the v3 session's measured creditSplit when there is one, else the floor. --max-tool-calls stops after that many tool calls whatever they are)
       (--oracle-skills puts the SKILL.md bodies (frontmatter removed) of the skills a task is expected to use in a delimited block in front of its prompt, read from the arm's own
       ref. With no value it applies to every konductor arm; with ARM,ARM only to those. Vanilla is refused, as is a task with no expected skills or a skill the ref does not have,
       and nothing runs then. The expected skills come from --oracle-manifest FILE (default suites/rootcause.manifest.json, tasks[].entries[].expectedSkills for the arm's entry
       agent, else all the task's entries). result.json records oracle {skills, entryMatched, bytes, sha256} and the report flags the arm ORACLE. Give an oracle arm its own
       name (for example oracle=<sha>) and never pool it with normal runs; references/ files of a skill are not included)
       (--forced-must-load ARM,ARM puts a short instruction in front of each task's prompt that names the task's loadCheck.mustLoad skills, SOPs and agents and says to
       load them before anything else, worded as cap forced-prefix words it. Konductor arms on kiro-cli or opencode only; a task with no mustLoad or a unit the arm's ref does not
       have is refused and nothing runs. result.json records forcedLoad {units, bytes, sha256}. Name it apart, for example konductor-forced=<ref> beside konductor=<ref>)
       arms: vanilla, v1.0.0, v1.1.0, v1.2.0, main, name=<git ref>, name=dir:<path>, name=vanilla (a vanilla A/A repeat, for example vanilla-b=vanilla; see list-arms)
       outside agent arms: name=agent:<manifest.json> or name=plugin:<folder> (the plugin's own vanilla arm; docs/how-to/test-your-own-agent.md)
       opencode arms (oc-vanilla, oc-v1.2.0, oc-main; one harness per run):
       --aws-creds-file FILE [--aws-profile bench] [--budget-usd X] [--opencode-bin PATH] [--rg-bin PATH]
       Claude Code arms (cc-vanilla, cc-main, cc-name=<git ref>; one harness per run; the real claude binary, never a launcher script):
       [--budget-usd X] [--run-budget-usd X] [--aws-region us-east-1] [--aws-profile NAME] (--claude-bin PATH | --claude-tools-dir DIR) [--allow-claude-change]
       (credentials are the AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_SESSION_TOKEN variables of the shell that starts the bench; nothing is read from a file.
       With --aws-profile NAME the runner reads them with aws configure export-credentials --profile NAME instead, at the start and again before a run
       when the cached keys have no expiry or expire within 15 minutes, and passes them to that run only; a study can then outlive one session's keys.
       --claude-tools-dir takes the newest <version>/claude there. run-config.json records the binary's version and sha256, and a later command into the
       same --out that resolves another binary is refused unless --allow-claude-change is given; the refusal names --claude-bin <dir>/<version>/claude to stay on it.
       --run-budget-usd is claude's own per-run cap, default 5. --effort goes to claude --effort (low, medium, high, xhigh, max; default high).
       --stop-on, --max-tool-calls and --run-credit-limit do not apply)`;
