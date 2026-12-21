# Notification fanout service

## Goal

Send one event (order shipped, price drop) to every channel a user has turned on: push, email and SMS.

## Architecture

- Producers publish events to one SNS topic.
- One SQS queue per channel subscribes to the topic.
- A Lambda per channel reads its queue and calls the provider (APNs/FCM, SES, SNS SMS).
- User channel settings are read from DynamoDB on every message.

## Decisions

- SNS plus SQS over Kafka: the team already runs SNS and SQS.
- No deduplication: providers are assumed to drop repeats.
- One region (us-east-1): all users are in North America today.
- Failed messages retry 3 times, then go to a dead-letter queue nobody watches yet.
