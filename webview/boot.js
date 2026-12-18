'use strict';

const { createEngine } = require('./engine');
const { createUi } = require('./ui');
const parser = require('./parser');

/**
 * Entry point of the injected script.
 * @param {object} config  settings seeded by the host extension
 * @param {{create: Function}} adapterModule  target adapter (claude-code / codex)
 * @param {{window: Window, document: Document}} [env]
 */
function start(config, adapterModule, env) {
  const win = (env && env.window) || window;
  const doc = (env && env.document) || document;
  if (win.__agentAutoContinue) return win.__agentAutoContinue; // already loaded in this page
  const e = { window: win, document: doc, timing: env && env.timing };

  const adapter = adapterModule.create(e, config);
  const prefix = 'agentAutoContinue.' + adapter.id + '.';
  const storage = {
    get: (k) => { try { return win.localStorage.getItem(prefix + k); } catch (err) { return null; } },
    set: (k, v) => { try { win.localStorage.setItem(prefix + k, v); } catch (err) { /* storage blocked */ } },
  };
  const log = (type, data) => { if (config.debug) console.log('[AutoContinue:' + adapter.id + ']', type, data); };

  const engine = createEngine({ adapter, storage, config, log });
  const ui = createUi({
    doc,
    win,
    storage,
    version: config.version,
    turnStatus: adapter.readTurn ? () => adapter.readTurn().status : null,
    message: () => config.message,
    getView: engine.view,
    actions: {
      toggle: () => { engine.toggle(); ui.render(); },
      resumeNow: () => engine.resumeNow(),
      cancel: () => { engine.cancel(); ui.render(); },
      arm: () => { engine.arm(); ui.render(); },
      simulate: (sec) => { engine.simulate(sec || 10); ui.render(); },
      toggleAfterTurn: () => { engine.setAfterTurn(!engine.view().afterTurn); ui.render(); },
      sendNow: () => { engine.sendNow().then(() => ui.render()); ui.render(); },
      diagnostics: () => copyText(JSON.stringify(api.diagnostics(), null, 2)),
    },
  });

  function copyText(text) {
    const fallback = () => {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      doc.body.appendChild(ta);
      ta.select();
      try { doc.execCommand('copy'); } catch (err) { /* nothing else to try */ }
      ta.remove();
    };
    try {
      if (win.navigator.clipboard && win.navigator.clipboard.writeText) win.navigator.clipboard.writeText(text).catch(fallback);
      else fallback();
    } catch (err) { fallback(); }
  }

  let observer = null;
  function observe() {
    if (observer || !doc.body || !win.MutationObserver) return;
    observer = new win.MutationObserver(() => engine.markDirty());
    observer.observe(doc.body, { childList: true, subtree: true, characterData: true });
  }

  let ticking = false;
  const tickTimer = win.setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try { observe(); await engine.tick(); } catch (err) { log('tick-error', String(err && err.stack || err)); } finally { ticking = false; }
  }, 1000);
  const renderTimer = win.setInterval(() => { try { ui.render(); } catch (err) { log('render-error', String(err)); } }, 1000);
  ui.render();

  const api = {
    diagnostics: () => {
      const text = adapter.readText() || '';
      let notices = [];
      try {
        notices = (adapter.findNotices ? adapter.findNotices(text, { now: Date.now() }) : parser.findNotices(text, adapter.noticePatterns, { requireReset: adapter.requireReset }))
          .map((n) => ({ raw: n.raw, resetAt: n.resetAt && new Date(n.resetAt).toString(), fromEnd: text.length - n.end }));
      } catch (err) { notices = [String(err)]; }
      return {
        at: new Date().toString(),
        target: adapter.id,
        version: config.version,
        config: Object.assign({}, config, { noticeTemplates: config.noticeTemplates ? Object.keys(config.noticeTemplates).length + ' locales' : undefined }),
        language: { html: doc.documentElement.lang, navigator: win.navigator && win.navigator.language },
        view: engine.view(),
        engine: engine.snapshot(),
        probe: adapter.probe(),
        notices,
        pageTextLength: text.length,
        pageTextEnd: text.slice(-500),
        events: engine.events,
      };
    },
    engine,
    adapter,
    ui,
    view: engine.view,
    events: engine.events,
    probe: () => adapter.probe(),
    simulate: engine.simulate,
    sendNow: engine.sendNow,
    scan: () => (adapter.findNotices
      ? adapter.findNotices(adapter.readText() || '', { now: Date.now() })
      : parser.findNotices(adapter.readText() || '', adapter.noticePatterns, { requireReset: adapter.requireReset })),
    stop: () => {
      win.clearInterval(tickTimer);
      win.clearInterval(renderTimer);
      if (observer) observer.disconnect();
      if (adapter.dispose) adapter.dispose();
      ui.destroy();
      delete win.__agentAutoContinue;
    },
  };
  win.__agentAutoContinue = api;
  log('started', { target: adapter.id, enabled: engine.isEnabled() });
  return api;
}

module.exports = { start };
