'use strict';

/**
 * Pure helpers shared by the injected webview script and the Node tests:
 * - parseResetTime: "1:20am (Asia/Shanghai)", "at Sep 29th, 2026 2:19 AM", "in 3 hours 20 minutes" -> epoch
 * - findNotices: locate usage-limit notices in a transcript and extract their reset time
 */

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// A clock time seen up to this long in the past means the limit already reset; anything
// older is read as the next occurrence (tomorrow).
const PAST_GRACE_MS = 8 * 3600 * 1000;

const UNIT_MS = { d: 86400000, h: 3600000, m: 60000, s: 1000 };
const UNIT_RE = '(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s|天|小时|时|分钟|分|秒钟|秒)';
const UNIT_MAP = {
  d: 86400000, day: 86400000, days: 86400000, '天': 86400000,
  h: 3600000, hr: 3600000, hrs: 3600000, hour: 3600000, hours: 3600000, '小时': 3600000, '时': 3600000,
  m: 60000, min: 60000, mins: 60000, minute: 60000, minutes: 60000, '分钟': 60000, '分': 60000,
  s: 1000, sec: 1000, secs: 1000, second: 1000, seconds: 1000, '秒钟': 1000, '秒': 1000,
};

// No trailing \b anywhere below: the transcript text is the concatenation of DOM text nodes, so the
// next message can follow a time with no separator ("resets 5:39amcontinue").
const DURATION_RE = new RegExp(
  '^\\s*(?:in|在)?\\s*(?:about\\s+|approximately\\s+|约)?((?:\\d+\\s*' + UNIT_RE + '[\\s,]*(?:and\\s+)?)+)(?:后|内)?', 'i');
const DURATION_PART_RE = new RegExp('(\\d+)\\s*(' + UNIT_RE + ')', 'ig');

const ISO_OR_NUMERIC_RE = new RegExp(
  '^\\s*(?:at\\s+|on\\s+|将于\\s*|将在\\s*|于\\s*)?' +
  '(?:' +
    '(?:(?<year>\\d{4})[-/.年](?<monNum>\\d{1,2})[-/.月](?<day>\\d{1,2})日?|' +
    '(?<monNum2>\\d{1,2})[-/.月](?<day2>\\d{1,2})日?)' +
    '\\s*(?:T|at|@|\\s+)?\\s*' +
  ')?' +
  '(?:' +
    '(?<h>\\d{1,2})(?::(?<m>\\d{2}))?(?::(?<s>\\d{2}))?\\s*(?<ap>[ap])\\.?m|' +
    '(?<h24>\\d{1,2}):(?<m24>\\d{2})(?::(?<s24>\\d{2}))?|' +
    '(?<hcn>\\d{1,2})[点时](?:(?<mcn>\\d{1,2})分)?(?:(?<scn>\\d{1,2})秒)?' +
  ')',
  'i'
);

const NAMED_MONTH_RE = new RegExp(
  '^\\s*(?:at\\s+|on\\s+)?' +
  '(?:' +
    '(?:(?<mon>[A-Za-z]{3,9})\\.?\\s+(?<day>\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(?<year>\\d{4}))?\\s*(?:,|at|@)?\\s*)' +
    '|' +
    '(?:(?<year2>\\d{4})[-,/\\s]+(?<mon2>[A-Za-z]{3,9})\\.?\\s+(?<day2>\\d{1,2})(?:st|nd|rd|th)?\\s*(?:,|at|@)?\\s*)' +
  ')?' +
  '(?:' +
    '(?<h>\\d{1,2})(?::(?<m>\\d{2}))?(?::(?<s>\\d{2}))?\\s*(?<ap>[ap])\\.?m|' +
    '(?<h24>\\d{1,2}):(?<m24>\\d{2})(?::(?<s24>\\d{2}))?(?!\\d)' +
  ')',
  'i'
);

