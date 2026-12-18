'use strict';

// DOM-level tests against synthetic copies of the Claude Code / Codex composers.
// They need jsdom, which is deliberately not a dependency (keep the project light):
//   npm i --no-save jsdom && npm test
let JSDOM = null;
try { ({ JSDOM } = require('jsdom')); } catch (e) { JSDOM = null; }

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const { buildBundle } = require('../src/bundle');
const { TARGETS } = require('../src/targets');
const { createEngine } = require('../webview/engine');

const skip = JSDOM ? false : 'jsdom is not installed';
const FAST = { poll: 10, noLayout: true };

function page(html) {
  const dom = new JSDOM(`<!doctype html><html lang="zh-CN"><body>${html}</body></html>`, { url: 'https://webview.test/', pretendToBeVisual: true, runScripts: 'outside-only' });
  // jsdom has no layout: report every element as rendered unless a test says otherwise.
  dom.window.Element.prototype.getClientRects = function () { return this.__hidden ? [] : [{}]; };
  return { dom, window: dom.window, document: dom.window.document };
}

/** A composer whose button is enabled by input events, like Claude's React state would. */
function wireClaude(document) {
  const input = document.querySelector('[contenteditable]');
  const btn = document.querySelector('button');
  const feed = document.querySelector('.messagesContainer_a');
  input.addEventListener('input', () => { btn.disabled = input.textContent.trim() === ''; });
  btn.addEventListener('click', () => {
    const text = input.textContent.trim();
    if (btn.disabled || !text) return;
    feed.insertAdjacentHTML('beforeend', `<div>${text}</div>`);
    input.textContent = '';
    btn.disabled = true;
  });
  return { input, btn, feed };
}

function wireAcp(document) {
  const input = document.querySelector('#promptInput');
  const btn = document.querySelector('#sendStopBtn');
  const feed = document.querySelector('#messages');
  btn.addEventListener('click', () => {
    const text = (input.value || '').trim();
    if (btn.disabled || !text) return;
    feed.insertAdjacentHTML('beforeend', `<div class="message user">${text}</div>`);
    input.value = '';
  });
  return { input, btn, feed };
}

const CLAUDE_HTML = `
  <div class="messagesContainer_a"><div>hello</div></div>
  <div class="inputFooter_b">
    <div contenteditable="plaintext-only" role="textbox"></div>
    <button type="submit" class="sendButton_c" disabled></button>
  </div>`;

const ACP_HTML = `
  <div class="messages" id="messages"><div>hello</div></div>
  <div class="input-area" id="inputArea">
    <textarea id="promptInput"></textarea>
    <button class="send-stop-btn send" id="sendStopBtn">Send</button>
  </div>`;

test('Claude adapter: types into the composer and clicks send', { skip }, async () => {
  const { window, document } = page(CLAUDE_HTML);
  const { feed, input } = wireClaude(document);
  const adapter = require('../webview/adapters/claude-code').create({ window, document, timing: FAST });

  assert.equal(adapter.probe().input, true);
  assert.deepEqual(adapter.canSend(), { ok: true });
  assert.deepEqual(await adapter.send('continue'), { ok: true });
  assert.ok(feed.textContent.endsWith('continue'));
  assert.equal(input.textContent, '');
  window.close();
});

test('Claude adapter: never clobbers a draft and never presses Stop', { skip }, () => {
  const { window, document } = page(CLAUDE_HTML);
  const { input, btn } = wireClaude(document);
  const adapter = require('../webview/adapters/claude-code').create({ window, document, timing: FAST });

  input.textContent = 'half-written thought';
  assert.deepEqual(adapter.canSend(), { ok: false, reason: 'draft' });

  input.textContent = '';
  btn.disabled = false; // enabled while the input is empty == the Stop button
  assert.deepEqual(adapter.canSend(), { ok: false, reason: 'busy' });
  window.close();
});

test('Claude adapter: a send button that never enables fails cleanly and leaves no text behind', { skip }, async () => {
  const { window, document } = page(CLAUDE_HTML);
  const input = document.querySelector('[contenteditable]');
  const adapter = require('../webview/adapters/claude-code').create({ window, document, timing: FAST });
  const res = await adapter.send('continue');
  assert.deepEqual(res, { ok: false, reason: 'send-button-disabled' });
  assert.equal(input.textContent, '');
  window.close();
});

