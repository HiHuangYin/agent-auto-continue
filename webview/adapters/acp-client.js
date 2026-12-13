'use strict';

const { createUtil } = require('../domutil');

const SEL = {
  input: '#promptInput',
  sendButton: '#sendStopBtn',
  transcript: '#messages',
};

function create(env, cfg) {
  const doc = env.document;
  const util = createUtil(env);
  const needLayout = !(env.timing && env.timing.noLayout);
  let lastOurText = '';

  const $ = (sel, root) => { try { return (root || doc).querySelector(sel); } catch (e) { return null; } };
  const getInput = () => $(SEL.input);
  const inputText = () => (getInput() ? getInput().value.trim() : '');
  const getSendButton = () => $(SEL.sendButton);

  function isBusy() {
    const b = getSendButton();
    const input = getInput();
    if (b && (b.classList.contains('stop') || (b.textContent && b.textContent.includes('Stop')))) return true;
    if (input && input.disabled) return true;
    return false;
  }

  function readText() {
    const root = $(SEL.transcript) || doc.body;
    return root ? root.textContent || '' : null;
  }

  function canSend() {
    const input = getInput();
    if (!input) return { ok: false, reason: 'no-input' };
    if (needLayout && input.getClientRects().length === 0) return { ok: false, reason: 'hidden' };
    if (input.disabled) return { ok: false, reason: 'disabled' };
    const t = inputText();
    if (t && t !== lastOurText) return { ok: false, reason: 'draft' };
    if (isBusy()) return { ok: false, reason: 'busy' };
    return { ok: true };
  }

  function wipe(input) {
    if (input) {
      input.value = '';
      try { input.dispatchEvent(new env.window.Event('input', { bubbles: true })); } catch (e) { /* best effort */ }
    }
    lastOurText = '';
  }

  async function send(text) {
    const input = getInput();
    if (!input) return { ok: false, reason: 'no-input' };
    lastOurText = text;
    input.value = text;
    try {
      input.dispatchEvent(new env.window.Event('input', { bubbles: true }));
      input.dispatchEvent(new env.window.Event('change', { bubbles: true }));
    } catch (e) { /* best effort */ }

    const btn = await util.waitFor(() => {
      const b = getSendButton();
      return b && !b.disabled && !isBusy() ? b : null;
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
      target: 'acp-client',
      input: !!getInput(),
      sendButton: !!b,
      sendButtonDisabled: b ? b.disabled : null,
      transcriptRoot: !!$(SEL.transcript),
      busy: isBusy(),
      canSend: canSend(),
    };
  }

  const customPatterns = (cfg && Array.isArray(cfg.customNoticePatterns))
    ? cfg.customNoticePatterns.map((p) => {
        try { return typeof p === 'string' ? new RegExp(p, 'i') : p; } catch (e) { return null; }
      }).filter(Boolean)
    : [];

  return {
    id: 'acp-client',
    label: 'ACP Client',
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
