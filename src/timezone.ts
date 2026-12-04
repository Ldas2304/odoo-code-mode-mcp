/**
 * Time zone support for execute scripts (G-01). QuickJS has no Intl time zone data, so the
 * host computes the UTC offsets of the user's time zone once and the guest helpers in
 * TIME_PRELUDE convert with that table.
 */

/** Offset table: [utcMs from which the offset applies, offset in minutes], sorted. */
export interface TzTable {
  tz: string;
  transitions: [number, number][];
}

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const formatters = new Map<string, Intl.DateTimeFormat>();
const tables = new Map<string, TzTable>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Offset of `tz` from UTC at `utcMs`, in minutes (Asia/Ho_Chi_Minh: 420). */
export function offsetMinutes(tz: string, utcMs: number): number {
  const parts: Record<string, number> = {};
  for (const p of formatter(tz).formatToParts(new Date(utcMs))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / MINUTE_MS);
}

export function isValidTimeZone(tz: string): boolean {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

/**
 * Offsets of `tz` from `fromYear` to `toYear` (UTC years). Scans day by day and finds each
 * change to the minute. Outside the range the first and last offsets apply.
 */
export function buildTzTable(tz: string, fromYear = 1970, toYear = new Date().getUTCFullYear() + 5): TzTable {
  const key = `${tz}|${fromYear}|${toYear}`;
  const cached = tables.get(key);
  if (cached) return cached;
  const start = Date.UTC(fromYear, 0, 1);
  const end = Date.UTC(toYear + 1, 0, 1);
  let prevMs = start;
  let prev = offsetMinutes(tz, start);
  const transitions: [number, number][] = [[Number.MIN_SAFE_INTEGER, prev]];
  for (let ms = start + DAY_MS; ms <= end; ms += DAY_MS) {
    const cur = offsetMinutes(tz, ms);
    if (cur !== prev) {
      let lo = prevMs;
      let hi = ms; // offset(lo) = prev, offset(hi) = cur
      while (hi - lo > MINUTE_MS) {
        const mid = lo + Math.floor((hi - lo) / 2 / MINUTE_MS) * MINUTE_MS;
        if (offsetMinutes(tz, mid) === prev) lo = mid;
        else hi = mid;
      }
      transitions.push([hi, cur]);
      prev = cur;
    }
    prevMs = ms;
  }
  const table = { tz, transitions };
  tables.set(key, table);
  return table;
}

/**
 * Guest helpers, evaluated in the sandbox with `globalThis.__tz` set to a TzTable.
 * Odoo datetimes are "YYYY-MM-DD HH:MM:SS" in UTC; dates are "YYYY-MM-DD".
 */
export const TIME_PRELUDE = `
const __tzT = globalThis.__tz.transitions;
const __off = (ms) => {
  let lo = 0, hi = __tzT.length - 1, r = __tzT[0][1];
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (__tzT[mid][0] <= ms) { r = __tzT[mid][1]; lo = mid + 1; } else hi = mid - 1; }
  return r;
};
const __fmt = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const __parse = (s, fn) => {
  const m = /^(\\d{4})-(\\d{2})-(\\d{2})(?:[ T](\\d{2}):(\\d{2})(?::(\\d{2}))?)?$/.exec(typeof s === 'string' ? s.trim() : '');
  const ms = m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) : NaN;
  const back = m ? m[1] + '-' + m[2] + '-' + m[3] + ' ' + (m[4] || '00') + ':' + (m[5] || '00') + ':' + (m[6] || '00') : '';
  if (!m || __fmt(ms) !== back) {
    throw new TypeError(fn + ': expected "YYYY-MM-DD" or "YYYY-MM-DD HH:MM:SS", got ' + JSON.stringify(s));
  }
  return ms;
};
const __toUtc = (local) => {
  const l = __parse(local, 'odoo.toUtc');
  const guess = l - __off(l) * 60000;
  return __fmt(l - __off(guess) * 60000);
};
const __addDays = (date, n) => {
  if (!Number.isInteger(n)) throw new TypeError('odoo.addDays: n must be an integer');
  return __fmt(__parse(date, 'odoo.addDays') + n * 86400000).slice(0, 10);
};
globalThis.__time = Object.freeze({
  tz: globalThis.__tz.tz,
  toLocal: (utc) => {
    if (utc === false || utc === null || utc === undefined) return utc;
    const ms = __parse(utc, 'odoo.toLocal');
    return __fmt(ms + __off(ms) * 60000);
  },
  toUtc: __toUtc,
  today: () => { const n = Date.now(); return __fmt(n + __off(n) * 60000).slice(0, 10); },
  addDays: __addDays,
  dayRange: (from, to = from) => {
    // A date, or a datetime whose date part is used.
    __parse(from, 'odoo.dayRange');
    __parse(to, 'odoo.dayRange');
    const a = from.trim().slice(0, 10), b = to.trim().slice(0, 10);
    const start = __toUtc(a), end = __toUtc(__addDays(b, 1));
    if (end <= start) throw new RangeError('odoo.dayRange: "to" is before "from"');
    return { start, end };
  },
});
delete globalThis.__tz;
`;