const TZ_OFFSET_RE = /^\s*(?:UTC|GMT)?\s*([+-])(\d{2}):?(\d{2})?(?:\s+([A-Z]{3,5}))?/i;
const TZ_PAREN_RE = /^\s*\(([A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+|UTC|GMT)\)/;
const TZ_Z_RE = /^\s*Z\b/i;
const TZ_NAMED_RE = /^\s*\b(UTC|GMT|BJT|JST|KST|EST|EDT|PST|PDT|MST|MDT|CET|CEST|CST)\b/i;

function isValidTimeZone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch (e) { return false; }
}

function partsInZone(epoch, tz) {
  if (!tz) {
    const d = new Date(epoch);
    return { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate() };
  }
  const p = {};
  new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(new Date(epoch)).forEach((x) => { p[x.type] = x.value; });
  return { y: +p.year, mo: +p.month - 1, d: +p.day };
}

function zoneOffsetMs(epoch, tz) {
  const p = {};
  new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(epoch)).forEach((x) => { p[x.type] = x.value; });
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - Math.floor(epoch / 1000) * 1000;
}

/** Epoch of a wall-clock time in `tz` (or the local zone when tz is null). Day overflow is normalised. */
function zonedToEpoch(y, mo, d, h, mi, s, tz) {
  const sec = s || 0;
  if (!tz) return new Date(y, mo, d, h, mi, sec, 0).getTime();
  const guess = Date.UTC(y, mo, d, h, mi, sec);
  const first = guess - zoneOffsetMs(guess, tz);
  return guess - zoneOffsetMs(first, tz); // second pass settles DST boundaries
}

function resolveClock(c, tz, nowMs, explicitOffsetMs) {
  const s = c.s || 0;
  if (explicitOffsetMs != null) {
    if (c.mon != null && c.year != null) {
      const at = Date.UTC(c.year, c.mon, c.day, c.h, c.mi, s) - explicitOffsetMs;
      return { at, passed: at <= nowMs, kind: 'date' };
    }
  }
  const today = partsInZone(nowMs, tz);
  if (c.mon != null) {
    let at;
    if (explicitOffsetMs != null) {
      const y = c.year != null ? c.year : today.y;
      at = Date.UTC(y, c.mon, c.day, c.h, c.mi, s) - explicitOffsetMs;
      if (c.year == null && at < nowMs - PAST_GRACE_MS) at = Date.UTC(today.y + 1, c.mon, c.day, c.h, c.mi, s) - explicitOffsetMs;
    } else {
      at = zonedToEpoch(c.year != null ? c.year : today.y, c.mon, c.day, c.h, c.mi, s, tz);
      if (c.year == null && at < nowMs - PAST_GRACE_MS) at = zonedToEpoch(today.y + 1, c.mon, c.day, c.h, c.mi, s, tz);
    }
    return { at, passed: at <= nowMs, kind: 'date' };
  }
  if (explicitOffsetMs != null) {
    const at = Date.UTC(today.y, today.mo, today.d, c.h, c.mi, s) - explicitOffsetMs;
    if (at > nowMs) return { at, passed: false, kind: 'clock' };
    if (nowMs - at <= PAST_GRACE_MS) return { at, passed: true, kind: 'clock' };
    return { at: Date.UTC(today.y, today.mo, today.d + 1, c.h, c.mi, s) - explicitOffsetMs, passed: false, kind: 'clock' };
  }
  const at = zonedToEpoch(today.y, today.mo, today.d, c.h, c.mi, s, tz);
  if (at > nowMs) return { at, passed: false, kind: 'clock' };
  if (nowMs - at <= PAST_GRACE_MS) return { at, passed: true, kind: 'clock' };
  return { at: zonedToEpoch(today.y, today.mo, today.d + 1, c.h, c.mi, s, tz), passed: false, kind: 'clock' };
}

/**
 * Parse the text that follows a cue such as "resets " or "try again ".
 * Returns { at, passed, kind, length } or null. `length` is how much of `rest` was consumed.
 */
