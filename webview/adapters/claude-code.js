'use strict';

const { createUtil } = require('../domutil');

// Selectors verified against Claude Code 2.1.288 (webview/index.css). The class names carry a
// hashed suffix, so we only ever match on the stable prefix.
const SEL = {
  input: 'div[contenteditable="plaintext-only"][role="textbox"]',
  footer: '[class*="inputFooter_"]',
  sendButton: 'button[class*="sendButton_"]',
  transcript: '[class*="messagesContainer_"]',
};

function create(env, cfg) {
  const doc = env.document;
  const util = createUtil(env);
  const needLayout = !(env.timing && env.timing.noLayout);
  let lastOurText = '';

  const $ = (sel, root) => { try { return (root || doc).querySelector(sel); } catch (e) { return null; } };
  const getInput = () => $(SEL.input);
  const inputText = () => util.trimmed(getInput());

  function getSendButton() {
    const footer = $(SEL.footer);
    return (footer && $(SEL.sendButton, footer)) || $(SEL.sendButton);
  }

  // The send control doubles as Stop while Claude is busy: enabled although the input is empty.
  function sendIsStop() {
    const b = getSendButton();
    return !!b && !b.disabled && inputText() === '';
  }

  const isBusy = () => (getInput() ? sendIsStop() : null);

  function readText() {
    const root = $(SEL.transcript) || doc.body;
    return root ? root.textContent || '' : null;
  }

  function canSend() {
    const input = getInput();
    if (!input) return { ok: false, reason: 'no-input' };
    if (needLayout && input.getClientRects().length === 0) return { ok: false, reason: 'hidden' };
    const t = inputText();
    if (t && t !== lastOurText) return { ok: false, reason: 'draft' };
    if (sendIsStop()) return { ok: false, reason: 'busy' };
    return { ok: true };
  }

  // The composer is a React-controlled contenteditable: execCommand shows the text but React's
  // delegated onInput never fires, so the send button stays disabled. Call the component's own
  // onInput prop (its key suffix is hashed per render, hence the dynamic lookup).
  function notifyReact(el) {
    const key = Object.keys(el).find((k) => k.indexOf('__reactProps') === 0);
    const props = key && el[key];
    if (props && typeof props.onInput === 'function') {
      try { props.onInput({ target: el, currentTarget: el }); } catch (e) { /* shape changed */ }
    }
  }

  function wipe(input) {
    util.clearEditable(input);
    notifyReact(input);
    lastOurText = '';
  }

  async function send(text) {
    const input = getInput();
    if (!input) return { ok: false, reason: 'no-input' };
    util.clearEditable(input);
    lastOurText = text;
    if (!util.insertText(input, text)) { wipe(input); return { ok: false, reason: 'insert-failed' }; }
    notifyReact(input);

    // React enables the button on a later tick.
    const btn = await util.waitFor(() => {
      const b = getSendButton();
      return b && !b.disabled ? b : null;
    }, 2000);
    if (!btn) { wipe(input); return { ok: false, reason: 'send-button-disabled' }; }

    btn.click();
    const cleared = await util.waitFor(() => inputText() === '', 5000);
    if (!cleared) { wipe(input); return { ok: false, reason: 'not-submitted' }; }
    lastOurText = '';
    return { ok: true };
  }

  function probe() {
    const b = getSendButton();
    return {
      target: 'claude-code',
      input: !!getInput(),
      sendButton: !!b,
      sendButtonDisabled: b ? b.disabled : null,
      transcriptRoot: !!$(SEL.transcript),
      canSend: canSend(),
      busy: isBusy(),
    };
  }

  const customPatterns = (cfg && Array.isArray(cfg.customNoticePatterns))
    ? cfg.customNoticePatterns.map((p) => {
        try { return typeof p === 'string' ? new RegExp(p, 'i') : p; } catch (e) { return null; }
      }).filter(Boolean)
    : [];

  return {
    id: 'claude-code',
    label: 'Claude Code',
    // Text nodes of adjacent messages are concatenated without a separator, so no leading \b.
    // Supports Anthropic messages, 429 API errors, third-party LLMs (Doubao, DeepSeek, etc.) and Chinese notices.
    noticePatterns: [
      /you['’]ve\s+(?:hit|reached|exceeded)\s+(?:your|the)\s+[a-z0-9' \-]{0,40}?(?:limit|quota)\b/i,
      /(?:you\s+have|you['’]ve)\s+exceeded\s+(?:your|the)?\s*[a-z0-9' \-]{0,40}?(?:limit|quota)\b/i,
      /\d+\s*-?\s*hour\s+limit\s+reached\b/i,
      /(?:weekly|session|usage|opus|sonnet)\s+limit\s+reached\b/i,
      /(?:API\s+Error[:\s]+)?(?:Request\s+rejected\s*\(429\)|429\s+Too\s+Many\s+Requests|\b429\b)/i,
      /(?:monthly|daily|session|weekly|hourly|usage)\s+(?:usage\s+)?(?:quota|limit)\s+(?:exceeded|reached|is\s+reached)\b/i,
      /(?:rate\s*limit|quota)\s+(?:exceeded|reached)\b/i,
      /(?:insufficient_quota|rate_limit_exceeded)\b/i,
      /(?:超出|超过|达到)(?:每日|每月|当前)?(?:用量|使用|速率|请求)?(?:上限|限额|配额|限制)/i,
      /(?:配额|额度|用量)(?:不足|已用尽|超限|超额|已达到上限)/i,
      /请求过于频繁/i,
      ...customPatterns,
    ],
    requireReset: false,
    tailSlack: 1500,
    readText,
    canSend,
    isBusy,
    send,
    probe,
  };
}

module.exports = { create, SEL };
