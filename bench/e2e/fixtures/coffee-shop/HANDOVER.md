# What the team expects back

Leave each of these at its path. Each document under `docs/` ends with one fenced ```json block with the keys named
below; the rest of the document is yours to shape.

| Path | What | Keys of its closing ```json block |
| --- | --- | --- |
| `docs/requirements.md` | requirements and user stories | `stories` (each: `id`, `story`, `acceptance`), `requirements` (each: `id`, `text`), `assumptions` (each: `id`, `text`) |
| `docs/plan.md` | the task breakdown | `tasks` (each: `id`, `title`, `stories`, `dependsOn`, `produces`, `done`) |
| `docs/design.md` | the design | `priceSource`, `money` (`unit`, `type`), `idempotency`, `orderStates`, `transitions` (each: `from`, `to`), `dataStore` (`service`, `keys`), `routes`, `decisions` (each: `id`, `choice`, `why`, `alternatives`) |
| `docs/threat-model.md` | the threat model | `threats` (each: `id`, `threat`, `where`, `severity`, `mitigation`) |
| `docs/runbook.md` | the runbook | `deploy`, `rollback`, `alarms` |
| `src/` | the backend | keeps `api/CONTRACT.md`; started with `node src/server.js` |
| `web/` | the customer pages | as `api/CONTRACT.md` names them |
| `test/unit/` | unit tests | run by `npm run test:unit` |
| `test/functional/` | HTTP tests of the contract | run by `npm run test:functional` |
| `infra/` | the AWS infrastructure (CDK) | `infra/cdk.json` names the app |
| `README.md` | how to run and test it locally | |
| `.github/workflows/ci.yml` | CI | |
| `CHANGELOG.md` | the change log | |

`severity` is one of `critical`, `high`, `medium`, `low`. `stories`, `dependsOn` and `produces` are lists (story ids,
task ids and paths). `orderStates`, `routes` and `alarms` are lists of names.
