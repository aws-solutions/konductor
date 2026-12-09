'use strict';

const cdk = require('aws-cdk-lib');
const { ShopStack } = require('../lib/shop-stack.js');

const app = new cdk.App();
new ShopStack(app, 'BeanThere', { env: { region: 'us-east-1', account: process.env.CDK_DEFAULT_ACCOUNT } });
