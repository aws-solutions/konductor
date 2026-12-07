// SPDX-License-Identifier: Apache-2.0
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as cdk from "aws-cdk-lib";
import { Annotations, Match, Template } from "aws-cdk-lib/assertions";
import { ArmPoseCloudStack } from "../lib/stack";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mate-armpose-"));
const app = new cdk.App({ context: { "@aws-cdk/aws-ec2:restrictDefaultSecurityGroup": true } }); // same as cdk.json
const stack = new ArmPoseCloudStack(app, "T", { env: { account: "145494715079", region: "us-east-2" }, requireWheels: false, payloadDir: path.join(tmp, "payload") });
const template = Template.fromStack(stack);
const json = JSON.stringify(template.toJSON());

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("no security group rule names a CIDR, and the instance group has no ingress", () => {
  expect(json).not.toContain("0.0.0.0/0");
  expect(json).not.toContain("::/0");
  // CDK's own "Disallow all traffic" placeholder (255.255.255.255/32 icmp) is how it writes "no egress"; it permits nothing.
  const withoutPlaceholder = json.replace(/\{"CidrIp":"255\.255\.255\.255\/32","Description":"Disallow all traffic","FromPort":252,"IpProtocol":"icmp","ToPort":86\}/g, "");
  expect(withoutPlaceholder).not.toContain('"CidrIp"');
  expect(withoutPlaceholder).not.toContain('"CidrIpv6"');
  const groups = template.findResources("AWS::EC2::SecurityGroup");
  const instanceSg = Object.values(groups).find((g: any) => /no ingress/.test(g.Properties.GroupDescription)) as any;
  expect(instanceSg.Properties.SecurityGroupIngress ?? []).toEqual([]);
  const ingress = [...Object.values(groups).flatMap((g: any) => g.Properties.SecurityGroupIngress ?? []), ...Object.values(template.findResources("AWS::EC2::SecurityGroupIngress")).map((r: any) => r.Properties)];
  expect(ingress).toHaveLength(1);
  expect([ingress[0].FromPort, ingress[0].ToPort, ingress[0].IpProtocol]).toEqual([443, 443, "tcp"]);
  expect(ingress[0].SourceSecurityGroupId).toBeDefined();
});

test("the instance group allows egress only to the endpoint group and the S3 prefix list on 443", () => {
  const groups = Object.values(template.findResources("AWS::EC2::SecurityGroup")) as any[];
  const instanceSg = groups.find((g) => /no ingress/.test(g.Properties.GroupDescription));
  const rules = [...(instanceSg.Properties.SecurityGroupEgress ?? []), ...Object.values(template.findResources("AWS::EC2::SecurityGroupEgress")).map((r: any) => r.Properties)]
    .filter((r: any) => r.GroupId || r.Description !== "Disallow all traffic");
  expect(rules).toHaveLength(2);
  for (const r of rules) expect([r.FromPort, r.ToPort]).toEqual([443, 443]);
  expect(rules.some((r: any) => r.DestinationPrefixListId === "pl-7ba54012")).toBe(true);
  expect(rules.some((r: any) => r.DestinationSecurityGroupId)).toBe(true);
});

test("no internet path: no gateway, no NAT, no public IP, no public subnet", () => {
  for (const type of ["AWS::EC2::InternetGateway", "AWS::EC2::NatGateway", "AWS::EC2::EIP", "AWS::EC2::KeyPair"]) template.resourceCountIs(type, 0);
  template.allResourcesProperties("AWS::EC2::Subnet", { MapPublicIpOnLaunch: false });
  expect(json).not.toContain('"AssociatePublicIpAddress":true');
});

test("instance sets a subnet id, so neither it nor its launch template may carry NetworkInterfaces", () => {
  const instances = Object.values(template.findResources("AWS::EC2::Instance")) as any[];
  expect(instances).toHaveLength(1);
  expect(instances[0].Properties.SubnetId).toBeDefined();
  expect(instances[0].Properties.NetworkInterfaces).toBeUndefined();
  for (const lt of Object.values(template.findResources("AWS::EC2::LaunchTemplate")) as any[]) {
    expect(lt.Properties.LaunchTemplateData.NetworkInterfaces).toBeUndefined();
    expect(lt.Properties.LaunchTemplateData.SecurityGroupIds).toBeDefined();
  }
  const subnets = Object.values(template.findResources("AWS::EC2::Subnet")) as any[];
  expect(subnets.length).toBeGreaterThan(0);
  for (const s of subnets) expect(s.Properties.MapPublicIpOnLaunch).toBe(false);
});

