'use strict';

process.env.TZ = 'Asia/Shanghai';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseResetTime, findNotices, formatDuration } = require('../webview/parser');

const NOW = Date.parse('2026-09-28T21:00:00+08:00');
const at = (iso) => Date.parse(iso);

test('clock time with an IANA zone resolves to the next occurrence', () => {
  const r = parseResetTime('1:20am (Asia/Shanghai)', NOW);
  assert.equal(r.at, at('2026-09-29T01:20:00+08:00'));
  assert.equal(r.passed, false);
});

test('clock time in another zone is converted', () => {
  const r = parseResetTime('10:10pm (Asia/Jerusalem)', NOW);
  assert.equal(r.at, at('2026-09-28T22:10:00+03:00'));
});

test('minutes are optional ("1pm")', () => {
  const r = parseResetTime('11pm', NOW);
  assert.equal(r.at, at('2026-09-28T23:00:00+08:00'));
});

test('local clock time later today (Codex "try again at 9:18 PM.")', () => {
  const r = parseResetTime('at 9:18 PM.', NOW);
  assert.equal(r.at, at('2026-09-28T21:18:00+08:00'));
  assert.equal(r.passed, false);
});

test('a clock time that just passed means the limit already reset', () => {
  const r = parseResetTime('9:18 PM', at('2026-09-28T21:30:00+08:00'));
  assert.equal(r.at, at('2026-09-28T21:18:00+08:00'));
  assert.equal(r.passed, true);
});

test('12am / 12pm', () => {
  assert.equal(parseResetTime('12am', at('2026-09-28T20:00:00+08:00')).at, at('2026-09-29T00:00:00+08:00'));
  assert.equal(parseResetTime('12pm', at('2026-09-28T08:00:00+08:00')).at, at('2026-09-28T12:00:00+08:00'));
});

test('explicit date with year (Codex weekly limit)', () => {
  const r = parseResetTime('at Sep 29th, 2026 2:19 AM.', NOW);
  assert.equal(r.at, at('2026-09-29T02:19:00+08:00'));
  assert.equal(r.kind, 'date');
});

test('date without year, with zone', () => {
  const r = parseResetTime('Oct 3, 2pm (UTC)', NOW);
  assert.equal(r.at, at('2026-10-03T14:00:00Z'));
});

test('relative durations', () => {
  assert.equal(parseResetTime('in 3 hours 20 minutes', NOW).at, NOW + (3 * 60 + 20) * 60000);
  assert.equal(parseResetTime('in 4 days 3 hours and 33 minutes.', NOW).at, NOW + ((4 * 24 + 3) * 60 + 33) * 60000);
  assert.equal(parseResetTime('in 45 min', NOW).at, NOW + 45 * 60000);
});

test('24-hour clock', () => {
  assert.equal(parseResetTime('at 23:30', NOW).at, at('2026-09-28T23:30:00+08:00'));
});

test('DST boundary is handled (3:30am EDT on the spring-forward day)', () => {
  const r = parseResetTime('3:30am (America/New_York)', at('2026-03-08T05:00:00Z'));
  assert.equal(r.at, at('2026-03-08T07:30:00Z'));
});

test('unparseable text returns null', () => {
  assert.equal(parseResetTime('later', NOW), null);
  assert.equal(parseResetTime('', NOW), null);
  assert.equal(parseResetTime('13pm', NOW), null);
  assert.equal(parseResetTime('at 25:99', NOW), null);
  assert.equal(parseResetTime('tomorrow 5pm', NOW), null);
});

