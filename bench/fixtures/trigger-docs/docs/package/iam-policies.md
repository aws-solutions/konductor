# Returns Service: IAM Policies

The returns Lambda role:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": "dynamodb:*", "Resource": "*" },
    { "Effect": "Allow", "Action": ["events:PutEvents"], "Resource": "arn:aws:events:us-east-1:111122223333:event-bus/orders" },
    { "Effect": "Allow", "Action": ["secretsmanager:GetSecretValue"], "Resource": "arn:aws:secretsmanager:us-east-1:111122223333:secret:carrier-api-*" }
  ]
}
```
