# Gateway prices (`prices.json`)

USD per million tokens. JSON has no comments and every key of `prices.json` is a model the gateway lets through, so the source is kept here.

Checked 2026-12-07 for `claude-sonnet-5-5` (the gateway sends `us.anthropic.claude-sonnet-5-5`, a US geo profile):

| Field | Value | How it is derived |
|---|---|---|
| input | 2.20 | Global 2.00, plus the 10% regional premium |
| output | 11.00 | Global 10.00, plus 10% |
| cacheRead | 0.11 | 0.05x input (global 0.10), plus 10% |
| cacheWrite | 2.75 | 5-minute cache write, 1.25x input. A 1-hour write is 2x: 4.40 |

Sources:
- Anthropic [pricing page](https://platform.claude.com/docs/en/about-claude/pricing): Sonnet 5.5 is 2 / 10, cache hit 0.10, 5-minute write 2.50. Bedrock regional endpoints carry a 10% premium over global ones. Anthropic points to the AWS page for Bedrock's own prices.
- AWS [Bedrock pricing page](https://aws.amazon.com/bedrock/pricing/): its note says that from 2026-10-07 the Sonnet 5.5 cache read price is cut by 50%. The price table is rendered by script, so a fetch does not show the numbers.
- Third-party calculators list Sonnet 5.5 on Bedrock at 2.00 / 10.00 (Global) and 2.20 / 11.00 (US, EU, AU): [US](https://custom.typingmind.com/tools/estimate-llm-usage-costs/amazon-bedrock/us-anthropic-claude-sonnet-5-5).

Checked 2026-12-16 against AWS's own table: the public price list file
`https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/us-east-1/index.json`
(publication 2026-12-16T18:36:10Z), Sonnet 5.5 in us-east-1, Standard tier: input 2.20, output 11.00, cache read 0.11,
5-minute cache write 2.75, 1-hour cache write 4.40 (Global: 2.00, 10.00, 0.10, 2.50, 4.00). All four `prices.json`
values match. The owner still confirms it (D-413) before the first paid run. The old figures (3 / 15 / 0.30 / 3.75) were Sonnet 4.x prices and overcounted by about 36%.

The gateway counts one `cacheWrite` price. Claude Code writes 5-minute caches by default; if it writes 1-hour caches the gateway undercounts those tokens by 1.6x.