function wireCodex(document, mode) {
  const root = document.querySelector('[data-codex-composer-root]');
  const input = root.querySelector('[contenteditable]');
  const feed = document.querySelector('#thread');
  const btn = root.querySelector('button.send');
  const submit = () => {
    const text = input.textContent.trim();
    if (!text) return;
    feed.insertAdjacentHTML('beforeend', `<p>${text}</p>`);
    input.textContent = '';
    if (btn) btn.disabled = true;
  };
  if (btn) {
    btn.addEventListener('click', submit);
    input.addEventListener('input', () => { btn.disabled = input.textContent.trim() === ''; });
  }
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (mode === 'enter' || (mode === 'cmd' && (e.ctrlKey || e.metaKey))) submit();
  });
  return { input, feed };
}

const codexHtml = (button) => `
  <div id="thread"><p>thread</p></div>
  <div data-codex-composer-root>
    <div data-codex-composer><div class="ProseMirror" contenteditable="true"></div></div>
    <button type="button" aria-label="附加文件">+</button>
    ${button ? '<button type="button" class="send" aria-label="发送" disabled>↑</button>' : ''}
  </div>`;

test('Codex adapter: finds the send button by behaviour (localised label, type=button)', { skip }, async () => {
  const { window, document } = page(codexHtml(true));
  const { feed } = wireCodex(document, 'button-only'); // Enter does nothing here: only the button sends
  const adapter = require('../webview/adapters/codex').create({ window, document, timing: FAST });
  assert.equal(adapter.probe().enabledButtonsWhenIdle, 1, 'only the attach button is live while the draft is empty');
  assert.deepEqual(await adapter.send('continue'), { ok: true });
  assert.ok(feed.textContent.endsWith('continue'));
  window.close();
});

test('Codex adapter: falls back to Enter when there is no button', { skip }, async () => {
  const { window, document } = page(codexHtml(false));
  const { feed } = wireCodex(document, 'enter');
  const adapter = require('../webview/adapters/codex').create({ window, document, timing: FAST });
  assert.deepEqual(await adapter.send('continue'), { ok: true });
  assert.ok(feed.textContent.endsWith('continue'));
  window.close();
});

test('Codex adapter: Ctrl+Enter when the composer requires it', { skip }, async () => {
  const { window, document } = page(codexHtml(false));
  const { feed } = wireCodex(document, 'cmd');
  const adapter = require('../webview/adapters/codex').create({ window, document, timing: FAST });
  assert.deepEqual(await adapter.send('continue'), { ok: true });
  assert.ok(feed.textContent.endsWith('continue'));
  window.close();
});

test('Codex adapter: a draft in the composer is not part of the scanned transcript', { skip }, () => {
  const { window, document } = page(codexHtml(false));
  const adapter = require('../webview/adapters/codex').create({ window, document, timing: FAST });
  const before = adapter.readText();
  document.querySelector('.ProseMirror').textContent = 'typing a long draft here';
  assert.equal(adapter.readText(), before);
  assert.ok(before.includes('thread'));
  window.close();
});

test('Codex adapter: does not send while the composer is not rendered', { skip }, async () => {
  const { window, document } = page(codexHtml(true));
  wireCodex(document, 'enter');
  const adapter = require('../webview/adapters/codex').create({ window, document, timing: { poll: 10 } });
  assert.deepEqual(adapter.canSend(), { ok: true });
  document.querySelector('.ProseMirror').__hidden = true;
  assert.deepEqual(adapter.canSend(), { ok: false, reason: 'hidden' });
  window.close();
});

test('Codex adapter: pages that are mounted but not active are not scanned', { skip }, () => {
  const { window, document } = page(`<div data-app-shell-active-page="false"><p>你已达到使用上限。请稍后再试。</p></div>${codexHtml(true)}`);
  const adapter = require('../webview/adapters/codex').create({ window, document, timing: FAST });
  assert.equal(adapter.readText().includes('使用上限'), false);
  assert.equal(adapter.findNotices(adapter.readText(), { now: Date.now() }).length, 0);
  document.querySelector('#thread').insertAdjacentHTML('beforeend', '<p>你已达到使用上限。请稍后再试。</p>');
  assert.equal(adapter.findNotices(adapter.readText(), { now: Date.now() }).length, 1);
  window.close();
});

test('Codex adapter: ignores inert composers and respects drafts', { skip }, () => {
  const { window, document } = page(`<div inert>${codexHtml(false)}</div>` + codexHtml(false).replace('id="thread"', 'id="t2"'));
  const adapter = require('../webview/adapters/codex').create({ window, document, timing: FAST });
  const inputs = [...document.querySelectorAll('.ProseMirror')];
  assert.equal(inputs.length, 2);
  inputs[1].textContent = 'my draft';
  assert.deepEqual(adapter.canSend(), { ok: false, reason: 'draft' });
  window.close();
});

