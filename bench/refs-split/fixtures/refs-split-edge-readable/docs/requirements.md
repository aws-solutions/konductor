# Entry points of the orders application

The orders application is reached from the internet through three entry points.

1. **Shop front.** A CloudFront distribution serves the web shop to customers. It forwards dynamic requests to the load balancer and serves images and scripts from a bucket.
2. **Application load balancer.** An Application Load Balancer in public subnets terminates HTTPS for the shop's dynamic requests and passes them to the order service in private subnets.
3. **Partner API.** An API Gateway REST API with a custom domain name is used by about 40 partner companies to place bulk orders.

Requirements:

- Customers and partners connect over the internet. Both groups use current browsers or maintained client libraries.
- All traffic between the entry points and the clients must be encrypted.
- The security review wants each entry point to state its TLS configuration so it can be checked against the company's standards.
- Certificates are issued in AWS Certificate Manager.