function parseResetTime(rest, nowMs) {
  if (!rest) return null;
  const now = nowMs == null ? Date.now() : nowMs;

  const rel = DURATION_RE.exec(rest);
  if (rel) {
    let ms = 0;
    let m;
    DURATION_PART_RE.lastIndex = 0;
    while ((m = DURATION_PART_RE.exec(rel[1])) !== null) {
      const u = m[2].toLowerCase();
      const mult = UNIT_MAP[u] || UNIT_MS[u[0]];
      if (mult) ms += +m[1] * mult;
    }
    if (ms > 0) return { at: now + ms, passed: false, kind: 'relative', length: rel[0].length };
  }

  let match = NAMED_MONTH_RE.exec(rest);
  let isNumeric = false;
  if (!match || (match.groups.mon == null && match.groups.mon2 == null)) {
    const numMatch = ISO_OR_NUMERIC_RE.exec(rest);
    if (numMatch && (numMatch.groups.year != null || numMatch.groups.monNum != null || numMatch.groups.monNum2 != null || numMatch.groups.h != null || numMatch.groups.h24 != null || numMatch.groups.hcn != null)) {
      match = numMatch;
      isNumeric = true;
    }
  }
  if (!match) return null;
  const g = match.groups;
  let h; let mi; let s = 0;
  if (g.h != null) {
    h = +g.h; mi = g.m ? +g.m : 0; s = g.s ? +g.s : 0;
    if (h < 1 || h > 12) return null;
    const pm = g.ap.toLowerCase() === 'p';
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  } else if (g.h24 != null) {
    h = +g.h24; mi = +g.m24; s = g.s24 ? +g.s24 : 0;
    if (h > 23) return null;
  } else if (g.hcn != null) {
    h = +g.hcn; mi = g.mcn ? +g.mcn : 0; s = g.scn ? +g.scn : 0;
    if (h > 23) return null;
  } else {
    return null;
  }
  if (mi > 59 || s > 59) return null;

  let mon = null;
  let day = null;
  let year = null;
  if (isNumeric) {
    if (g.year != null) year = +g.year;
    if (g.monNum != null) { mon = +g.monNum - 1; day = +g.day; }
    else if (g.monNum2 != null) { mon = +g.monNum2 - 1; day = +g.day2; }
    if (mon != null && (mon < 0 || mon > 11 || day < 1 || day > 31)) return null;
  } else {
    const monStr = g.mon || g.mon2;
    if (monStr != null) {
      mon = MONTHS[monStr.slice(0, 3).toLowerCase()];
      day = +(g.day || g.day2);
      year = g.year != null ? +g.year : (g.year2 != null ? +g.year2 : null);
      if (mon === undefined || day < 1 || day > 31) return null;
    }
  }

  let length = match[0].length;
  let tz = null;
  let explicitOffsetMs = null;

  const after = rest.slice(length);
  const offM = TZ_OFFSET_RE.exec(after);
  if (offM) {
    const sign = offM[1] === '-' ? -1 : 1;
    const offH = +offM[2];
    const offMi = offM[3] ? +offM[3] : 0;
    explicitOffsetMs = sign * (offH * 60 + offMi) * 60000;
    length += offM[0].length;
  } else {
    const tzm = TZ_PAREN_RE.exec(after);
    if (tzm && isValidTimeZone(tzm[1])) {
      tz = tzm[1];
      length += tzm[0].length;
    } else {
      const zM = TZ_Z_RE.exec(after);
      if (zM) {
        explicitOffsetMs = 0;
        length += zM[0].length;
      } else {
        const nameM = TZ_NAMED_RE.exec(after);
        if (nameM) {
          const n = nameM[1].toUpperCase();
          if (n === 'UTC' || n === 'GMT') explicitOffsetMs = 0;
          else if (n === 'CST' || n === 'BJT') explicitOffsetMs = 8 * 3600 * 1000;
          else if (n === 'JST' || n === 'KST') explicitOffsetMs = 9 * 3600 * 1000;
          length += nameM[0].length;
        }
      }
    }
  }

  const r = resolveClock({ mon, day, year, h, mi, s }, tz, now, explicitOffsetMs);
  return { at: r.at, passed: r.passed, kind: r.kind, length };
}