function codexTurn(t) {
  const { window, document } = page(codexHtml(true));
  t.after(() => window.close());
  const { feed, input } = wireCodex(document, 'button-only');
  const btn = document.querySelector('button.send');
  const root = document.querySelector('[data-codex-composer-root]');
  root.insertAdjacentHTML('afterbegin', '<div data-above-composer-conversation-id="thread-a"></div>');
  const adapter = require('../webview/adapters/codex').create({ window, document, timing: FAST }, { stopLabels: ['Stop'] });
  let time = Date.now();
  const engine = createEngine({
    adapter, storage: new Map(), now: () => time, config: { continueAfterTurn: true },
  });
  async function advance(seconds) {
    for (let i = 0; i < seconds; i++) { time += 1000; await engine.tick(); }
  }
  function emit(method, params, origin = window.location.origin) {
    const data = { type: 'mcp-notification', hostId: 'local', method, params };
    window.dispatchEvent(new window.MessageEvent('message', { origin, data }));
  }
  function notify(status, id = 'turn-1', threadId = 'thread-a', origin) {
    const method = status === 'inProgress' ? 'turn/started' : 'turn/completed';
    emit(method, { threadId, turn: { id, status } }, origin);
  }
  // Codex may queue a submission without adding a message to the transcript yet.
  const actions = [];
  input.addEventListener('input', () => actions.push('input'));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') actions.push('enter'); });
  btn.addEventListener('click', () => actions.push('click'));
  return { adapter, engine, feed, input, btn, advance, notify, emit, actions };
}

test('Codex: a panel opened mid-turn waits for the turn, even after a reasoning item ends', { skip }, async (t) => {
  const { adapter, feed, btn, advance, notify, emit } = codexTurn(t);
  btn.setAttribute('aria-label', '停止');
  await advance(12);
  const params = { threadId: 'thread-a', turnId: 'turn-1', item: { type: 'reasoning', id: 'r' } };
  emit('item/started', params);
  await advance(8);
  emit('item/completed', params);
  btn.setAttribute('aria-label', '发送');
  notify('completed', 'old-turn');
  await advance(60);
  assert.equal(feed.textContent, 'thread');
  assert.equal(adapter.isBusy(), true);
  notify('completed');
  await advance(15);
  assert.equal(feed.textContent, 'threadcontinue');
});

test('Codex: a late item cannot replace a known turn or reopen a cancelled one', { skip }, async (t) => {
  const { adapter, feed, advance, notify, emit } = codexTurn(t);
  await advance(12);
  notify('inProgress');
  await advance(8);
  emit('item/started', { threadId: 'thread-a', turnId: 'old-turn', item: { type: 'commandExecution' } });
  await advance(6);
  notify('completed', 'old-turn');
  await advance(15);
  assert.equal(adapter.isBusy(), true);
  notify('interrupted');
  emit('item/completed', { threadId: 'thread-a', turnId: 'turn-1', item: { type: 'reasoning' } });
  await advance(15);
  assert.equal(adapter.probe().turnStatus, 'cancelled');
  assert.equal(feed.textContent, 'thread');
});

test('Codex: waits through silent reasoning and UI changes for the matching successful turn', { skip }, async (t) => {
  const { adapter, feed, btn, advance, notify } = codexTurn(t);
  await advance(12);
  notify('inProgress');
  btn.setAttribute('aria-label', '停止');
  feed.textContent = '正在检查';
  await advance(60);
  assert.equal(feed.textContent, '正在检查');
  btn.setAttribute('aria-label', '发送');
  notify('completed', 'turn-1', 'thread-b');
  notify('completed', 'stale-turn');
  notify('completed', 'turn-1', 'thread-a', 'https://another.test');
  await advance(20);
  assert.deepEqual(adapter.canSend(), { ok: false, reason: 'busy' });
  assert.equal(feed.textContent, '正在检查');
  notify('completed');
  await advance(3);
  assert.equal(feed.textContent, '正在检查');
  await advance(10);
  notify('completed');
  await advance(20);
  assert.equal(feed.textContent, '正在检查continue');
});

test('Codex: interrupted and failed turns stay stopped, and a new turn can still finish', { skip }, async (t) => {
  const { feed, advance, notify } = codexTurn(t);
  await advance(12);
  for (const status of ['interrupted', 'failed']) {
    notify('inProgress', status);
    await advance(8);
    notify(status, status);
    await advance(20);
    assert.equal(feed.textContent, 'thread');
  }
  notify('inProgress', 'new');
  await advance(8);
  notify('completed', 'new');
  await advance(15);
  assert.equal(feed.textContent, 'threadcontinue');
});

