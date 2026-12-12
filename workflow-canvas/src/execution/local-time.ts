// SPDX-License-Identifier: Apache-2.0
import { timestampMs } from './core/timestamp';

/** The locale and time zone a time is shown in; the reader's own by default. */
export interface TimeZoneChoice {
  readonly locale?: string;
  readonly timeZone?: string;
}

/**
 * A time of the contract in the reader's own time zone, with the zone named,
 * such as `Oct 24, 2026, 12:12:05 AM EDT` in New York. A value that is not of
 * the contract's form is shown as it is. It reads the browser's locale and
 * zone, which is why it lives outside the pure run core.
 */
export function localTimeText(at: string, zone: TimeZoneChoice = {}): string {
  const ms = timestampMs(at);
  if (ms === undefined) return at;
  return new Intl.DateTimeFormat(zone.locale, {
    dateStyle: 'medium',
    timeStyle: 'long',
    ...(zone.timeZone === undefined ? {} : { timeZone: zone.timeZone }),
  }).format(ms);
}
