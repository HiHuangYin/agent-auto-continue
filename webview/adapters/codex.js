'use strict';

const { createUtil } = require('../domutil');
const parser = require('../parser');
const templates = require('../templates');

// Use the active composer's data attributes to associate Codex notifications with this panel.
const SEL = {
  inputs: [
    '[data-codex-composer] [contenteditable]:not([contenteditable="false"])',
    '[data-codex-composer][contenteditable]:not([contenteditable="false"])',
    '[data-codex-composer-root] [contenteditable]:not([contenteditable="false"])',
    '.ProseMirror[contenteditable="true"]',
  ],
  composerRoot: '[data-codex-composer-root]',
  thread: '[data-above-composer-conversation-id]',
  // Pages that stay mounted but are not shown, and non-rendered subtrees.
  inactive: '[inert],[hidden],[data-app-shell-active-page="false"]',
};

const SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1 };

// "You’ve hit your usage limit. … try again at 9:18 PM." as sent by the server.
const LEGACY_PATTERNS = [
  /you['’]ve\s+(?:hit|reached)\s+your\s+(?:[a-z0-9\-]+\s+){0,3}limit\b/i,
  /usage\s+limit\s+(?:has\s+been\s+)?reached\b/i,
];

function create(env, cfg) {
  const doc = env.document;
  const win = env.window;
  const util = createUtil(env);
  const needLayout = !(env.timing && env.timing.noLayout);
  const compiled = templates.compile(templates.BUILTIN, cfg && cfg.noticeTemplates);

  function inputCandidates() {
    const seen = new Set();
    const out = [];
    SEL.inputs.forEach((sel) => {
      let els;
      try { els = doc.querySelectorAll(sel); } catch (e) { return; }
      els.forEach((el) => { if (!seen.has(el) && !el.closest(SEL.inactive)) { seen.add(el); out.push(el); } });
    });
    return out;
  }

  const isShown = (el) => !needLayout || el.getClientRects().length > 0;

  function getInput() {
    const all = inputCandidates();
    return all.find(isShown) || all[0] || null;
  }

  // The whole page except the composer (a draft must not look like transcript text) and anything that
  // is mounted but not shown (other threads keep their pages in the DOM).
  function readText() {
    const body = doc.body;
    if (!body) return null;
    const NF = win.NodeFilter;
    const walker = doc.createTreeWalker(body, NF.SHOW_ELEMENT | NF.SHOW_TEXT, {
      acceptNode: (n) => {
        if (n.nodeType === 3) return NF.FILTER_ACCEPT;
        if (SKIP_TAGS[n.tagName] || n.matches(SEL.composerRoot) || n.matches(SEL.inactive)) return NF.FILTER_REJECT;
        return NF.FILTER_SKIP;
      },
    });
    const parts = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) parts.push(n.nodeValue);
    return parts.join('');
  }

  function findNotices(text, o) {
    const nav = win.navigator;
    const opts = Object.assign({ extraLocales: [doc.documentElement.lang, nav && nav.language] }, o);
    const own = templates.findNotices(text, compiled, opts);
    const legacy = parser.findNotices(text, LEGACY_PATTERNS, { now: opts.now, requireReset: false })
      .filter((n) => !own.some((m) => n.index < m.end && m.index < n.end));
    return own.concat(legacy).sort((a, b) => a.index - b.index);
  }

  function canSend() {
    const input = getInput();
    if (!input) return { ok: false, reason: 'no-input' };
    if (!isShown(input)) return { ok: false, reason: 'hidden' };
    if (util.trimmed(input)) return { ok: false, reason: 'draft' };
    if (isBusy(input)) return { ok: false, reason: 'busy' };
    return { ok: true };
  }

  const isEnabled = (b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true';
  function visibleButtons(root) {
    return Array.from(root.querySelectorAll('button')).filter((b) => !b.closest(SEL.inactive) && isShown(b));
  }
  function enabledButtons(root) {
    return visibleButtons(root).filter(isEnabled);
  }

  // Notifications are broadcast to all views. Keep only lifecycle metadata, including starts
  // that arrive before the new thread's composer mounts. Never use another thread's completion.
  const turns = new Map();
  function remember(threadId, id, status) {
    turns.delete(threadId);
    turns.set(threadId, { id, status });
    if (turns.size > 32) turns.delete(turns.keys().next().value);
  }
  function onMessage(event) {
    const msg = event.data;
    if (event.origin !== win.location.origin || msg?.type !== 'mcp-notification') return;
    const item = msg.method === 'item/started' || msg.method === 'item/completed';
    const completed = msg.method === 'turn/completed';
    if (!item && !completed && msg.method !== 'turn/started' && msg.method !== 'thread/status/changed') return;
    const { threadId, turn, turnId, status } = msg.params || {};
    if (!threadId || typeof threadId !== 'string') return;
    const current = turns.get(threadId);
    // Activity can invalidate a previous completion before we receive the next turn ID.
    // An idle thread by itself never proves that a turn finished successfully.
    if (msg.method === 'thread/status/changed') {
      if (status?.type === 'active') {
        if (current?.status !== 'inProgress') remember(threadId, null, 'active');
      } else if (current?.status === 'active') turns.delete(threadId);
      return;
    }
    const id = item ? turnId : turn?.id;
    if (!id || typeof id !== 'string') return;
    if (completed) {
      if (current?.id === id && current.status === 'inProgress') {
        current.status = turn.status === 'completed' ? 'completed' : 'cancelled';
      }
      return;
    }
    // After a mid-turn reload, a reasoning or tool item can identify the missed turn.
    // An item cannot end a turn, replace a running one, or reopen a cancelled one.
    if (current?.id === id) return;
    if (item && current?.id && (current.status === 'inProgress' || msg.method === 'item/completed')) return;
    remember(threadId, id, 'inProgress');
  }
  if (win.addEventListener) win.addEventListener('message', onMessage);
  function dispose() { win.removeEventListener?.('message', onMessage); }

  // Current Codex bundles can lack the named locale files used by older versions. A disabled
  // Stop still means busy. Typing during a run can replace it with Queue or Steer.
  function labels(defaults, localized) {
    return new Set(defaults.concat(localized || []).map((s) => s.trim().toLowerCase()));
  }
  const stopLabels = labels(['stop', '停止'], cfg?.stopLabels);
  const followUpLabels = labels(['queue', '排队', '加入佇列', 'steer', '引导', '引導'], cfg?.followUpLabels);
  const sendLabels = labels(['send', '发送', '傳送', '發送', '送信'], cfg?.sendLabels);
  function buttonLabel(b) {
    return (b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '')
      .trim().toLowerCase().replace(/\s*[(（]esc[)）]$/, '');
  }
  function controls(root) {
    let action = 'unknown';
    for (const b of visibleButtons(root)) {
      const label = buttonLabel(b);
      if (stopLabels.has(label)) return 'stop';
      if (followUpLabels.has(label) || b.getAttribute('aria-busy') === 'true') action = 'blocked';
      if (action === 'unknown' && (sendLabels.has(label) || b.hasAttribute('data-composer-voice-start'))) action = 'idle';
    }
    return action;
  }

  function readTurn(input = getInput()) {
    if (!input || !isShown(input)) return { key: null, busy: null };
    const root = input.closest(SEL.composerRoot);
    if (!root) return { key: null, busy: null };
    const threadId = root.querySelector(SEL.thread)?.getAttribute('data-above-composer-conversation-id');
    const turn = turns.get(threadId);
    const action = controls(root);
    const blocked = action === 'stop' || action === 'blocked';
    // Once a start was observed, only the matching successful completion can end this turn.
    // A lagging Stop after completion may delay a send, but must never arm another one.
    if (turn?.status === 'inProgress') return { key: turn, busy: true, blocked: true, status: turn.status };
    if (turn?.status === 'completed') return { key: turn, busy: action === 'idle' ? false : null, blocked, status: turn.status };
    if (turn?.status === 'active') return { key: null, busy: null, blocked: true, status: turn.status };
    if (turn) return { key: null, busy: null, blocked, status: turn.status };

    // The composer may show Send while Codex is still working and silently queue a
    // submission. Controls can veto a send but can never establish a completed turn.
    return { key: threadId || root, busy: null, blocked, status: threadId ? 'no-turn' : 'no-thread' };
  }

  function isBusy(input) {
    const state = readTurn(input);
    return state.blocked || state.busy;
  }

  function pasteText(input, text) {
    try {
      const dt = new win.DataTransfer();
      dt.setData('text/plain', text);
      input.dispatchEvent(new win.ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch (e) { /* not supported */ }
  }

  async function send(text, options) {
    const can = canSend();
    if (!can.ok) return can;
    const input = getInput();
    const root = input.closest(SEL.composerRoot) || doc.body;
    const initial = readTurn(input);
    const afterTurn = options?.afterTurn;
    if (afterTurn && (!options.key || initial.key !== options.key || initial.status !== 'completed' || initial.busy !== false)) {
      return { ok: false, reason: 'unconfirmed-turn' };
    }
    function abort(reason) {
      // Never erase anything the user typed during an asynchronous send attempt.
      if (getInput() === input && util.trimmed(input) === text.trim()) util.clearEditable(input);
      return { ok: false, reason };
    }
    function guard() {
      if (options?.stillEnabled && !options.stillEnabled()) return 'disabled';
      if (getInput() !== input || !isShown(input)) return 'composer-changed';
      const current = readTurn(input);
      if (current.blocked) return 'busy';
      if (current.key !== initial.key) return 'composer-changed';
      if (afterTurn && (current.status !== 'completed' || current.busy !== false)) return 'unconfirmed-turn';
      return null;
    }

    util.clearEditable(input);
    await util.sleep(60);
    const reason = guard();
    if (reason || util.trimmed(input)) return { ok: false, reason: reason || 'draft' };
    // Buttons that are live while the composer is empty (attach, mic, model picker…). The send button
    // is the one that becomes enabled once there is text, so it is found by behaviour, not by label.
    const before = afterTurn ? null : new Set(enabledButtons(root));

    util.insertText(input, text);
    let typed = await util.waitFor(() => util.trimmed(input).indexOf(text) !== -1, 800);
    if (!typed) {
      const reason = guard();
      if (reason || util.trimmed(input)) return abort(reason || 'draft');
      pasteText(input, text);
      typed = await util.waitFor(() => util.trimmed(input).indexOf(text) !== -1, 800);
    }
    if (!typed) return abort('insert-failed');

    if (afterTurn) {
      // Once React has processed the draft, only a positively identified Send button
      // may be clicked. Enter and newly enabled buttons can both enqueue a message.
      function sendButton() {
        const buttons = enabledButtons(root).filter((b) => sendLabels.has(buttonLabel(b)));
        return buttons.length === 1 ? buttons[0] : null;
      }
      const btn = await util.waitFor(sendButton, 1200);
      if (!btn) return abort('no-send-button');
      await util.sleep(100);
      const reason = guard();
      if (reason || util.trimmed(input) !== text.trim() || sendButton() !== btn) return abort(reason || 'composer-changed');
      btn.click();
      if (await util.waitFor(() => util.trimmed(input) === '', 1500)) return { ok: true };
      return abort('not-submitted');
    }

    // The send button (and Enter-to-submit) only act once React has processed the new draft.
    const fresh = await util.waitFor(() => {
      const added = enabledButtons(root).filter((b) => !before.has(b));
      return added.length === 1 ? added[0] : null;
    }, 1200);
    if (!fresh) await util.sleep(300);

    const attempts = [
      () => util.pressEnter(input),
      () => util.pressEnter(input),
      () => util.pressEnter(input, { ctrlKey: true }),
      () => util.pressEnter(input, { metaKey: true }),
    ];
    if (fresh) attempts.unshift(() => fresh.click());
    for (const attempt of attempts) {
      const reason = guard();
      if (reason || util.trimmed(input) !== text.trim()) return abort(reason || 'draft');
      attempt();
      if (await util.waitFor(() => util.trimmed(input) === '', 1500)) return { ok: true };
    }
    return abort('not-submitted');
  }

  function probe() {
    const input = getInput();
    const nav = win.navigator;
    return {
      target: 'codex',
      input: !!input,
      shown: input ? isShown(input) : false,
      composerRoot: !!doc.querySelector(SEL.composerRoot),
      inputCandidates: inputCandidates().length,
      enabledButtonsWhenIdle: input ? enabledButtons(input.closest(SEL.composerRoot) || doc.body).length : 0,
      templates: compiled.length,
      locale: { html: doc.documentElement.lang, navigator: nav && nav.language },
      canSend: canSend(),
      busy: isBusy(),
      turnStatus: readTurn(input).status,
    };
  }

  return { id: 'codex', label: 'Codex', tailSlack: 1500, readText, findNotices, canSend, isBusy, readTurn, send, probe, dispose };
}

module.exports = { create, SEL };