test('Codex: Stop changing to Send cannot queue anything without turn notifications', { skip }, async (t) => {
  const { adapter, feed, btn, advance, actions } = codexTurn(t);
  await advance(12);
  btn.setAttribute('aria-label', '停止');
  assert.equal(btn.disabled, true);
  assert.equal(adapter.isBusy(), true);
  assert.deepEqual(await adapter.send('continue'), { ok: false, reason: 'busy' });
  await advance(20);
  btn.hidden = true;
  await advance(20);
  assert.equal(adapter.isBusy(), null);
  assert.equal(feed.textContent, 'thread');
  btn.hidden = false;
  btn.setAttribute('aria-label', '发送');
  await advance(60);
  assert.deepEqual(actions, []);
  assert.equal(feed.textContent, 'thread');
});

test('Codex: no typing before a matching completion, including during a 60 second quiet interval', { skip }, async (t) => {
  const { notify, btn, advance, actions, emit } = codexTurn(t);
  await advance(12);
  notify('inProgress');
  btn.setAttribute('aria-label', '停止');
  await advance(10);
  btn.setAttribute('aria-label', '发送');
  emit('thread/status/changed', { threadId: 'thread-a', status: { type: 'idle' } });
  notify('completed', 'other');
  await advance(60);
  assert.deepEqual(actions, []);
  notify('completed');
  await advance(20);
  assert.deepEqual(actions, ['input', 'click']);
});

test('Codex: never submit a queued action or use Enter when the send button changes after typing', { skip }, async (t) => {
  const { notify, input, btn, advance, actions } = codexTurn(t);
  await advance(12);
  notify('inProgress');
  await advance(10);
  input.addEventListener('input', () => btn.setAttribute('aria-label', 'Queue message'));
  notify('completed');
  await advance(20);
  assert.deepEqual(actions, ['input']);
  assert.equal(input.textContent, '');
});

test('Codex: a new active status invalidates a pending send even when the next start is missed', { skip }, async (t) => {
  const { notify, advance, actions, emit } = codexTurn(t);
  await advance(12);
  notify('inProgress');
  await advance(8);
  notify('completed');
  await advance(2);
  emit('thread/status/changed', { threadId: 'thread-a', status: { type: 'active' } });
  await advance(60);
  emit('thread/status/changed', { threadId: 'thread-a', status: { type: 'idle' } });
  await advance(12);
  assert.deepEqual(actions, []);
});

test('Codex: a reappearing Stop cancels an armed send so a stale completion cannot queue it', { skip }, async (t) => {
  const { notify, advance, actions, btn } = codexTurn(t);
  await advance(12);
  notify('inProgress');
  await advance(8);
  notify('completed');
  await advance(2);
  btn.setAttribute('aria-label', 'Stop');
  await advance(5);
  btn.setAttribute('aria-label', 'Send');
  await advance(60);
  assert.deepEqual(actions, []);
});

test('Codex: a turn starting as the draft appears prevents both clicking and Enter', { skip }, async (t) => {
  const { notify, advance, actions, input } = codexTurn(t);
  await advance(12);
  notify('inProgress');
  await advance(8);
  input.addEventListener('input', () => notify('inProgress', 'next-turn'), { once: true });
  notify('completed');
  await advance(15);
  assert.deepEqual(actions, ['input']);
  assert.equal(input.textContent, '');
});

test('Codex: never clicks Stop or queues a message if work starts during insertion', { skip }, async (t) => {
  const { adapter, input, feed, btn } = codexTurn(t);
  input.addEventListener('input', () => btn.setAttribute('aria-label', '排队'));
  assert.deepEqual(await adapter.send('continue'), { ok: false, reason: 'busy' });
  assert.equal(feed.textContent, 'thread');
  assert.equal(input.textContent, '');
});

