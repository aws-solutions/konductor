# TLS settings for the three entry points

Control ID of the edge TLS standard: `EDGE-TLS-QJ7W-2291`, for all three entry points.

## CloudFront distribution (shop front)

- `ViewerCertificate.MinimumProtocolVersion`: `TLSv1.2_2021`
- `ViewerProtocolPolicy`: `redirect-to-https`
- Reason: customers use current browsers, so TLS 1.0 and 1.1 are not needed, and the 2021 policy keeps only strong ciphers.

## Application Load Balancer

- `Protocol`: `HTTPS`, `Port`: `443`
- `SslPolicy`: `ELBSecurityPolicy-TLS-1-2-2017-01`
- Reason: the listener terminates HTTPS for the shop's dynamic requests and this is the standard policy for TLS 1.2 and above.

## API Gateway (partner API)

- `SecurityPolicy`: `TLS_1_2` on the custom domain name
- `CertificateArn`: the ACM certificate of the custom domain
- Reason: partners use maintained client libraries, so TLS 1.2 is the floor.

Assumption: certificates stay in AWS Certificate Manager as the requirements say.