const claude = require('../webview/adapters/claude-code').create({ document: {}, window: {} });
const codex = require('../webview/adapters/codex').create({
  document: { documentElement: { lang: 'zh-CN' } },
  window: { navigator: { language: 'zh-CN' } },
});
const GENERIC = [/you['’]ve\s+(?:hit|reached)\s+your\s+(?:[a-z0-9\-]+\s+){0,3}limit\b/i];

test('Claude session limit notice (real log text)', () => {
  const text = 'Working on it…You\'ve hit your session limit · resets 1:20am (Asia/Shanghai)';
  const [n] = findNotices(text, claude.noticePatterns, { now: NOW, requireReset: true });
  assert.equal(n.raw, "You've hit your session limit · resets 1:20am (Asia/Shanghai)");
  assert.equal(n.resetAt, at('2026-09-29T01:20:00+08:00'));
  assert.equal(n.end, text.length);
});

test('Claude monthly-spend notice still yields the session reset time', () => {
  const text = "You've hit your monthly spend limit · raise it at claude.ai/settings/usage?from=cc_cli_limit_message · your session limit resets 9:10pm (Asia/Shanghai)";
  const [n] = findNotices(text, claude.noticePatterns, { now: NOW, requireReset: true });
  assert.equal(n.resetAt, at('2026-09-28T21:10:00+08:00'));
});

test('older Claude formats', () => {
  const a = findNotices('5-hour limit reached ∙ resets 11pm', claude.noticePatterns, { now: NOW, requireReset: true });
  assert.equal(a.length, 1);
  assert.equal(a[0].resetAt, at('2026-09-28T23:00:00+08:00'));
  const b = findNotices('Weekly limit reached ∙ resets Oct 3, 10am', claude.noticePatterns, { now: NOW, requireReset: true });
  assert.equal(b[0].resetAt, at('2026-10-03T10:00:00+08:00'));
});

test('Codex usage limit notice (real log text, curly apostrophe)', () => {
  const text = 'Error: You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 9:18 PM.';
  const [n] = codex.findNotices(text, { now: NOW });
  assert.equal(n.resetAt, at('2026-09-28T21:18:00+08:00'));
  assert.ok(n.raw.endsWith('try again at 9:18 PM'), n.raw);
});

test('Codex notice with a full date', () => {
  const text = 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at Sep 29th, 2026 2:19 AM.';
  const [n] = codex.findNotices(text, { now: NOW });
  assert.equal(n.resetAt, at('2026-09-29T02:19:00+08:00'));
});

test('a notice without a time is kept when reset is optional, dropped when required', () => {
  const text = "You've hit your usage limit. Try again later.";
  const keep = findNotices(text, GENERIC, { now: NOW, requireReset: false });
  assert.equal(keep.length, 1);
  assert.equal(keep[0].resetAt, null);
  assert.equal(findNotices(text, GENERIC, { now: NOW, requireReset: true }).length, 0);
});

test('ordinary conversation is not a notice', () => {
  const text = 'Rate limits reset daily, so the quota resets 3pm. Use exponential backoff when you are limited.';
  assert.equal(findNotices(text, claude.noticePatterns, { now: NOW, requireReset: true }).length, 0);
  assert.equal(codex.findNotices(text, { now: NOW }).length, 0);
});

test('several notices come back in order and do not overlap', () => {
  const text = "You've hit your session limit · resets 1:20am (Asia/Shanghai)continueYou've hit your session limit · resets 6:20am (Asia/Shanghai)";
  const ns = findNotices(text, claude.noticePatterns, { now: NOW, requireReset: true });
  assert.equal(ns.length, 2);
  assert.ok(ns[0].end <= ns[1].index);
  assert.equal(ns[1].resetAt, at('2026-09-29T06:20:00+08:00'));
});

test('the next message may follow the time with no separator', () => {
  const [n] = findNotices("You've hit your session limit · resets 11:00pmcontinue", claude.noticePatterns, { now: NOW, requireReset: true });
  assert.equal(n.raw, "You've hit your session limit · resets 11:00pm");
  assert.equal(n.resetAt, at('2026-09-28T23:00:00+08:00'));
  assert.equal(parseResetTime('in 2 hoursYou', NOW).at, NOW + 2 * 3600000);
});

test('formatDuration', () => {
  assert.equal(formatDuration(3723000), '1h 02m');
  assert.equal(formatDuration(75000), '1m 15s');
  assert.equal(formatDuration(9000), '9s');
});

test('Doubao 429 rate limit error in Claude Code', () => {
  const text = 'API Error: Request rejected (429) · You have exceeded the monthly usage quota. It will reset at 2026-11-28 23:59:59 +0800 CST. We recommend upgrading your plan for more quota, or waiting for the reset. Request id: 0217954812897173a5ef8b5d1eba84c17b54858e5dd40fd32907f';
  const notices = findNotices(text, claude.noticePatterns, { now: NOW, requireReset: false });
  assert.equal(notices.length, 1);
  const n = notices[0];
  assert.equal(n.resetAt, at('2026-11-28T23:59:59+08:00'));
  assert.equal(n.resetPassed, false);
  assert.ok(n.raw.includes('429'));
  assert.ok(n.raw.includes('exceeded the monthly usage quota'));
});

test('numeric ISO dates, timezone offsets and Chinese dates', () => {
  assert.equal(parseResetTime('2026-11-28 23:59:59 +0800 CST', NOW).at, at('2026-11-28T23:59:59+08:00'));
  assert.equal(parseResetTime('2026-11-28 23:59:59 +08:00', NOW).at, at('2026-11-28T23:59:59+08:00'));
  assert.equal(parseResetTime('2026-11-28T23:59:59Z', NOW).at, at('2026-11-28T23:59:59Z'));
  assert.equal(parseResetTime('2026/11/28 23:59:59', NOW).at, at('2026-11-28T23:59:59+08:00'));
  assert.equal(parseResetTime('2026年11月28日 23:59:59', NOW).at, at('2026-11-28T23:59:59+08:00'));
  assert.equal(parseResetTime('在 10 分钟后', NOW).at, NOW + 10 * 60000);
});

test('Chinese limit notice patterns in Claude Code', () => {
  const text = '超出每月用量配额，将在 2026-11-28 23:59:59 重置。';
  const notices = findNotices(text, claude.noticePatterns, { now: NOW });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].resetAt, at('2026-11-28T23:59:59+08:00'));
});

test('custom notice patterns via config', () => {
  const customClaude = require('../webview/adapters/claude-code').create(
    { document: {}, window: {} },
    { customNoticePatterns: ['custom_quota_exceeded_error_(\\d+)'] }
  );
  const text = 'Error: custom_quota_exceeded_error_123. Retry in 15 minutes.';
  const notices = findNotices(text, customClaude.noticePatterns, { now: NOW });
  assert.equal(notices.length, 1);
  assert.equal(notices[0].resetAt, NOW + 15 * 60000);
});
