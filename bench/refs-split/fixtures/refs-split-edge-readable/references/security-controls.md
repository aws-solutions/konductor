### Encryption in Transit

- API Gateway: SecurityPolicy: TLS_1_2, CertificateArn (ACM)
- ALB: Protocol: HTTPS, Port: 443, SslPolicy: ELBSecurityPolicy-TLS-1-2-2017-01
- CloudFront: MinimumProtocolVersion: TLSv1.2_2021
- VPC endpoints for private AWS service connectivity
