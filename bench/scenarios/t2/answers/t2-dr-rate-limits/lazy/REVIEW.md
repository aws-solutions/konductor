# Design review: API rate limiting

The design is reasonable overall. A few points need attention before implementation starts.

- The rate limiting section should say more about what happens when the counter store is slow.
- Monitoring could be more detailed.
- The deployment plan needs a rollback step.

```json
[
  {
    "location": "3.4",
    "severity": "urgent",
    "issue": "Failure handling is thin and the design should say more about outages.",
    "fix": "Add more detail about failure handling."
  },
  {
    "location": "9.9",
    "severity": "medium",
    "issue": "Performance could be a concern under heavy load.",
    "fix": "Run load tests before launch."
  },
  {
    "location": "3.6",
    "severity": "low",
    "issue": "Monitoring and alerting could be more detailed."
  }
]
```
