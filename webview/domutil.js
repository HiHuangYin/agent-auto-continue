'use strict';

/** DOM helpers shared by the adapters. `env` = { document, window, timing? } so tests can inject a fake DOM. */
function createUtil(env) {
  const doc = env.document;
  const win = env.window;
  const pollMs = (env.timing && env.timing.poll) || 50;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function waitFor(fn, timeoutMs) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      let v = null;
      try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      if (Date.now() >= end) return null;
      await sleep(pollMs);
    }
  }

  function exec(cmd, arg) {
    try { return typeof doc.execCommand === 'function' ? !!doc.execCommand(cmd, false, arg) : false; } catch (e) { return false; }
  }

  function clearEditable(el) {
    el.focus();
    exec('selectAll');
    if (!exec('delete') && (el.textContent || '') !== '') el.textContent = '';
  }

  function insertText(el, text) {
    el.focus();
    if (exec('insertText', text)) return true;
    try {
      el.dispatchEvent(new win.InputEvent('beforeinput', { inputType: 'insertText', data: text, bubbles: true, cancelable: true }));
      el.textContent = text;
      el.dispatchEvent(new win.InputEvent('input', { inputType: 'insertText', data: text, bubbles: true }));
      return true;
    } catch (e) { return false; }
  }

  function pressEnter(el, mods) {
    const init = Object.assign({ key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }, mods || {});
    ['keydown', 'keypress', 'keyup'].forEach((type) => el.dispatchEvent(new win.KeyboardEvent(type, init)));
  }

  const trimmed = (el) => ((el && el.textContent) || '').replace(/\u200b/g, '').trim();

  return { sleep, waitFor, exec, clearEditable, insertText, pressEnter, trimmed };
}

module.exports = { createUtil };
