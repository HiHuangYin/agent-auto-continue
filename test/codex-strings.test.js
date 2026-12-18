'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { extractUsageLimitTemplates, extractComposerLabels } = require('../src/codex-strings');

function fakeCodex(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aac-cx-'));
  const assets = path.join(dir, 'webview', 'assets');
  fs.mkdirSync(assets, { recursive: true });
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(assets, name), content);
  return dir;
}

test('reads the localised templates and the English defaults from the installed bundle', () => {
  const dir = fakeCodex({
    'zh-CN-3ed9eb1db28a.js': 'export default{"a.b":`x`,"localConversation.usageLimit.retry":`你已达到使用上限。请在 {resetDate}后重试。`,"localConversation.usageLimit.retry.noReset":`你已达到使用上限。请稍后再试。`,"z":`y`}',
    'de-DE-655320925615.js': 'x{"localConversation.usageLimit.retry":`Du hast dein Nutzungslimit erreicht. Versuch es am {resetDate} erneut.`}',
    'ja-JP-aaaaaaaaaaaa.js': 'nothing relevant here',
    'app-initial-0123abcd.js': 'f({id:`localConversation.usageLimit.retry`,defaultMessage:`You\'ve hit your usage limit. Try again at {resetDate}.`,description:`d`})',
    'other-chunk-0123456789ab.js': '"localConversation.usageLimit.retry":`not a locale file name`',
  });
  const t = extractUsageLimitTemplates(dir);
  assert.deepEqual(Object.keys(t).sort(), ['de-DE', 'en-US', 'zh-CN']);
  assert.equal(t['zh-CN'].retry, '你已达到使用上限。请在 {resetDate}后重试。');
  assert.equal(t['zh-CN']['retry.noReset'], '你已达到使用上限。请稍后再试。');
  assert.equal(t['en-US'].retry, "You've hit your usage limit. Try again at {resetDate}.");
});

test('an install without the strings gives an empty result instead of failing', () => {
  assert.deepEqual(extractUsageLimitTemplates(fakeCodex({})), {});
  assert.deepEqual(extractUsageLimitTemplates(path.join(os.tmpdir(), 'does-not-exist-aac')), {});
});

test('keeps localized Stop, Send and mid-turn actions separate', () => {
  const labels = extractComposerLabels(fakeCodex({
    'de-DE-655320925615.js': '{"composer.submitButtonTooltip.stop":`Stoppen`,"composer.submitButtonTooltip.send":`Senden`}',
    'fr-FR-0123456789ab.js': '{"composer.submitButtonTooltip.queue":"Mettre en file","composer.submitButtonTooltip.steer":"Réorienter"}',
  }));
  assert.deepEqual(labels.stopLabels, ['Stop', 'Stoppen']);
  assert.deepEqual(labels.sendLabels, ['Send', 'Senden']);
  assert.deepEqual(labels.followUpLabels, ['Queue', 'Steer', 'Mettre en file', 'Réorienter']);
});
