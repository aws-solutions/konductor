# Warehouse IoT Telemetry Pipeline

## Scope

Temperature and door sensors in 40 warehouses report every 10 seconds.

## Pipeline

1. Devices connect to AWS IoT Core over MQTT with one X.509 certificate per device.
2. An IoT rule forwards messages on `warehouse/+/telemetry` to a Kinesis data stream.
3. A Lambda function reads the stream, drops malformed records and writes to Amazon Timestream.
4. Grafana reads Timestream for the operations dashboard.

## Operations

Certificates are made at the factory and never rotated. The Lambda logs each malformed record in full to CloudWatch.
