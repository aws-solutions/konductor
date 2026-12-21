# Ingest pipeline architecture

It is generally felt that the current batch upload is probably too slow, and it is believed that a streaming design
would likely be better.

## Choice

Kinesis Data Streams was chosen because it is the best option for streaming. Events are written by the producers and
are read by a Lambda consumer, which writes them to S3 in one-minute files.

## Why Kinesis

We chose Kinesis because Kinesis is the right streaming service for this pipeline, and so it was selected.

## Open points

Retention is perhaps going to be set to 24 hours, more or less, unless it is decided otherwise.
