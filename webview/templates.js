'use strict';

/**
 * Detection of UI-rendered limit notices that are localised by the host app.
 *
 * Codex does not show the server's English message. For `usageLimitExceeded` it renders its own
 * translated sentence, e.g. zh-CN: "你已达到使用上限。请在 2026年10月5日 02:00后重试。", where the
 * date comes from `toLocaleString(locale, …)`. So we match the app's own message templates (with a
 * `{resetDate}` placeholder) and recover the reset time by formatting candidate minutes with the same
 * locale and comparing, instead of guessing every locale's date format.
 */

const PLACEHOLDER = '{resetDate}';
const DAY = 86400000;

// Verified against the Codex webview bundle (localConversation.usageLimit.*).
const BUILTIN = {
  'en-US': {
    retry: "You've hit your usage limit. Try again at {resetDate}.",
    'retry.noReset': "You've hit your usage limit. Try again later.",
    upgrade: "You've hit your usage limit. Upgrade your plan to continue, or try again at {resetDate}.",
    'upgrade.noReset': "You've hit your usage limit. Upgrade your plan to continue, or try again later.",
    addCredits: "You've hit your usage limit. Add credits to continue, or try again at {resetDate}.",
    'addCredits.noReset': "You've hit your usage limit. Add credits to continue, or try again later.",
    upgradeOrAddCredits: "You've hit your usage limit. Upgrade your plan or add credits to continue, or try again at {resetDate}.",
    'upgradeOrAddCredits.noReset': "You've hit your usage limit. Upgrade your plan or add credits to continue, or try again later.",
    workspaceMember: "You've hit your usage limit. Contact your workspace owner for more access.",
    workspaceOwner: "You've hit your usage limit. Review your workspace's usage settings to continue.",
  },
  'zh-CN': {
    retry: '你已达到使用上限。请在 {resetDate}后重试。',
    'retry.noReset': '你已达到使用上限。请稍后再试。',
    upgrade: '你已达到使用上限。升级套餐以继续，或在 {resetDate}后重试。',
    'upgrade.noReset': '你已达到使用上限。升级套餐以继续，或稍后重试。',
    addCredits: '你已达到使用上限。请充值后继续，或在 {resetDate}再试。',
    'addCredits.noReset': '你已达到使用上限。请充值后继续，或稍后再试。',
    upgradeOrAddCredits: '你已达到使用上限。升级套餐或充值额度以继续，或在 {resetDate}后重试。',
    'upgradeOrAddCredits.noReset': '你已达到使用上限。升级套餐或充值额度以继续，或稍后再试。',
    workspaceMember: '你已达到使用上限。若需更多使用额度，请联系工作空间所有者。',
    workspaceOwner: '你已达到使用上限。查看工作空间的使用设置以继续。',
  },
};

/** Same length as the input, so indexes carry over: curly quotes and exotic spaces become plain ones. */
function fold(s) {
  return String(s).replace(/[’‘ʼ]/g, "'").replace(/[\u00a0\u202f\u2009]/g, ' ');
}

const unescapeIcu = (s) => String(s).replace(/''/g, "'");

/** { locale: { key: template } } -> flat list of { locale, lead, tail, hasReset }. */
function compile() {
  const seen = new Set();
  const out = [];
  for (let i = 0; i < arguments.length; i++) {
    const map = arguments[i] || {};
    for (const locale of Object.keys(map)) {
      const templates = map[locale] || {};
      for (const key of Object.keys(templates)) {
        const raw = fold(unescapeIcu(templates[key]));
        const at = raw.indexOf(PLACEHOLDER);
        const e = at < 0
          ? { locale, lead: raw, tail: '', hasReset: false }
          : { locale, lead: raw.slice(0, at), tail: raw.slice(at + PLACEHOLDER.length), hasReset: true };
        if (e.lead.length < 6) continue; // too short to be a safe needle
        const sig = [e.locale, e.lead, e.tail, e.hasReset].join('\u0000');
        if (seen.has(sig)) continue;
        seen.add(sig);
        out.push(e);
      }
    }
  }
  return out;
}

