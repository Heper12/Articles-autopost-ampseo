export const publicationTimeZone = 'Europe/Moscow';
const day = 86_400_000;
const formatters = new Map();

function formatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', era: 'short',
    }));
  }
  return formatters.get(timeZone);
}

export function validTimeZone(value) {
  if (typeof value !== 'string' || value.length > 64 || !/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(value)) return false;
  try { formatter(value); return true; }
  catch { return false; }
}

export function wallMinute(time, timeZone) {
  const fields = Object.fromEntries(formatter(timeZone).formatToParts(time).map(({ type, value }) => [type, value]));
  if (fields.era !== 'AD' || fields.year.length > 4) return null;
  return `${fields.year.padStart(4, '0')}-${fields.month}-${fields.day}T${fields.hour}:${fields.minute}`;
}

function wallInstant(value, timeZone) {
  const clockAsUtc = Date.parse(`${value}:00Z`);
  const offsets = new Set();
  // Sample both offsets around a clock change and check each candidate by round trip.
  for (const sample of [clockAsUtc - 2 * day, clockAsUtc, clockAsUtc + 2 * day]) {
    const displayed = wallMinute(sample, timeZone);
    if (displayed) offsets.add(Date.parse(`${displayed}:00Z`) - sample);
  }
  let earliest = null;
  for (const offset of offsets) {
    const candidate = clockAsUtc - offset;
    if (wallMinute(candidate, timeZone) === value && (earliest === null || candidate < earliest)) earliest = candidate;
  }
  return earliest;
}

export function convertWallMinute(value, from, to) {
  if (from === to) return value;
  const instant = wallInstant(value, from);
  return instant === null ? null : wallMinute(instant, to);
}

export function calendarRange(month, timeZone) {
  if (timeZone === publicationTimeZone) return [`${month}-01`, `${month}-32`];
  // Use a wider Moscow window and then filter by the project's month after conversion.
  const first = new Date(`${month}-01T00:00:00Z`);
  const next = new Date(first);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const start = new Date(first.getTime() - 2 * day);
  const end = new Date(next.getTime() + 2 * day);
  return [start.toISOString().slice(0, 10), end.getUTCFullYear() > 9999 ? '9999-12-32' : end.toISOString().slice(0, 10)];
}
