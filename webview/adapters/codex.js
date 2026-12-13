'use strict';

const { createUtil } = require('../domutil');
const parser = require('../parser');
const templates = require('../templates');

// The Codex webview is a hashed-class Tailwind app with localised labels, so we rely only on its
// stable data-* hooks and on behaviour (what becomes enabled), never on label text.
const SEL = {
  inputs: [
    '[data-codex-composer] [contenteditable]:not([contenteditable="false"])',
    '[data-codex-composer][contenteditable]:not([contenteditable="false"])',
    '[data-codex-composer-root] [contenteditable]:not([contenteditable="false"])',
    '.ProseMirror[contenteditable="true"]',
  ],
  composerRoot: '[data-codex-composer-root]',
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
  let lastOurText = '';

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
    const t = util.trimmed(input);
    if (t && t !== lastOurText) return { ok: false, reason: 'draft' };
    return { ok: true };
  }

  const isEnabled = (b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true';
  function enabledButtons(root) {
    return Array.from(root.querySelectorAll('button')).filter((b) => isEnabled(b) && isShown(b));
  }

  const stopLabels = ((cfg && cfg.stopLabels) || ['Stop']).map((s) => String(s).trim().toLowerCase());
  // While a turn runs the submit button becomes Stop (an enabled, labelled button although the draft is empty).
  function isBusy() {
    const input = getInput();
    if (!input || !isShown(input) || util.trimmed(input)) return null;
    const root = input.closest(SEL.composerRoot) || doc.body;
    return enabledButtons(root).some((b) => {
      const l = ((b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '')).trim().toLowerCase();
      return l && stopLabels.indexOf(l) !== -1;
    });
  }

  function pasteText(input, text) {
    try {
      const dt = new win.DataTransfer();
      dt.setData('text/plain', text);
      input.dispatchEvent(new win.ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch (e) { /* not supported */ }
  }

  function wipe(input) {
    util.clearEditable(input);
    lastOurText = '';
  }

  async function send(text) {
    const input = getInput();
    if (!input) return { ok: false, reason: 'no-input' };
    const root = input.closest(SEL.composerRoot) || doc.body;

    util.clearEditable(input);
    await util.sleep(60);
    // Buttons that are live while the composer is empty (attach, mic, model picker…). The send button
    // is the one that becomes enabled once there is text, so it is found by behaviour, not by label.
    const before = new Set(enabledButtons(root));

    lastOurText = text;
    util.insertText(input, text);
    let typed = await util.waitFor(() => util.trimmed(input).indexOf(text) !== -1, 800);
    if (!typed) {
      pasteText(input, text);
      typed = await util.waitFor(() => util.trimmed(input).indexOf(text) !== -1, 800);
    }
    if (!typed) { wipe(input); return { ok: false, reason: 'insert-failed' }; }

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
      attempt();
      if (await util.waitFor(() => util.trimmed(input) === '', 1500)) { lastOurText = ''; return { ok: true }; }
    }
    wipe(input);
    return { ok: false, reason: 'not-submitted' };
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
    };
  }

  return { id: 'codex', label: 'Codex', tailSlack: 1500, readText, findNotices, canSend, isBusy, send, probe };
}

module.exports = { create, SEL };
