# arm-pose-cloud

A throwaway CDK stack that runs the arm pose fingerprint (DEBT D-30) on one AMD EPYC host, so we can compare it with
the dev host (Intel Xeon 8259CL). Poses must be the same on both. See `bench/physical/ci/arm_pose_fingerprint.py`.

One `c6a.large` (AMD EPYC, x86_64) boots in a private VPC, installs Python 3.12, installs the vendored wheels, logs
`lscpu` (vendor, model) and then the fingerprint to CloudWatch Logs, and shuts itself down. The instance is
configured with shutdown behaviour **terminate**, so it deletes itself after the run. That is intended: this is our own
throwaway stack. There is no Docker, no ECR and no ARM/Graviton target.

## Run it (owner)

```bash
bash bench/physical/ci/arm-pose-cloud/run.sh --region us-east-2          # default AWS credential chain
bash bench/physical/ci/arm-pose-cloud/run.sh --region us-east-2 --profile NAME --keep   # optional flags
```

`run.sh` stops unless `aws sts get-caller-identity` shows account `145494715079`. Without credentials it prints
`No AWS credentials. Run aws login (or your usual credential command) for account 145494715079, then rerun.`
It then: installs the npm deps and the wheels (`fetch-wheels.sh`), runs the baseline on this host, asks `[y/N]` before
`cdk bootstrap` (only if `CDKToolkit` is missing), deploys, waits up to 30 minutes for the fingerprint, saves the log
and the parsed fingerprint, prints `MATCH` or `DIFF: <first differing case>`, destroys the stack (also on any error,
unless `--keep`) and checks the stack is gone.

Output goes to `/var/tmp/arm-pose-check/<UTC stamp>/`: `baseline.json`, `cloud.log`, `cloud-fingerprint.json`.
Exit code 0 = MATCH, 1 = DIFF or a failed step, 3 = no fingerprint in the log.

Read the logs by hand: CloudWatch log group (name in the stack output `LogGroupName`), stream `amd-epyc-c6a`.
Compare a saved log: `python3 compare_logs.py --log cloud.log --baseline baseline.json --python <venv>/bin/python --out-dir out`.

Destroy by hand (with `--keep`, or after a failure): `ARM_POSE_ACCOUNT=145494715079 ARM_POSE_REGION=us-east-2 npx cdk destroy ArmPoseCloud --force`.
The CDK bootstrap stack stays (S3 bucket, ECR repo, roles); delete `CDKToolkit` yourself if you want it gone.

## Cost

About 5 minutes of a c6a.large (about $0.0765/h on demand: well under one cent), a 10 GB gp3 root volume while it
lives, one CloudWatch Logs interface endpoint (about $0.01/h per AZ, up for roughly 10 to 15 minutes), flow log and
run log ingestion of a few hundred KB, and S3 requests. Expect under $0.10 in total. Prices are list prices in
us-east-1/us-east-2 and are not checked here.

## Files

| File | Job |
|---|---|
| `lib/stack.ts` | the stack |
| `lib/payload.ts` | builds the S3 asset folder: the fingerprint script, `physical/sim/{__init__,faults,meta}.py`, `plants/arm-sim/**`, wheels |
| `payload/instance-run.sh`, `payload/logship.py` | run on the instance: install, run, ship the log |
| `fetch-wheels.sh`, `wheels.sha256` | download and verify the vendored wheels |
| `compare_logs.py` | read the log stream, rebuild the fingerprint, compare |
| `run.sh` | the owner's one command |
| `test/` | cdk assertions (+ cdk-nag) and `run.sh` against stub `aws`/`cdk` |

## Wheels

The instance has no internet, so pip installs from the asset with `--no-index`. `fetch-wheels.sh` downloads the
CPython 3.12 manylinux x86_64 wheels (not committed: 45 MB) and checks them against `wheels.sha256`:

