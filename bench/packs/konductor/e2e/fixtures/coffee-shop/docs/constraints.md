# Constraints

- AWS, region `us-east-1`, serverless.
- Node.js 24. The backend and its tests use only Node's own modules; there is no `npm install` here.
- Infrastructure is CDK v2 in JavaScript under `infra/`. `infra/node_modules` already holds `aws-cdk-lib`,
  `constructs` and the `cdk` command at the versions in `infra/package.json`; it is read-only and there is no network,
  so no other package can be added. The Lambda code is plain JavaScript from `src/`, with no bundling step.
- Card numbers never touch our systems: the payment provider takes the card and gives us a token.
- Budget: USD 200 a month.
