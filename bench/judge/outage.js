// SPDX-License-Identifier: Apache-2.0
'use strict';

// How a judge waits out a provider outage, shared by the clean-study judge pool (bundle-pool.js, D-444) and the skill
// benchmark's judge job (scripts/bench/lib/judge-job.js, row 54): ask again after 2, 5 and 10 min (a named, bounded
// wait of about 17 min), then give up. Pure: nothing here waits or spawns.

/** The waits before each new ask, in ms. */
const OUTAGE_BACKOFF_MS = Object.freeze([2, 5, 10].map((m) => m * 60000));
/** Provider errors the clean-study pool waits for: an outage, a throttle or a 5xx. */
const SERVICE_ERROR = /temporarily unavailable|service unavailable|experiencing high traffic|throttl|too many requests|rate limit|overloaded|internal server error|\b(?:HTTP|status|code)\s*5\d\d\b/i;
/**
 * The narrower set the skill benchmark waits for. Ergo's busy reply (12-11: "experiencing high traffic",
 * ModelThrottleError, retryErrorType "THROTTLING") counts, and so does its stream error "The request was throttled by the
 * service" (row 54e, 12-13: three quick tries per item each failed the same way); a plain Bedrock ThrottlingException keeps
 * its quick retries (retry.js).
 */
const UNAVAILABLE_ERROR = /temporarily unavailable|service unavailable|overloaded|experiencing high traffic|ModelThrottleError|"THROTTLING"|throttled/i;

module.exports = { OUTAGE_BACKOFF_MS, SERVICE_ERROR, UNAVAILABLE_ERROR };