| Wheel | sha256 |
|---|---|
| mujoco 3.13.0 | `c4ad24d902887dd9ec1ec5c7149a2d3cf62fb3f6e652a82d113e1ec3d6308ed5` |
| numpy 2.5.5 | `704d819265e5d1064d932968e9ee85fff2103ccc78c05b878c06943ba27b8507` |
| cedarpy 4.12.2 | `a389bc0e930797e23428608304a0fc78dc46d8b5f2405cc80a683dcde2998ceb` |

The dependencies (absl-py, etils, fsspec, glfw, pyopengl, typing_extensions, zipp) are in `wheels.sha256`.
The fingerprint itself needs no gateway and no cedarpy; `cedarpy` is installed only so the host record matches the
dev host's wheel list.

## Security posture

| Control | How |
|---|---|
| Own VPC, no internet | `PRIVATE_ISOLATED` subnet only: no internet gateway, no NAT, no public IP (`associatePublicIpAddress: false`) |
| Endpoints | S3 gateway endpoint (asset and the AL2023 package repos, which live in S3 in-region); CloudWatch Logs interface endpoint with private DNS. No ECR, no STS, no SSM endpoints |
| Endpoint policy | S3 endpoint allows `s3:GetObject` only on `al2023-repos-<region>-*` and the one asset object |
| Endpoint security group | 443 in from the instance security group only, no egress |
| Instance security group | no ingress; `allowAllOutbound: false`; egress tcp 443 to the endpoint group and the S3 managed prefix list only. No `0.0.0.0/0` anywhere |
| Instance | latest AL2023 AMI from the SSM parameter, IMDSv2 required, hop limit 1, encrypted gp3 root, no key pair, no Session Manager, shutdown behaviour terminate |
| IAM | one role: `logs:CreateLogStream` and `logs:PutLogEvents` on the one log stream ARN; `s3:GetObject` on the one asset object. No wildcard actions, no managed policies. One exception outside the instance: CDK's default-security-group cleanup (a short-lived Lambda custom resource) uses the AWS-managed `AWSLambdaBasicExecutionRole` (logs only) plus an inline policy for four `ec2:*SecurityGroup*` actions on the VPC's default group only. It strips the default group's open rules, which security scanners flag (CIS 5.4, Security Hub EC2.2) |
| Logs | run log group and VPC flow log group (to CloudWatch), retention 7 days, removal policy DESTROY |
| Tags | `project=konductor-bench`, `purpose=arm-pose-check` on everything |
| cdk-nag | `AwsSolutionsChecks` in the stack; `test/stack.test.ts` requires zero unsuppressed errors and warnings |

Not covered by controls: the S3 gateway endpoint policy uses `Principal: *` because the AL2023 repo bucket is read
anonymously by dnf; the policy limits it to the resources above. The S3 prefix list id comes from `run.sh` (looked up
in the account); `lib/stack.ts` falls back to a built-in id for us-east-1, us-east-2 and us-west-2 when you synth by hand.

### cdk-nag suppressions (each is also a one-line reason in `lib/stack.ts`)

| Rule | Where | Reason |
|---|---|---|
| AwsSolutions-EC28 | instance | one-shot instance that lives about 5 minutes; detailed monitoring adds nothing |
| AwsSolutions-EC29 | instance | termination protection must stay off: the instance terminates itself after the run |
| AwsSolutions-IAM5 | VPC flow log role policy | CDK's flow log role writes to streams of the one flow log group; the stream names are chosen by the service |

## Test and synth (free)

```bash
npm install && bash fetch-wheels.sh
npx jest --runInBand           # stack assertions + run.sh against stubs; no AWS call
ARM_POSE_ACCOUNT=145494715079 ARM_POSE_REGION=us-east-2 npx cdk synth --strict --quiet
```

## Not verified without a deploy

`dnf install python3.12` reaching the AL2023 repos through the S3 endpoint only, and `aws s3 cp` / `aws logs` from the
isolated subnet. Both follow AWS's documented behaviour; the first real run is the check. If the run fails, the log
stream still holds what happened (`FAILED exit N`), and a failure before the log is shipped shows only in the flow logs.
