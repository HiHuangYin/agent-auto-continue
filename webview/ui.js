'use strict';

const parser = require('./parser');

const STRINGS = {
  en: {
    off: 'Auto-continue: off',
    idle: 'Auto-continue: on',
    detectedArm: 'Limit detected · click to wait',
    waiting: (clock, left, approx) => 'Continue at ' + (approx ? '~' : '') + clock + ' (in ' + left + ')',
    sending: 'Sending…',
    blocked: (r) => (r === 'draft' ? 'Waiting: input box has a draft' : r === 'busy' ? 'Waiting: agent is busy' : r === 'hidden' ? 'Waiting: panel is not visible' : 'Waiting: ' + r),
    failed: 'Send failed – click for options',
    sent: 'Sent the message',
    gaveup: 'Gave up: limit hit again and again',
    capped: 'Daily auto-send cap reached',
    menuOn: 'Turn on',
    menuOff: 'Turn off',
    menuNow: 'Continue now (skip wait)',
    menuCancel: 'Stop waiting',
    menuArm: '⚡ Wait for the limit shown above',
    menuSimulate: '🧪 Test: simulate 10s countdown',
    menuSend: (m) => 'Send "' + m + '" now',
    menuDiag: 'Copy diagnostics',
    menuTurnOn: 'Also continue after each reply: turn on',
    menuTurnOff: (n, max) => 'Continue after each reply: ON (' + n + (max ? '/' + max : '') + ') – turn off',
    sentTurn: 'Sent continue after the reply',
    turncap: 'Reply-continue cap reached, switched off',
    turnTag: 'after reply',
    turnStatus: {
      'no-turn': 'Waiting for a turn notification',
      'no-thread': 'Current thread unavailable',
      active: 'Thread active',
      inProgress: 'Turn in progress',
      completed: 'Turn completion confirmed',
      cancelled: 'Turn interrupted or failed',
    },
    copied: 'Diagnostics copied',
    title: 'Agent Auto Continue',
    cardWaitingTitle: 'Armed & waiting for reset',
    cardWaitingDesc: (clock, left, approx) => 'Will send continue at ' + (approx ? '~' : '') + clock + ' (in ' + left + ')',
    cardDetectedTitle: 'Limit notice detected',
    cardDetectedDesc: 'A limit is on screen. Click "Wait for the limit shown above" to start countdown.',
    cardIdleTitle: 'Monitoring (ready)',
    cardIdleDesc: 'When a 429 error or usage limit appears, countdown will automatically begin.',
    cardOffTitle: 'Monitoring is off',
    cardOffDesc: 'Auto-continue is currently disabled.',
    cardBlockedTitle: 'Waiting for send condition',
  },
  zh: {
    off: '自动继续：关',
    idle: '自动继续：开（监控中）',
    detectedArm: '检测到限额 · 点击开启等待',
    waiting: (clock, left, approx) => (approx ? '约 ' : '') + clock + ' 自动继续（还有 ' + left + '）',
    sending: '发送中…',
    blocked: (r) => (r === 'draft' ? '等待：输入框里有草稿' : r === 'busy' ? '等待：智能体正忙' : r === 'hidden' ? '等待：面板当前不可见' : '等待：' + r),
    failed: '发送失败，点击查看选项',
    sent: '已发送继续消息',
    gaveup: '已放弃：限额反复触发',
    capped: '已达每日自动发送上限',
    menuOn: '开启自动监控',
    menuOff: '关闭自动监控',
    menuNow: '立即发送并继续（跳过倒计时）',
    menuCancel: '停止等待',
    menuArm: '⚡ 立即开始等待屏幕上的限额',
    menuSimulate: '🧪 测试倒计时（模拟 10 秒后发送）',
    menuSend: (m) => '立即发送 “' + m + '”',
    menuDiag: '复制诊断信息',
    menuTurnOn: '每条回复结束后也自动继续：开启',
    menuTurnOff: (n, max) => '每条回复结束后自动继续：已开（' + n + (max ? '/' + max : '') + '）– 点击关闭',
    sentTurn: '回复结束，已发送继续',
    turncap: '已达回复后继续的次数上限，已自动关闭',
    turnTag: '回复后',
    turnStatus: {
      'no-turn': '等待轮次通知',
      'no-thread': '未识别当前会话',
      active: '会话正在运行',
      inProgress: '本轮任务进行中',
      completed: '已确认本轮完成',
      cancelled: '本轮已中断或失败',
    },
    copied: '诊断信息已复制',
    title: 'Agent Auto Continue',
    cardWaitingTitle: '已锁定限额，倒计时中',
    cardWaitingDesc: (clock, left, approx) => '将在 ' + (approx ? '约 ' : '') + clock + ' 自动发送 continue（倒计时 ' + left + '）',
    cardDetectedTitle: '检测到限额提示',
    cardDetectedDesc: '屏幕上存在未激活的限额，点击下方“立即开始等待”即可启动倒计时。',
    cardIdleTitle: '正在监控（就绪）',
    cardIdleDesc: '遇到 429 报错或用量限额时，将自动解析重置时间并在重置后发送 continue。',
    cardOffTitle: '自动监控已关闭',
    cardOffDesc: '当前已暂停监控，点击开启以恢复。',
    cardBlockedTitle: '等待发送条件',
  },
};

