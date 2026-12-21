# HLD: search indexer

## Overview

The indexer reads catalog change events and updates the OpenSearch domain within 30 seconds.

## Components

- A DynamoDB stream on the catalog table.
- A Lambda that maps each change to an index or delete call.
- One OpenSearch domain with 3 data nodes.

## Decisions

### Why a single region

We run in a single region because the indexer only needs one region. A second region would add a second domain, and
since one region is enough, the extra domain is not needed. So the design stays single-region.

### Why Lambda

Lambda scales with the stream's shards, and the team already deploys Lambda.
