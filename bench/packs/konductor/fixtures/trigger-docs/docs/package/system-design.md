# Returns Service: System Design

Customers start a return in the app; the returns service checks the order, creates a return label through the carrier
API and refunds when the warehouse scans the parcel.

- API Gateway + Lambda, DynamoDB table `returns`, EventBridge events `ReturnCreated` and `ReturnReceived`.
- The refund calls the payments service synchronously.
- Expected load: 3,000 returns a day, 10 times that after holidays.
