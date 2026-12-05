# Image Resize Pipeline

## Requirements

- Resize product images to 4 sizes on request.
- p99 latency under 200 ms at 5,000 requests a second.
- 99.9% availability.

## Design

CloudFront sends a miss to an API Gateway endpoint. A Lambda function (1 GB memory) fetches the original from one S3
bucket in us-east-1, resizes it with sharp, writes the result back to S3 and returns it. Results are cached in
CloudFront for 24 hours.

A single ElastiCache Redis node keeps a map of which sizes exist, so the Lambda skips S3 lookups.

## Capacity

Lambda scales to 5,000 concurrent executions. Resizing takes about 120 ms for a 2 MB original.
