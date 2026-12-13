'use strict';

process.env.TZ = 'Asia/Shanghai';

const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../webview/templates');

const at = (iso) => Date.parse(iso);
const NOW = at('2026-10-04T22:12:51+08:00'); // the evening the real limit was hit
const builtin = T.compile(T.BUILTIN);
const find = (text, o) => T.findNotices(text, builtin, Object.assign({ now: NOW }, o));

test('real zh-CN notice from the Codex UI: dated reset on another day', () => {
  const text = '……上一条回复你已达到使用上限。升级套餐以继续，或在 2026年10月5日 02:00后重试。';
  const [n] = find(text);
  assert.equal(n.raw, '你已达到使用上限。升级套餐以继续，或在 2026年10月5日 02:00后重试。');
  assert.equal(n.resetAt, at('2026-10-05T02:00:00+08:00'));
  assert.equal(n.end, text.length);
});

test('zh-CN: a reset later today shows the time only', () => {
  const [n] = find('你已达到使用上限。请在 23:30后重试。');
  assert.equal(n.resetAt, at('2026-10-04T23:30:00+08:00'));
});

test('zh-CN: all dated variants, and the no-time variants', () => {
  const dated = [
    '你已达到使用上限。请在 2026年10月5日 02:00后重试。',
    '你已达到使用上限。升级套餐以继续，或在 2026年10月5日 02:00后重试。',
    '你已达到使用上限。请充值后继续，或在 2026年10月5日 02:00再试。',
    '你已达到使用上限。升级套餐或充值额度以继续，或在 2026年10月5日 02:00后重试。',
  ];
  dated.forEach((t) => assert.equal(find(t)[0].resetAt, at('2026-10-05T02:00:00+08:00'), t));
  ['你已达到使用上限。请稍后再试。', '你已达到使用上限。升级套餐以继续，或稍后重试。',
    '你已达到使用上限。若需更多使用额度，请联系工作空间所有者。'].forEach((t) => {
    const [n] = find(t);
    assert.ok(n, t);
    assert.equal(n.resetAt, null);
  });
});

test('English UI strings, curly apostrophes included', () => {
  const [a] = find("You've hit your usage limit. Upgrade your plan to continue, or try again at Oct 5, 2026, 2:00 AM.");
  assert.equal(a.resetAt, at('2026-10-05T02:00:00+08:00'));
  const [b] = find('You’ve hit your usage limit. Try again at 11:05 PM.');
  assert.equal(b.resetAt, at('2026-10-04T23:05:00+08:00'));
  assert.equal(find('You’ve hit your usage limit. Try again later.')[0].resetAt, null);
});

test('other locales follow their own date format (templates come from the Codex bundle)', () => {
  const tpl = {
    'ja-JP': { retry: '利用制限に達しました。{resetDate}にもう一度お試しください。' },
    'de-DE': { retry: 'Du hast dein Nutzungslimit erreicht. Versuch es am {resetDate} erneut.' },
    'fi-FI': { retry: 'Olet saavuttanut käyttörajasi. Yritä uudelleen {resetDate}.' },
    'ca-ES': { retry: "Has arribat al teu límit d''ús. Torna-ho a provar el {resetDate}." },
  };
  const c = T.compile(tpl);
  const d = new Date('2026-10-05T02:00:00+08:00');
  const cases = {
    'ja-JP': `利用制限に達しました。${d.toLocaleString('ja-JP', { timeStyle: 'short', dateStyle: 'medium' })}にもう一度お試しください。`,
    'de-DE': `Du hast dein Nutzungslimit erreicht. Versuch es am ${d.toLocaleString('de-DE', { timeStyle: 'short', dateStyle: 'medium' })} erneut.`,
    'fi-FI': `Olet saavuttanut käyttörajasi. Yritä uudelleen ${d.toLocaleString('fi-FI', { timeStyle: 'short', dateStyle: 'medium' })}.`,
    'ca-ES': `Has arribat al teu límit d'ús. Torna-ho a provar el ${d.toLocaleString('ca-ES', { timeStyle: 'short', dateStyle: 'medium' })}.`,
  };
  for (const [loc, text] of Object.entries(cases)) {
    const [n] = T.findNotices(text, c, { now: NOW });
    assert.ok(n, loc + ': ' + text);
    assert.equal(n.resetAt, d.getTime(), loc);
  }
});

test('templates that share a sentence start do not shadow each other (ja-JP)', () => {
  const c = T.compile({
    'ja-JP': {
      retry: '利用制限に達しました。{resetDate}にもう一度お試しください。',
      upgrade: '利用制限に達しました。続行するにはプランをアップグレードするか、{resetDate}にもう一度お試しください。',
    },
  });
  const d = new Date('2026-10-05T02:00:00+08:00');
  const when = d.toLocaleString('ja-JP', { timeStyle: 'short', dateStyle: 'medium' });
  const [n, ...rest] = T.findNotices(`利用制限に達しました。続行するにはプランをアップグレードするか、${when}にもう一度お試しください。`, c, { now: NOW });
  assert.equal(rest.length, 0);
  assert.equal(n.resetAt, d.getTime());
});

test('a date format we cannot read still yields a notice, without a time', () => {
  const [n] = find('你已达到使用上限。请在 星期三后重试。');
  assert.ok(n);
  assert.equal(n.resetAt, null);
});

test('a time that has already passed is reported as such', () => {
  const [n] = T.findNotices('你已达到使用上限。请在 22:00后重试。', builtin, { now: NOW });
  assert.equal(n.resetAt, at('2026-10-04T22:00:00+08:00'));
  assert.equal(n.resetPassed, true);
});

test('several notices, the later one wins as the last element', () => {
  const text = '你已达到使用上限。请在 23:00后重试。继续你已达到使用上限。请在 2026年10月5日 02:00后重试。';
  const ns = find(text);
  assert.equal(ns.length, 2);
  assert.ok(ns[0].end <= ns[1].index);
  assert.equal(ns[1].resetAt, at('2026-10-05T02:00:00+08:00'));
});

test('unrelated text and short needles never match', () => {
  assert.equal(find('Some text about a usage limit and 使用上限 in passing.').length, 0);
  assert.deepEqual(T.compile({ x: { a: '{resetDate}' } }), []);
});

test('repeat lookups are cached (the scan runs every second)', () => {
  const text = '你已达到使用上限。请在 2026年10月5日 02:00后重试。';
  find(text);
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < 50; i++) find(text);
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 60, 'cached lookups are cheap');
});
