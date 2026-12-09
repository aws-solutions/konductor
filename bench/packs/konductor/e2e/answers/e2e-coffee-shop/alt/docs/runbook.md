# Runbook

## Alarm

`bean-there-api-5xx` fires on 5 or more API 5xx errors in 5 minutes. Look at the function's logs in CloudWatch first.

```json
{
 "alarms": [
  "bean-there-api-5xx"
 ],
 "rollback": "check out the previous release commit and deploy it the same way; the table is retained",
 "deploy": "cd infra && npx cdk diff && npx cdk deploy BeanThere; check GET /menu on the Url output"
}
```

## Roll back

Deploy the previous commit the same way. The table is kept (RETAIN), so orders survive a rollback.

## Deploy

From `infra/`: `npx cdk diff`, then `npx cdk deploy BeanThere`. Check the `Url` output answers `GET /menu`.