const dateCache = new Map();

/**
 * `body` starts with a date string produced by the app. Find which minute it formats.
 * Mirrors the app: today's date shows only `timeStyle: short`, any other day shows
 * `dateStyle: medium` + `timeStyle: short`.
 * @returns {{at: number, len: number} | null}
 */
function matchDate(body, tail, locales, now) {
  const dayKey = new Date(now).toDateString();
  const cacheKey = locales.join(',') + '|' + dayKey + '|' + tail + '|' + body;
  if (dateCache.has(cacheKey)) return dateCache.get(cacheKey);

  const today = new Date(now);
  const todayKey = today.toDateString();
  const from = now - 2 * DAY - (now % 60000);
  let best = null;
  for (const locale of locales) {
    let timeFmt;
    let fullFmt;
    try {
      timeFmt = new Intl.DateTimeFormat(locale, { timeStyle: 'short' });
      fullFmt = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
    } catch (e) { continue; }
    for (let t = from; t <= now + 10 * DAY; t += 60000) {
      const d = new Date(t);
      const cands = d.toDateString() === todayKey ? [timeFmt.format(d), fullFmt.format(d)] : [fullFmt.format(d)];
      for (const c of cands) {
        const f = fold(c);
        if (f.length > body.length || !body.startsWith(f)) continue;
        if (tail && !body.startsWith(tail, f.length)) continue;
        if (!best || f.length > best.len) best = { at: t, len: f.length };
      }
    }
    if (best) break;
  }
  if (dateCache.size > 200) dateCache.clear();
  dateCache.set(cacheKey, best);
  return best;
}

/**
 * Notices in `text` as { index, end, raw, key, resetAt, resetPassed } (same shape as parser.findNotices).
 * @param {string} text
 * @param {Array} compiled output of compile()
 * @param {{now?: number, extraLocales?: string[]}} [opts]
 */
function findNotices(text, compiled, opts) {
  const o = opts || {};
  const now = o.now == null ? Date.now() : o.now;
  const hay = fold(text);
  const hits = [];
  for (const c of compiled) {
    let from = 0;
    for (;;) {
      const i = hay.indexOf(c.lead, from);
      if (i < 0) break;
      from = i + c.lead.length;
      const bodyStart = i + c.lead.length;
      if (!c.hasReset) { hits.push({ index: i, end: bodyStart, resetAt: null }); continue; }
      const body = hay.slice(bodyStart, bodyStart + 90);
      const locales = [c.locale].concat(o.extraLocales || []).filter((l, k, a) => l && a.indexOf(l) === k);
      const m = matchDate(body, c.tail, locales, now);
      if (m) {
        hits.push({ index: i, end: bodyStart + m.len + c.tail.length, resetAt: m.at });
      } else {
        // The date format was not recognised: still a limit notice, just without a time.
        const tailAt = c.tail ? body.indexOf(c.tail, 1) : -1;
        hits.push({ index: i, end: bodyStart + (tailAt >= 0 ? tailAt + c.tail.length : 0), resetAt: null });
      }
    }
  }

  // Templates can share a sentence start (one is a prefix of another), so several may hit the same
  // spot. Keep the best explanation per spot: one that found a time, then the longest, then the earliest.
  const ranked = hits.slice().sort((a, b) =>
    (b.resetAt != null) - (a.resetAt != null) || (b.end - b.index) - (a.end - a.index) || a.index - b.index);
  const kept = [];
  for (const h of ranked) {
    if (!kept.some((k) => h.index < k.end && k.index < h.end)) kept.push(h);
  }
  kept.sort((a, b) => a.index - b.index);

  const notices = kept.map((h) => {
    const raw = text.slice(h.index, h.end).replace(/\s+/g, ' ').trim();
    return {
      index: h.index,
      end: h.end,
      raw,
      key: raw.toLowerCase().replace(/[’‘]/g, "'"),
      resetAt: h.resetAt,
      resetPassed: h.resetAt != null && h.resetAt <= now,
    };
  });
  return notices;
}

module.exports = { BUILTIN, PLACEHOLDER, compile, findNotices, matchDate, fold };