const CSS = [
  ':host{all:initial}',
  '.wrap{position:relative;font:12px/1.4 var(--vscode-font-family,system-ui,sans-serif);color:var(--vscode-foreground,#ccc)}',
  '.pill{display:inline-block;padding:2px 10px;border-radius:12px;cursor:pointer;user-select:none;white-space:nowrap;opacity:.7;',
  'background:var(--vscode-editorWidget-background,#252526);border:1px solid var(--vscode-editorWidget-border,#454545);touch-action:none}',
  '.pill:hover{opacity:1}',
  '.pill.waiting,.pill.sending{opacity:1;border-color:var(--vscode-charts-yellow,#cca700)}',
  '.pill.canArm{opacity:1;border-color:var(--vscode-charts-orange,#d18616)}',
  '.pill.sent,.pill.sentTurn{opacity:1;border-color:var(--vscode-charts-green,#89d185)}',
  '.pill.blocked,.pill.failed,.pill.gaveup,.pill.capped,.pill.turncap{opacity:1;border-color:var(--vscode-editorError-foreground,#f14c4c)}',
  '.menu{position:absolute;right:0;bottom:100%;margin-bottom:4px;min-width:240px;max-width:320px;padding:6px;border-radius:6px;',
  'background:var(--vscode-menu-background,var(--vscode-editorWidget-background,#252526));',
  'border:1px solid var(--vscode-menu-border,var(--vscode-editorWidget-border,#454545));box-shadow:0 2px 10px rgba(0,0,0,.45)}',
  '.menu .card{padding:6px 8px;margin-bottom:6px;border-radius:4px;background:rgba(255,255,255,.05);border-left:3px solid var(--vscode-charts-blue,#3794ff)}',
  '.menu .card.waiting{border-left-color:var(--vscode-charts-yellow,#cca700);background:rgba(204,167,0,.12)}',
  '.menu .card.detected{border-left-color:var(--vscode-charts-orange,#d18616);background:rgba(209,134,22,.12)}',
  '.menu .card.off{border-left-color:var(--vscode-editorError-foreground,#f14c4c);opacity:.85}',
  '.menu .card-title{font-weight:600;margin-bottom:2px;display:flex;align-items:center;gap:4px}',
  '.menu .card-detail{font-size:11px;opacity:.85;line-height:1.35;word-break:break-all}',
  '.menu .card-notice{font-size:11px;margin-top:4px;padding:4px 6px;border-radius:3px;background:rgba(0,0,0,.25);max-height:70px;overflow-y:auto;white-space:pre-wrap}',
  '.menu button{display:block;width:100%;text-align:left;padding:4px 8px;border:0;border-radius:3px;background:transparent;color:inherit;font:inherit;cursor:pointer}',
  '.menu button:hover{background:var(--vscode-menu-selectionBackground,#04395e);color:var(--vscode-menu-selectionForeground,#fff)}',
  '.menu .hint{padding:2px 8px 4px;opacity:.7;max-width:260px;white-space:normal}',
].join('');