test("IMDSv2 required with hop limit 1, no key pair, terminate on shutdown, c6a.large, encrypted gp3 root", () => {
  template.hasResourceProperties("AWS::EC2::LaunchTemplate", {
    LaunchTemplateData: Match.objectLike({
      InstanceType: "c6a.large",
      InstanceInitiatedShutdownBehavior: "terminate",
      MetadataOptions: Match.objectLike({ HttpTokens: "required", HttpPutResponseHopLimit: 1 }),
      BlockDeviceMappings: [Match.objectLike({ Ebs: Match.objectLike({ Encrypted: true, VolumeType: "gp3" }) })],
    }),
  });
  expect(json).not.toContain("KeyName");
  expect(json).toContain("al2023");
});

test("interface endpoint for logs only, and an S3 gateway endpoint", () => {
  template.resourceCountIs("AWS::EC2::VPCEndpoint", 2);
  template.hasResourceProperties("AWS::EC2::VPCEndpoint", { VpcEndpointType: "Interface", PrivateDnsEnabled: true, ServiceName: Match.stringLikeRegexp("logs") });
  template.hasResourceProperties("AWS::EC2::VPCEndpoint", { VpcEndpointType: "Gateway" });
});

test("both log groups keep 7 days and are destroyed with the stack; flow logs go to CloudWatch", () => {
  template.resourceCountIs("AWS::Logs::LogGroup", 2);
  template.allResources("AWS::Logs::LogGroup", { Properties: { RetentionInDays: 7 }, DeletionPolicy: "Delete", UpdateReplacePolicy: "Delete" });
  template.hasResourceProperties("AWS::EC2::FlowLog", { LogDestinationType: "cloud-watch-logs", TrafficType: "ALL" });
});

test("instance role: only logs on the one stream and s3:GetObject on the asset, no wildcard action, no managed policy", () => {
  const roles = template.findResources("AWS::IAM::Role");
  // Only CDK's default-security-group cleanup provider role carries a managed policy (AWSLambdaBasicExecutionRole: logs only).
  const managed = Object.entries(roles).filter(([, r]: any) => r.Properties.ManagedPolicyArns).map(([id]) => id);
  expect(managed).toHaveLength(1);
  expect(managed[0]).toMatch(/^CustomVpcRestrictDefaultSG/);
  const restrictRole: any = roles[managed[0]];
  expect(restrictRole.Properties.Policies[0].PolicyDocument.Statement.flatMap((st: any) => st.Action)).toEqual(expect.arrayContaining(["ec2:RevokeSecurityGroupIngress"]));
  const policies = Object.values(template.findResources("AWS::IAM::Policy")) as any[];
  for (const p of policies) for (const s of p.Properties.PolicyDocument.Statement) {
    for (const a of [].concat(s.Action)) expect(a).not.toMatch(/\*/);
  }
  const instancePolicy = policies.find((p) => JSON.stringify(p).includes("PutLogEvents") && JSON.stringify(p).includes("log-stream:amd-epyc-c6a"));
  expect(instancePolicy).toBeDefined();
  expect(JSON.stringify(instancePolicy.Properties.PolicyDocument.Statement.map((s: any) => s.Action).flat().sort())).toBe(JSON.stringify(["logs:CreateLogStream", "logs:PutLogEvents", "s3:GetObject"]));
});

test("tags project and purpose on the instance", () => {
  template.hasResourceProperties("AWS::EC2::Instance", { Tags: Match.arrayWith([{ Key: "project", Value: "konductor-bench" }, { Key: "purpose", Value: "arm-pose-check" }]) });
});

test("cdk-nag AwsSolutions: zero unsuppressed errors or warnings", () => {
  const errors = Annotations.fromStack(stack).findError("*", Match.stringLikeRegexp("AwsSolutions-.*"));
  const warnings = Annotations.fromStack(stack).findWarning("*", Match.stringLikeRegexp("AwsSolutions-.*"));
  expect(errors.map((e) => e.entry.data)).toEqual([]);
  expect(warnings.map((e) => e.entry.data)).toEqual([]);
});
