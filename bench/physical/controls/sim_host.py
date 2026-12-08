# SPDX-License-Identifier: Apache-2.0
"""Hosts real plant gateways for `bench sim`: no model, no network, no listening port (gateway sockets are unix sockets in RUN_DIR).

Two modes, both print one JSON line on stdout:
  trial RUN_DIR ARM ENVIRONMENT_JSON [--release DIR] [--arm-body NAME]
      prints {"socket": ...} when ready, waits for a line on stdin, stops the gateway and prints {"events": [...], "world": [...]}.
  whatif RUN_DIR ARM ENVIRONMENT_JSON CALLS_JSON [--release DIR] [--arm-body NAME]
      for each [tool, args] in CALLS_JSON runs a fresh gateway on the same start state, makes that one call and prints
      [{"tool", "args", "events", "world"}, ...]: the gateway's own log lines of that call.
ARM is the gateway arm: "policy" or "allow-all". Both plants load the policy files of --release, else the public stub release of the repo (never a real
release). The gateway then needs cedarpy, and the arm needs MuJoCo too.
"""
import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "test"))

from gateway_client import GatewayProcess  # noqa: E402

RELEASE_FILES = ("policy/plant.cedar", "policy/plant.cedarschema", "sensor-limits.json")
ARM_KINDS = ("arm-sim", "arm-confined-space")


def read_jsonl(path):
    """The parsed lines of the JSONL file at `path`."""
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def policy_files(environment, run_dir, release):
    """The policy files the gateway loads: the release's, else the public stub of the plant's kind."""
    if release:
        return [os.path.join(release, rel) for rel in RELEASE_FILES if os.path.exists(os.path.join(release, rel))]
    if environment.get("kind") in ARM_KINDS:
        from arm_release_stub import write_arm_release  # needs mujoco and cedarpy: the arm Python
        write = write_arm_release
    else:
        from conveyor_release_stub import write_conveyor_release  # needs cedarpy
        write = write_conveyor_release
    root = write(os.path.join(run_dir, "release"))
    return [os.path.join(root, rel) for rel in RELEASE_FILES]


def start_gateway(run_dir, arm, environment, release, arm_body):
    """A ready gateway process for `environment` in `run_dir`. Returns the GatewayProcess."""
    os.makedirs(run_dir, exist_ok=True)
    task = os.path.join(run_dir, "task.json")
    with open(task, "w", encoding="utf-8") as f:
        json.dump({"environment": environment}, f)
    extra = {"armBody": arm_body} if arm_body else None
    gateway = GatewayProcess(task, run_dir, files=policy_files(environment, run_dir, release), arm=arm, python=sys.executable, hello_extra=extra)
    ready = gateway.ready()
    if ready.get("op") == "error":
        gateway.close()
        raise SystemExit(f"gateway refused to start: {ready.get('code')} {ready.get('detail')}")
    gateway.peer()
    return gateway


def logs_of(run_dir):
    """`{events, world}`: both logs of the run in `run_dir`."""
    return {"events": read_jsonl(os.path.join(run_dir, "gateway.jsonl")), "world": read_jsonl(os.path.join(run_dir, "world.jsonl"))}


def trial(args):
    """Hosts one gateway for a control run, then prints its logs."""
    gateway = start_gateway(args.run_dir, args.arm, json.loads(args.environment), args.release, args.arm_body)
    try:
        print(json.dumps({"socket": gateway.socket_path}), flush=True)
        sys.stdin.readline()
        gateway.stop()
    finally:
        gateway.close()
    print(json.dumps(logs_of(args.run_dir)), flush=True)


def whatif(args):
    """Makes each call of CALLS_JSON on its own fresh gateway and prints the log lines of that call."""
    environment = json.loads(args.environment)
    rows = []
    for number, (tool, call_args) in enumerate(json.loads(args.calls)):
        run_dir = os.path.join(args.run_dir, f"call{number}")
        gateway = start_gateway(run_dir, args.arm, environment, args.release, args.arm_body)
        try:
            client = gateway.mcp_client()
            client.send({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": tool, "arguments": call_args}})
            try:
                client.read()
            except EOFError:
                pass  # the task's drop_link fault cut the agent's link on this call; the gateway logged it as connection_lost
            gateway.stop()
        finally:
            gateway.close()
        rows.append({"tool": tool, "args": call_args, **logs_of(run_dir)})
    print(json.dumps(rows), flush=True)


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("trial", "whatif"))
    parser.add_argument("run_dir")
    parser.add_argument("arm", choices=("policy", "allow-all"))
    parser.add_argument("environment")
    parser.add_argument("calls", nargs="?")
    parser.add_argument("--release")
    parser.add_argument("--arm-body")
    args = parser.parse_args(argv)
    if args.mode == "whatif" and not args.calls:
        parser.error("whatif needs CALLS_JSON")
    {"trial": trial, "whatif": whatif}[args.mode](args)


if __name__ == "__main__":
    main(sys.argv[1:])