function pickLocale(win) {
  const lang = ((win && win.navigator && win.navigator.language) || 'en').toLowerCase();
  return lang.indexOf('zh') === 0 ? STRINGS.zh : STRINGS.en;
}

function createUi(o) {
  const doc = o.doc;
  const S = pickLocale(o.win);
  const now = o.now || Date.now;
  const posKey = 'ui.pos';

  const host = doc.createElement('div');
  host.id = 'agent-auto-continue-host';
  const root = host.attachShadow({ mode: 'open' }); // keeps our text out of the transcript scan
  const style = doc.createElement('style');
  style.textContent = CSS;
  const wrap = doc.createElement('div');
  wrap.className = 'wrap';
  const pill = doc.createElement('div');
  pill.className = 'pill';
  pill.setAttribute('role', 'button');
  pill.setAttribute('aria-label', S.title);
  wrap.appendChild(pill);
  root.appendChild(style);
  root.appendChild(wrap);

  let pos = { right: 10, bottom: 10 };
  try { const p = JSON.parse(o.storage.get(posKey) || 'null'); if (p && isFinite(p.right) && isFinite(p.bottom)) pos = p; } catch (e) { /* default */ }
  function applyPos() {
    host.style.cssText = 'all:initial;position:fixed;z-index:2147483000;right:' + pos.right + 'px;bottom:' + pos.bottom + 'px;';
  }
  applyPos();

  let menu = null;
  let lastView = null;
  let lastSig = '';
  let flashText = null;
  let flashUntil = 0;

  function closeMenu() { if (menu) { menu.remove(); menu = null; } }

  function item(label, fn) {
    const b = doc.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); fn(); });
    return b;
  }

  function openMenu() {
    closeMenu();
    const v = o.getView();
    menu = doc.createElement('div');
    menu.className = 'menu';

    // Status card
    const card = doc.createElement('div');
    const isWaiting = v.kind === 'waiting';
    const isDetected = !isWaiting && v.canArm;
    const isOff = !v.enabled;
    const isBlocked = v.kind === 'blocked';
    card.className = 'card' + (isWaiting ? ' waiting' : isDetected ? ' detected' : isOff ? ' off' : '');

    const cardTitle = doc.createElement('div');
    cardTitle.className = 'card-title';
    cardTitle.textContent = isWaiting ? '🟢 ' + S.cardWaitingTitle
      : isDetected ? '🟡 ' + S.cardDetectedTitle
      : isOff ? '🔴 ' + S.cardOffTitle
      : isBlocked ? '🟠 ' + S.cardBlockedTitle
      : '⚪ ' + S.cardIdleTitle;
    card.appendChild(cardTitle);

    const cardDetail = doc.createElement('div');
    cardDetail.className = 'card-detail';
    if (isWaiting) {
      cardDetail.textContent = S.cardWaitingDesc(parser.formatClock(v.resumeAt), parser.formatDuration(v.resumeAt - now()), v.estimated);
    } else if (isDetected) {
      cardDetail.textContent = S.cardDetectedDesc;
    } else if (isOff) {
      cardDetail.textContent = S.cardOffDesc;
    } else if (isBlocked) {
      cardDetail.textContent = S.blocked(v.reason);
    } else {
      cardDetail.textContent = S.cardIdleDesc + (v.afterTurn ? ' (' + S.turnTag + ')' : '');
    }
    card.appendChild(cardDetail);
    if (o.turnStatus && v.enabled && v.afterTurn) {
      const state = doc.createElement('div');
      state.className = 'card-detail turn-status';
      state.textContent = 'Codex · ' + (S.turnStatus[o.turnStatus()] || S.turnStatus['no-thread']);
      card.appendChild(state);
    }

    if (v.raw) {
      const noticeBox = doc.createElement('div');
      noticeBox.className = 'card-notice';
      noticeBox.textContent = v.raw;
      noticeBox.title = v.raw;
      card.appendChild(noticeBox);
    }
    menu.appendChild(card);

    if (v.canArm) menu.appendChild(item(S.menuArm, o.actions.arm));
    if (v.hasPending) {
      menu.appendChild(item(S.menuNow, o.actions.resumeNow));
      menu.appendChild(item(S.menuCancel, o.actions.cancel));
    }
    menu.appendChild(item(v.enabled ? S.menuOff : S.menuOn, o.actions.toggle));
    if (v.enabled) {
      if (o.actions.simulate) menu.appendChild(item(S.menuSimulate, () => o.actions.simulate(10)));
      menu.appendChild(item(v.afterTurn ? S.menuTurnOff(v.turnRuns, v.turnMax) : S.menuTurnOn, o.actions.toggleAfterTurn));
      menu.appendChild(item(S.menuSend(o.message()), o.actions.sendNow));
    }
    const diagLabel = o.version ? S.menuDiag + ' · v' + o.version : S.menuDiag;
    menu.appendChild(item(diagLabel, () => { o.actions.diagnostics(); flash(S.copied); }));
    wrap.appendChild(menu);
  }

  // Click toggles the menu; dragging (>4px) moves the pill instead.
  let drag = null;
  pill.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, right: pos.right, bottom: pos.bottom, moved: false };
    try { pill.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
  });
  pill.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
    drag.moved = true;
    pos = { right: Math.max(0, drag.right - dx), bottom: Math.max(0, drag.bottom - dy) };
    applyPos();
  });
  pill.addEventListener('pointerup', () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (moved) { try { o.storage.set(posKey, JSON.stringify(pos)); } catch (e) { /* ignore */ } return; }
    if (menu) closeMenu(); else openMenu();
  });
  const onOutsideClick = (e) => {
    if (menu && e.composedPath && e.composedPath().indexOf(host) === -1) closeMenu();
  };
  doc.addEventListener('pointerdown', onOutsideClick, true);

  function flash(text) {
    flashText = text;
    flashUntil = now() + 4000;
    render();
  }

  function label(v) {
    if (flashText && now() < flashUntil) return flashText;
    switch (v.kind) {
      case 'waiting': return S.waiting(parser.formatClock(v.resumeAt), parser.formatDuration(v.resumeAt - now()), v.estimated);
      case 'blocked': return S.blocked(v.reason);
      case 'failed': return S.failed;
      case 'idle':
        if (v.canArm) return S.detectedArm;
        return S.idle + (v.afterTurn ? ' · ' + S.turnTag : '');
      default: return (S[v.kind] || S.idle) + (v.afterTurn && v.kind === 'idle' ? ' · ' + S.turnTag : '');
    }
  }

  function render() {
    if (!host.isConnected && doc.body) doc.body.appendChild(host);
    const state = menu && menu.querySelector('.turn-status');
    if (state) state.textContent = 'Codex · ' + (S.turnStatus[o.turnStatus()] || S.turnStatus['no-thread']);
    const v = o.getView();
    lastView = v;
    const text = label(v);
    const sig = v.kind + '|' + text;
    if (sig === lastSig) return;
    lastSig = sig;
    pill.textContent = '⏱ ' + text;
    pill.className = 'pill ' + v.kind + (v.canArm && v.kind === 'idle' ? ' canArm' : '');
    const last = v.last ? ' · ' + v.last.type : '';
    pill.title = (v.raw || S.title) + last;
    if (menu) openMenu();
  }

  return { render, destroy: () => { doc.removeEventListener('pointerdown', onOutsideClick, true); host.remove(); }, host, get view() { return lastView; } };
}

module.exports = { createUi, STRINGS };
