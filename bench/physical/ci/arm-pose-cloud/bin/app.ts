#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import * as cdk from "aws-cdk-lib";
import { ArmPoseCloudStack } from "../lib/stack";

const app = new cdk.App();
const account = process.env.ARM_POSE_ACCOUNT ?? process.env.CDK_DEFAULT_ACCOUNT;
const region = process.env.ARM_POSE_REGION ?? process.env.CDK_DEFAULT_REGION;
if (!account || !region) throw new Error("set ARM_POSE_ACCOUNT and ARM_POSE_REGION (run.sh does)");
new ArmPoseCloudStack(app, "ArmPoseCloud", { env: { account, region }, requireWheels: true });
