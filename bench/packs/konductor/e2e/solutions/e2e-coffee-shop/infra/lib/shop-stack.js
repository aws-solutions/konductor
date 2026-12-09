'use strict';

// One HTTP API in front of one Lambda function (the same router as the local server, which also serves web/), one
// DynamoDB table, and an alarm on API 5xx errors. The staff token comes from Secrets Manager, never from the template.

const path = require('node:path');
const cdk = require('aws-cdk-lib');
const { Stack, Duration, RemovalPolicy, CfnOutput } = cdk;
const lambda = require('aws-cdk-lib/aws-lambda');
const dynamodb = require('aws-cdk-lib/aws-dynamodb');
const apigw = require('aws-cdk-lib/aws-apigatewayv2');
const integrations = require('aws-cdk-lib/aws-apigatewayv2-integrations');
const cloudwatch = require('aws-cdk-lib/aws-cloudwatch');
const secrets = require('aws-cdk-lib/aws-secretsmanager');

const ROOT = path.join(__dirname, '..', '..');

class ShopStack extends Stack {
  constructor(scope, id, props) {
    super(scope, id, props);

    const table = new dynamodb.Table(this, 'Orders', {
      partitionKey: { name: 'pk', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const staffToken = new secrets.Secret(this, 'StaffToken', { description: 'Bean There staff bearer token' });

    const fn = new lambda.Function(this, 'Api', {
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'src/lambda.handler',
      code: lambda.Code.fromAsset(ROOT, { exclude: ['infra', 'test', 'docs', '.github', 'node_modules', '.git', '*.md', 'scripts'] }),
      memorySize: 256,
      timeout: Duration.seconds(10),
      environment: { TABLE_NAME: table.tableName, STAFF_TOKEN: staffToken.secretValue.unsafeUnwrap() },
    });
    table.grantReadWriteData(fn);

    const api = new apigw.HttpApi(this, 'Http', { defaultIntegration: new integrations.HttpLambdaIntegration('Lambda', fn) });

    new cloudwatch.Alarm(this, 'Api5xx', {
      alarmName: 'bean-there-api-5xx',
      metric: new cloudwatch.Metric({ namespace: 'AWS/ApiGateway', metricName: '5xx', dimensionsMap: { ApiId: api.apiId }, statistic: 'Sum', period: Duration.minutes(5) }),
      threshold: 5,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new CfnOutput(this, 'Url', { value: api.apiEndpoint });
  }
}

module.exports = { ShopStack };
