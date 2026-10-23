export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/** A weekly range, inclusive of both endpoint days and able to wrap weekends. */
export interface OpeningPeriod {
  startDay: number;
  endDay: number;
  opensAt: string;
  closesAt: string;
}

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MINUTES_PER_DAY = 24 * 60;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;

function isDay(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6;
}

function isTime(value: unknown): value is string {
  return typeof value === 'string' && TIME_PATTERN.test(value);
}

export function isOpeningPeriod(value: unknown): value is OpeningPeriod {
  if (typeof value !== 'object' || value === null) return false;
  const period = value as Record<string, unknown>;
  return isDay(period['startDay']) && isDay(period['endDay'])
    && isTime(period['opensAt']) && isTime(period['closesAt']);
}

/** Drops malformed legacy values and duplicate ranges before they reach Firestore. */
export function normalizeOpeningHours(value: unknown): OpeningPeriod[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const periods: OpeningPeriod[] = [];
  for (const entry of value) {
    if (!isOpeningPeriod(entry)) continue;
    const key = `${entry.startDay}-${entry.endDay}-${entry.opensAt}-${entry.closesAt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    periods.push({
      startDay: entry.startDay,
      endDay: entry.endDay,
      opensAt: entry.opensAt,
      closesAt: entry.closesAt,
    });
  }
  return periods.sort((a, b) =>
    a.startDay - b.startDay || a.endDay - b.endDay
    || a.opensAt.localeCompare(b.opensAt) || a.closesAt.localeCompare(b.closesAt),
  );
}

export function validateOpeningPeriod(period: OpeningPeriod): string | null {
  if (!isDay(period.startDay) || !isDay(period.endDay)) return 'Choose valid start and end days.';
  if (!isTime(period.opensAt) || !isTime(period.closesAt)) return 'Use opening and closing times like 04:00.';
  return null;
}

function daysInRange(startDay: number, endDay: number): number[] {
  if (startDay <= endDay) {
    return Array.from({ length: endDay - startDay + 1 }, (_, i) => startDay + i);
  }
  return [
    ...Array.from({ length: 7 - startDay }, (_, i) => startDay + i),
    ...Array.from({ length: endDay + 1 }, (_, i) => i),
  ];
}

function minutesSinceMidnight(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

function periodMinutes(period: OpeningPeriod): Array<[number, number]> {
  const open = minutesSinceMidnight(period.opensAt);
  const close = minutesSinceMidnight(period.closesAt);
  return daysInRange(period.startDay, period.endDay).flatMap(day => {
    const start = day * MINUTES_PER_DAY + open;
    let end = day * MINUTES_PER_DAY + close;
    // A closing time at or before the opening time runs overnight.
    if (close <= open) end += MINUTES_PER_DAY;
    if (end <= MINUTES_PER_WEEK) return [[start, end]];
    return [[start, MINUTES_PER_WEEK], [0, end - MINUTES_PER_WEEK]];
  });
}

export function isOpenAt(hours: OpeningPeriod[], now = new Date()): boolean {
  const minute = now.getDay() * MINUTES_PER_DAY + now.getHours() * 60 + now.getMinutes();
  return hours.some(period =>
    periodMinutes(period).some(([start, end]) => minute >= start && minute < end),
  );
}

/** Moment the opening period covering `at` closes (handles overnight runs); null if none covers. */
export function periodEndAt(hours: OpeningPeriod[], at: Date): Date | null {
  const minute = at.getDay() * MINUTES_PER_DAY + at.getHours() * 60 + at.getMinutes();
  for (const period of hours) {
    for (const [start, end] of periodMinutes(period)) {
      if (minute < start || minute >= end) continue;
      // A Saturday overnight run is folded at the week end; its real close is the folded tail.
      const closeMinute = end === MINUTES_PER_WEEK
        ? MINUTES_PER_WEEK + minutesSinceMidnight(period.closesAt)
        : end;
      return new Date(at.getTime() + (closeMinute - minute) * 60_000);
    }
  }
  return null;
}

/** Reads a Firestore Timestamp, a Date, epoch milliseconds or an ISO string. */
export function asDate(value: unknown): Date | null {
  // Callability check (not just `in`): rules allow any map here, and calling a
  // non-function toDate would throw inside mapper loops and break list reads.
  const fn = typeof value === 'object' && value !== null
    ? (value as { toDate?: unknown }).toDate
    : undefined;
  const raw = typeof fn === 'function' ? fn.call(value) : value;
  const date = raw instanceof Date || typeof raw === 'number' || typeof raw === 'string'
    ? new Date(raw)
    : null;
  return date && !Number.isNaN(date.getTime()) ? date : null;
}

/** A manual close is active only while its until-moment is still ahead of now. */
export function isManualCloseActive(until: unknown, now = new Date()): boolean {
  const date = asDate(until);
  return !!date && date.getTime() > now.getTime();
}

// ponytail: a minute-per-step scan capped at 8 days (~11.5k isOpenAt calls, a few
// ms). Jump straight to each period's opening time if that ever shows up hot.
function walkToOpen(hours: OpeningPeriod[], from: Date, accept: (at: Date) => boolean): Date | null {
  if (!hours.length) return null;
  const at = new Date(Math.ceil(from.getTime() / 60_000) * 60_000);
  for (let i = 0; i < 8 * MINUTES_PER_DAY; i++) {
    if (isOpenAt(hours, at) && accept(at)) return new Date(at);
    at.setMinutes(at.getMinutes() + 1);
  }
  return null;
}

export function nextOpeningAt(hours: OpeningPeriod[], from = new Date()): Date | null {
  return walkToOpen(hours, from, () => true);
}

/** First moment >= from where the shop opens fresh (the previous minute is closed),
 *  so continuing overnight runs and same-day later shifts are both skipped. */
export function nextFreshOpeningAt(hours: OpeningPeriod[], from = new Date()): Date | null {
  return walkToOpen(hours, from, at => !isOpenAt(hours, new Date(at.getTime() - 60_000)));
}

function formatTime(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  const suffix = hours < 12 ? 'AM' : 'PM';
  const twelve = hours % 12 === 0 ? 12 : hours % 12;
  return `${twelve}:${String(minutes).padStart(2, '0')} ${suffix}`;
}

function formatDayRange(startDay: number, endDay: number): string {
  if (startDay === endDay) return WEEKDAYS[startDay];
  return `${WEEKDAYS[startDay].slice(0, 3)}–${WEEKDAYS[endDay].slice(0, 3)}`;
}

/** Merges consecutive days that share hours, e.g. Sun–Mon · 4:00 AM–5:00 PM. */
export function describeOpeningHours(hours: OpeningPeriod[]): string {
  const periods = normalizeOpeningHours(hours);
  if (!periods.length) return 'Hours not set';
  const lines: string[] = [];
  for (const period of periods) {
    const label = `${formatDayRange(period.startDay, period.endDay)} · `
      + `${formatTime(period.opensAt)}–${formatTime(period.closesAt)}`;
    if (!lines.includes(label)) lines.push(label);
  }
  return lines.join('\n');
}