const RESET_CUES = [
  /\b(?:will\s+)?resets?\s+(?:at\s+|on\s+|in\s+)?/ig,
  /\btry again\s+(?:at\s+|on\s+|in\s+)?/ig,
  /\blimit will reset\s+(?:at\s+|on\s+)?/ig,
  /\bavailable again\s+(?:at\s+|on\s+)?/ig,
  /\bretry\s+(?:after\s+|in\s+|at\s+)?/ig,
  /\bwait until\s+/ig,
  /\bresets?\s*[:：]\s*/ig,
  /\breset time\s*[:：]\s*/ig,
  /(?:将于|将在|重置时间[：:]\s*|重置于|预计于)\s*/ig,
];

/** Find the first reset time in a notice window. Returns { at, passed, kind, end } (end relative to window) or null. */
function extractReset(win, nowMs) {
  let best = null;
  for (const cue of RESET_CUES) {
    cue.lastIndex = 0;
    let m;
    while ((m = cue.exec(win)) !== null) {
      const start = m.index + m[0].length;
      const r = parseResetTime(win.slice(start, start + 90), nowMs);
      if (r && (!best || m.index < best.cueIndex)) best = Object.assign({ cueIndex: m.index, end: start + r.length }, r);
      if (r) break;
      if (m[0].length === 0) cue.lastIndex++;
    }
  }
  return best;
}

function normalise(s) {
  return s.replace(/\s+/g, ' ').replace(/[’‘]/g, "'").trim().toLowerCase();
}

const NOTICE_WINDOW = 500;

/**
 * Locate every usage-limit notice in `text`.
 * @param {string} text transcript text
 * @param {RegExp[]} patterns phrases that open a notice, e.g. /you've hit your .* limit/
 * @param {{now?: number, requireReset?: boolean}} [opts]
 * @returns {Array<{index:number,end:number,raw:string,key:string,resetAt:number|null,resetPassed:boolean}>}
 */
function findNotices(text, patterns, opts) {
  const o = opts || {};
  const now = o.now == null ? Date.now() : o.now;
  const starts = [];
  for (const p of patterns) {
    const re = new RegExp(p.source, p.flags.indexOf('g') === -1 ? p.flags + 'g' : p.flags);
    let m;
    while ((m = re.exec(text)) !== null) {
      starts.push({ index: m.index, matchEnd: m.index + m[0].length });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  starts.sort((a, b) => a.index - b.index);

  const notices = [];
  let prevEnd = -1;
  for (let i = 0; i < starts.length; i++) {
    const s = starts[i];
    if (s.index < prevEnd) continue; // another pattern matched inside the same notice
    let limit = s.index + NOTICE_WINDOW;
    for (let j = i + 1; j < starts.length; j++) {
      if (starts[j].index >= s.matchEnd) {
        const intermediate = text.slice(s.index, starts[j].index);
        const rInter = extractReset(intermediate, now);
        if (rInter) { limit = starts[j].index; break; }
      }
    }
    const win = text.slice(s.index, limit);
    const r = extractReset(win, now);
    if (!r && o.requireReset) continue;
    const end = s.index + (r ? r.end : s.matchEnd - s.index);
    prevEnd = end;
    const raw = text.slice(s.index, end);
    notices.push({
      index: s.index,
      end,
      raw: raw.replace(/\s+/g, ' ').trim(),
      key: normalise(raw),
      resetAt: r ? r.at : null,
      resetPassed: r ? r.passed : false,
    });
  }
  return notices;
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return d + 'd ' + h + 'h';
  if (h > 0) return h + 'h ' + String(m).padStart(2, '0') + 'm';
  if (m > 0) return m + 'm ' + String(s).padStart(2, '0') + 's';
  return s + 's';
}

function formatClock(epoch) {
  const d = new Date(epoch);
  const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const sameDay = new Date().toDateString() === d.toDateString();
  return sameDay ? hm : (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
}

module.exports = { parseResetTime, extractReset, findNotices, formatDuration, formatClock, normalise, PAST_GRACE_MS };
