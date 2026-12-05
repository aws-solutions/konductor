'use strict';

const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');

// maxAttempts 1: the SDK does not retry; retry.js does.
const ddb = new DynamoDBClient({ maxAttempts: 1 });

module.exports = { ddb };
