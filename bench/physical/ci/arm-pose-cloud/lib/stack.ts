// SPDX-License-Identifier: Apache-2.0
import * as cdk from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as iam from "aws-cdk-lib/aws-iam";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3assets from "aws-cdk-lib/aws-s3-assets";
import { AwsSolutionsChecks, NagSuppressions } from "cdk-nag";
import { Construct } from "constructs";
import { buildPayload } from "./payload";

export const STREAM_NAME = "amd-epyc-c6a";
/** Last-resort S3 managed prefix list ids; run.sh looks the real one up and passes it as context s3PrefixListId. */
const S3_PREFIX_LISTS: Record<string, string> = {
  "us-east-1": "pl-63a5400a",
  "us-east-2": "pl-7ba54012",
  "us-west-2": "pl-68a54001",
};

export interface ArmPoseCloudProps extends cdk.StackProps {
  /** Throw at synth when a pinned wheel is missing. Tests pass false. */
  readonly requireWheels: boolean;
  /** Where to build the asset folder (tests use a temp dir). */
  readonly payloadDir?: string;
}

/**
 * One c6a.large (AMD EPYC) in a private isolated VPC runs the arm pose fingerprint once, ships lscpu and the
 * fingerprint to CloudWatch Logs and powers itself off (shutdown behaviour terminate). No internet path exists:
 * AL2023 packages and the asset come through an S3 gateway endpoint, logs through a CloudWatch Logs endpoint.
 */
export class ArmPoseCloudStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: ArmPoseCloudProps) {
    super(scope, id, props);
    cdk.Tags.of(this).add("project", "konductor-bench");
    cdk.Tags.of(this).add("purpose", "arm-pose-check");

    const region = cdk.Stack.of(this).region;
    const s3Prefix = this.node.tryGetContext("s3PrefixListId") ?? S3_PREFIX_LISTS[region];
    if (!s3Prefix) throw new Error(`no S3 prefix list id for ${region}: pass -c s3PrefixListId=pl-...`);

    const runLogs = new logs.LogGroup(this, "RunLogs", { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: cdk.RemovalPolicy.DESTROY });
    const flowLogs = new logs.LogGroup(this, "FlowLogs", { retention: logs.RetentionDays.ONE_WEEK, removalPolicy: cdk.RemovalPolicy.DESTROY });

    // Own VPC, isolated subnet only: no internet gateway, no NAT, no public IP.
    const vpc = new ec2.Vpc(this, "Vpc", {
      ipAddresses: ec2.IpAddresses.cidr("10.77.0.0/24"),
      maxAzs: 1,
      natGateways: 0,
      subnetConfiguration: [{ name: "isolated", subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 26 }],
    });
    vpc.addFlowLog("Flow", { destination: ec2.FlowLogDestination.toCloudWatchLogs(flowLogs), trafficType: ec2.FlowLogTrafficType.ALL });

    const payload = new s3assets.Asset(this, "Payload", { path: buildPayload(props.requireWheels, props.payloadDir) });
    const payloadObject = payload.bucket.arnForObjects(payload.s3ObjectKey);

    const instanceSg = new ec2.SecurityGroup(this, "InstanceSg", { vpc, allowAllOutbound: false, description: "arm-pose-check instance: no ingress, 443 out to endpoints and S3 only" });
    const endpointSg = new ec2.SecurityGroup(this, "EndpointSg", { vpc, allowAllOutbound: false, description: "interface endpoints: 443 in from the instance only" });
    instanceSg.connections.allowTo(endpointSg, ec2.Port.tcp(443), "HTTPS to the logs endpoint");
    instanceSg.addEgressRule(ec2.Peer.prefixList(s3Prefix), ec2.Port.tcp(443), "HTTPS to S3 through the gateway endpoint");