for (const target of TARGETS) {
  test(`${target.label}: the injected bundle boots, shows the pill and sends after a simulated limit`, { skip }, async () => {
    const html = target.id === 'claude-code' ? CLAUDE_HTML : target.id === 'acp-client' ? ACP_HTML : codexHtml(true);
    const { window, document } = page(html);
    const feed = target.id === 'claude-code' ? wireClaude(document).feed : target.id === 'acp-client' ? wireAcp(document).feed : wireCodex(document, 'button-only').feed;

    const bundle = buildBundle(path.join(__dirname, '..'), target, { message: 'continue', defaultEnabled: true, resumeDelaySeconds: 0, fallbackWaitMinutes: 30, maxAttemptsPerLimit: 6, maxResumesPerDay: 20, debug: false });
    window.eval(bundle);
    const api = window.__agentAutoContinue;
    assert.ok(api, 'bundle registered its debug api');
    try {
      const pill = () => document.getElementById('agent-auto-continue-host').shadowRoot.querySelector('.pill').textContent;
      assert.match(pill(), /Auto-continue: on/);
      assert.equal(document.body.textContent.includes('Auto-continue'), false, 'pill text stays out of the transcript scan');

      api.simulate(4);
      await new Promise((r) => setTimeout(r, 1500));
      assert.match(pill(), /Continue at/);
      await new Promise((r) => setTimeout(r, 4500));
      assert.ok(feed.textContent.endsWith('continue'), 'message was sent: ' + feed.textContent);
      assert.equal(api.view().hasPending, false);
    } finally {
      api.stop();
      window.close();
    }
  });
}

function clock12(date) {
  const h = date.getHours() % 12 || 12;
  return `${h}:${String(date.getMinutes()).padStart(2, '0')}${date.getHours() < 12 ? 'am' : 'pm'}`;
}

// Same rule the Codex webview uses for {resetDate}: time only for today, otherwise date + time.
function codexResetDate(date, locale) {
  const now = new Date();
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString(locale, { timeStyle: 'short' })
    : date.toLocaleString(locale, { timeStyle: 'short', dateStyle: 'medium' });
}

for (const target of TARGETS) {
  test(`${target.label}: a live limit notice in the transcript is detected and answered`, { skip }, async () => {
    const html = target.id === 'claude-code' ? CLAUDE_HTML : target.id === 'acp-client' ? ACP_HTML : codexHtml(true);
    const { window, document } = page(html);
    const feed = target.id === 'claude-code' ? wireClaude(document).feed : target.id === 'acp-client' ? wireAcp(document).feed : wireCodex(document, 'button-only').feed;
    const fast = { message: 'continue', defaultEnabled: true, resumeDelaySeconds: 0, jitterSeconds: 0, fallbackWaitMinutes: 30, maxAttemptsPerLimit: 6, maxResumesPerDay: 20, debug: false, baselineMs: 300, stableMs: 300, settleMs: 500 };
    window.eval(buildBundle(path.join(__dirname, '..'), target, fast));
    const api = window.__agentAutoContinue;
    try {
      await new Promise((r) => setTimeout(r, 3200)); // baseline needs two scans
      const past = new Date(Date.now() - 2 * 60000); // the reset has already passed
      feed.insertAdjacentHTML('beforeend', target.id === 'codex'
        ? `<div>你已达到使用上限。升级套餐以继续，或在 ${codexResetDate(past, 'zh-CN')}后重试。</div>`
        : `<div>You've hit your session limit · resets ${clock12(past)}</div>`);
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(api.scan().length, 1);
      assert.ok(['waiting', 'sending', 'sent'].includes(api.view().kind), api.view().kind);
      await new Promise((r) => setTimeout(r, 4500));
      assert.ok(feed.textContent.endsWith('continue'), feed.textContent);
      assert.equal(api.view().kind, 'sent');
    } finally {
      api.stop();
      window.close();
    }
  });
}

test('Codex: diagnostics report what the script sees', { skip }, async () => {
  const { window, document } = page(codexHtml(true));
  wireCodex(document, 'button-only');
  const { version } = require('../package.json');
  window.eval(buildBundle(path.join(__dirname, '..'), TARGETS.find((t) => t.id === 'codex'), { message: 'continue', defaultEnabled: true, version }));
  const api = window.__agentAutoContinue;
  try {
    document.querySelector('#thread').insertAdjacentHTML('beforeend', '<p>你已达到使用上限。请稍后再试。</p>');
    api.engine.setAfterTurn(true);
    const d = api.diagnostics();
    const shadow = api.ui.host.shadowRoot;
    const pill = shadow.querySelector('.pill');
    for (const type of ['pointerdown', 'pointerup']) pill.dispatchEvent(new window.Event(type));
    assert.ok(shadow.querySelector('.menu').textContent.includes('v' + version));
    assert.match(shadow.querySelector('.turn-status').textContent, /Current thread unavailable/);
    assert.equal(d.version, version);
    assert.equal(d.target, 'codex');
    assert.equal(d.notices.length, 1);
    assert.equal(d.language.html, 'zh-CN');
    assert.ok(d.probe.templates >= 20);
    assert.ok(d.pageTextEnd.includes('使用上限'));
  } finally {
    api.stop();
    window.close();
  }
});