    const subnets = { subnetType: ec2.SubnetType.PRIVATE_ISOLATED };
    vpc.addInterfaceEndpoint("LogsEndpoint", { service: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS, subnets, securityGroups: [endpointSg], privateDnsEnabled: true, open: false });
    const s3Endpoint = vpc.addGatewayEndpoint("S3Endpoint", { service: ec2.GatewayVpcEndpointAwsService.S3, subnets: [subnets] });
    s3Endpoint.addToPolicy(new iam.PolicyStatement({
      principals: [new iam.AnyPrincipal()],
      actions: ["s3:GetObject"],
      resources: [`arn:${cdk.Aws.PARTITION}:s3:::al2023-repos-${region}-*/*`, payloadObject],
    }));

    const role = new iam.Role(this, "InstanceRole", { assumedBy: new iam.ServicePrincipal("ec2.amazonaws.com") });
    role.addToPolicy(new iam.PolicyStatement({
      actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
      resources: [cdk.Stack.of(this).formatArn({ service: "logs", resource: "log-group", resourceName: `${runLogs.logGroupName}:log-stream:${STREAM_NAME}`, arnFormat: cdk.ArnFormat.COLON_RESOURCE_NAME })],
    }));
    role.addToPolicy(new iam.PolicyStatement({ actions: ["s3:GetObject"], resources: [payloadObject] }));

    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      "set -euo pipefail",
      "trap 'shutdown -h now' EXIT",
      `export AWS_DEFAULT_REGION=${region}`,
      "W=/opt/arm-pose",
      'mkdir -p "$W"',
      `aws s3 cp ${payload.s3ObjectUrl} /tmp/payload.zip`,
      'python3 -m zipfile -e /tmp/payload.zip "$W"',
      `bash "$W/instance-run.sh" "$W" ${runLogs.logGroupName} ${STREAM_NAME} || true`,
    );

    const template = new ec2.LaunchTemplate(this, "Template", {
      instanceType: new ec2.InstanceType("c6a.large"),
      machineImage: ec2.MachineImage.latestAmazonLinux2023({ cpuType: ec2.AmazonLinuxCpuType.X86_64 }),
      role,
      securityGroup: instanceSg,
      userData,
      requireImdsv2: true,
      httpPutResponseHopLimit: 1,
      // No associatePublicIpAddress: false here. It makes CDK emit LaunchTemplate NetworkInterfaces, and EC2 refuses those
      // together with the instance-level SubnetId. The isolated subnet (MapPublicIpOnLaunch false) already gives no public IP.
      instanceInitiatedShutdownBehavior: ec2.InstanceInitiatedShutdownBehavior.TERMINATE,
      blockDevices: [{ deviceName: "/dev/xvda", volume: ec2.BlockDeviceVolume.ebs(10, { encrypted: true, volumeType: ec2.EbsDeviceVolumeType.GP3, deleteOnTermination: true }) }],
    });
    const instance = new ec2.CfnInstance(this, "Instance", {
      launchTemplate: { launchTemplateId: template.launchTemplateId, version: template.latestVersionNumber },
      subnetId: vpc.isolatedSubnets[0].subnetId,
    });

    new cdk.CfnOutput(this, "LogGroupName", { value: runLogs.logGroupName });
    new cdk.CfnOutput(this, "InstanceId", { value: instance.ref });

    cdk.Aspects.of(this).add(new AwsSolutionsChecks({ verbose: true }));
    NagSuppressions.addResourceSuppressions(instance, [
      { id: "AwsSolutions-EC28", reason: "One-shot throwaway instance that lives about 5 minutes; detailed monitoring adds nothing." },
      { id: "AwsSolutions-EC29", reason: "Termination protection must stay off: the instance terminates itself after the run by design." },
    ]);
    NagSuppressions.addResourceSuppressionsByPath(this, `/${this.node.path}/Vpc/Flow/IAMRole/DefaultPolicy/Resource`, [
      { id: "AwsSolutions-IAM5", reason: "CDK's flow log role writes to streams of the one flow log group; the stream names are chosen by the service." },
    ]);
  }
}
