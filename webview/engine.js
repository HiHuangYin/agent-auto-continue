'use strict';

const parser = require('./parser');

const DEFAULTS = {
  message: 'continue',
  defaultEnabled: true,
  resumeDelaySeconds: 45,
  jitterSeconds: 20,
  fallbackWaitMinutes: 30,
  maxAttemptsPerLimit: 6,
  maxEstimatedAttempts: 16,
  maxResumesPerDay: 20,
  maxSendFailures: 4,
  // Internal timings (ms); tests shrink them.
  scanMs: 1000,
  scanChars: 12000,
  baselineMs: 8000,
  stableMs: 2000,
  settleMs: 3000,
  maxLiveGrowth: 6000,
  absentCancelMs: 8000,
  movedOnChars: 20,
  restoreGraceMs: 30000,
  chainWindowMs: 10 * 60 * 1000,
  retryBaseMs: 30000,
  noteMs: 60000,
  continueAfterTurn: false,
  maxTurnContinues: 5,
  quietMs: 6000,       // allow streaming text to settle
  turnMinBusyMs: 3000, // a turn must have run at least this long to count
  turnIdleMs: 4000,    // and the panel must then stay idle this long before we continue
  debug: false,
};

/**
 * The state machine. It is DOM-free: everything target specific comes through `adapter`.
 *
 * adapter = {
 *   tailSlack: number,
 *   noticePatterns: RegExp[], requireReset: boolean,   // regex-based detection, or instead:
 *   findNotices(text, { now }): Notice[],               // adapter-specific detection
 *   readText(): string | null,
 *   readTurn?(): { key, busy: boolean | null }, // explicit signals only, null means unknown
 *   canSend(): { ok, reason? },
 *   send(text, { afterTurn, key }?): Promise<{ ok, reason? }>,
 * }
 *
 * Safety model: we only act on a limit notice that is (a) the last thing in the transcript and
 * (b) appeared while this panel was live. A notice that was already on screen when the panel
 * loaded (or when the whole transcript was swapped) is "baseline" and never triggers a send,
 * unless a persisted pending resume proves we were already waiting for it.
 */
function createEngine(opts) {
  const cfg = Object.assign({}, DEFAULTS, opts.config || {});
  const adapter = opts.adapter;
  const store = opts.storage;
  const now = opts.now || Date.now;
  const rand = opts.rand || Math.random;
  const onLog = opts.log || function () {};

  let events = [];
  try { events = JSON.parse(store.get('log') || '[]').slice(-40); } catch (e) { events = []; }
  function log(type, data) {
    events.push({ t: now(), type, data });
    if (events.length > 40) events.shift();
    try { store.set('log', JSON.stringify(events)); } catch (e) { /* storage unavailable */ }
    onLog(type, data);
  }

  let persisted = load();
  let phase = 'baseline';
  let baselineStart = now();
  let baselineMinMs = cfg.baselineMs;
  let ignored = null; // { key, count } of a notice we must not act on
  let lastLen = -1;
  let tailSig = '';
  let tailChangedAt = now();
  let absentSince = 0;
  let armedSeen = false; // the pending notice was observed during this page session
  let lastScanAt = 0;
  let dirty = true;
  let lastScan = { ready: false, notice: null };
  let cachedTail = null;
  let cachedNotices = [];
  let sending = false;
  let blocked = null;
  let note = null; // { kind, until }
  let busySince = 0;  // when the current busy stretch began (0 = idle)
  let busySeenMs = 0; // length of the last busy stretch
  let idleSince = 0;
  let muteQuietUntil = 0; // our own message showing up in the transcript is not agent activity
  let turnArmed = false; // a busy stretch finished and has not been answered yet
  let turnKey = null;

  function load() {
    let s = null;
    try { s = JSON.parse(store.get('state') || 'null'); } catch (e) { s = null; }
    s = s && typeof s === 'object' ? s : {};
    return { enabled: typeof s.enabled === 'boolean' ? s.enabled : null, pending: s.pending || null, lastSend: s.lastSend || null, daily: s.daily || null, afterTurn: typeof s.afterTurn === 'boolean' ? s.afterTurn : null, turnRuns: s.turnRuns || 0 };
  }
  function save() { try { store.set('state', JSON.stringify(persisted)); } catch (e) { /* storage unavailable */ } }

  function afterTurnOn() { return persisted.afterTurn == null ? !!cfg.continueAfterTurn : persisted.afterTurn; }
  function isEnabled() { return persisted.enabled == null ? !!cfg.defaultEnabled : persisted.enabled; }
  function dayKey(t) { const d = new Date(t); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function dailyCount(t) { return persisted.daily && persisted.daily.day === dayKey(t) ? persisted.daily.n : 0; }
  function setNote(kind, t) { note = { kind, until: t + cfg.noteMs }; }

  function scanOnce(t) {
    const text = adapter.readText();
    if (text == null) { lastScan = { ready: false, notice: null }; return; }
    const len = text.length;
    const tail = len > cfg.scanChars ? text.slice(-cfg.scanChars) : text;
    const sig = tail.slice(-400);
    if (sig !== tailSig) { tailSig = sig; tailChangedAt = t; }

    // The transcript was replaced wholesale (conversation switch / history load): re-baseline.
    if (phase === 'live' && lastLen >= 0 && Math.abs(len - lastLen) > cfg.maxLiveGrowth) {
      phase = 'baseline'; baselineStart = t; baselineMinMs = 0;
      armedSeen = false; // maybe another conversation now: the pending notice has to show up again
      log('rebaseline', { from: lastLen, to: len });
    }
    lastLen = len;

    if (tail !== cachedTail) {
      cachedNotices = adapter.findNotices
        ? adapter.findNotices(tail, { now: t })
        : parser.findNotices(tail, adapter.noticePatterns, { now: t, requireReset: adapter.requireReset });
      cachedTail = tail;
    }
    const notices = cachedNotices;
    let notice = null;
    if (notices.length) {
      const last = notices[notices.length - 1];
      if (tail.length - last.end <= adapter.tailSlack) {
        // `count` tells an identical notice that was appended again apart from the one we already handled.
        notice = Object.assign({}, last, { after: tail.length - last.end, count: notices.filter((n) => n.key === last.key).length, len });
      }
    }
    lastScan = { ready: true, notice, len };
    trackBusy(t);
  }

  function trackBusy(t) {
    let busy;
    if (adapter.readTurn) {
      // A quiet transcript is common during reasoning and tool calls. Only a confirmed
      // running -> idle transition in the same turn/composer may arm a continuation.
      const turn = adapter.readTurn();
      if (turn.key !== turnKey) {
        turnKey = turn.key;
        busySince = idleSince = 0;
        turnArmed = false;
      }
      busy = turn.busy;
      if (busy == null) { idleSince = 0; turnArmed = false; return; }
      if (busy) turnArmed = false;
    } else {
      const flag = adapter.isBusy ? adapter.isBusy() : null;
      busy = flag === true || (t >= muteQuietUntil && t - tailChangedAt < cfg.quietMs);
    }
    if (busy) {
      if (!busySince) busySince = t;
      idleSince = 0;
    } else {
      if (busySince) {
        busySeenMs = t - busySince;
        busySince = 0;
        idleSince = t;
        if (busySeenMs >= cfg.turnMinBusyMs) turnArmed = true;
      }
      if (!idleSince) idleSince = t;
    }
  }


  function createPending(notice, t, source) {
    const chain = persisted.lastSend && t - persisted.lastSend.at <= cfg.chainWindowMs ? persisted.lastSend.chain + 1 : 1;
    // Without a reset time every retry is a blind 30-minute poll, so allow many more of them.
    const cap = notice.resetAt == null ? Math.max(cfg.maxAttemptsPerLimit, cfg.maxEstimatedAttempts) : cfg.maxAttemptsPerLimit;
    if (source === 'live' && chain > cap) {
      ignored = { key: notice.key, count: notice.count };
      setNote('gaveup', t);
      log('gave-up', { chain });
      return;
    }
    let resetAt = notice.resetAt;
    let estimated = false;
    if (resetAt == null) { resetAt = t + cfg.fallbackWaitMinutes * 60000; estimated = true; }
    let at = resetAt <= t
      ? t + cfg.settleMs
      : resetAt + cfg.resumeDelaySeconds * 1000 + Math.floor(rand() * cfg.jitterSeconds * 1000);
    if (chain > 1) at = Math.max(at, t + cfg.retryBaseMs * Math.pow(2, chain - 2));
    armedSeen = true;
    persisted.pending = { key: notice.key, raw: notice.raw, after0: notice.after, len0: notice.len, resetAt, estimated, resumeAt: at, chain, failures: 0, createdAt: t, source, paused: false };
    save();
    log('pending', { raw: notice.raw, resumeAt: at, estimated, chain, source });
  }

  function cancelPending(reason) {
    if (!persisted.pending) return;
    log('cancel', { reason });
    // Whatever notice is still on screen must not immediately re-arm what the user/safety rules just stopped.
    if (reason !== 'disabled' && reason !== 'replaced' && lastScan.notice) ignored = { key: lastScan.notice.key, count: lastScan.notice.count };
    persisted.pending = null;
    absentSince = 0;
    save();
  }

  function isIgnored(n) { return !!ignored && ignored.key === n.key && n.count <= ignored.count; }

  function step(t) {
    if (!lastScan.ready) return;
    const notice = lastScan.notice;

    if (phase === 'baseline') {
      ignored = notice ? { key: notice.key, count: notice.count } : null;
      if (t - baselineStart >= baselineMinMs && t - tailChangedAt >= cfg.stableMs) {
        phase = 'live';
        const bp = persisted.pending;
        log('baseline-done', { ignored: ignored && ignored.key, pending: !!bp });
      } else {
        return;
      }
    }

    const p = persisted.pending;
    if (!notice) {
      ignored = null;
      if (p && !p.simulated) {
        // A notice that disappears without anything being added (e.g. a banner that clears once the
        // limit resets) is not "moved on"; only new content is.
        const grown = lastScan.len > (p.len0 || 0) + cfg.movedOnChars;
        if (armedSeen && !grown) { absentSince = 0; return; }
        if (!absentSince) absentSince = t;
        else if (t - absentSince >= (armedSeen ? cfg.absentCancelMs : cfg.restoreGraceMs)) cancelPending('moved-on');
      }
      return;
    }
    absentSince = 0;
    if (p && !p.simulated && p.key === notice.key && !armedSeen) {
      // Back from a reload / re-render: re-anchor on what the page shows now.
      armedSeen = true; p.after0 = notice.after; p.len0 = notice.len;
    }
    if (p && !p.simulated && p.key !== notice.key) cancelPending('replaced');
    else if (p && !p.simulated && notice.after > (p.after0 || 0) + cfg.movedOnChars) {
      cancelPending('moved-on'); // someone kept chatting after the notice
    }
    if (!persisted.pending && !sending && !isIgnored(notice)) createPending(notice, t, 'live');
  }

  async function attemptSend(t) {
    const p = persisted.pending;
    if (cfg.maxResumesPerDay > 0 && dailyCount(t) >= cfg.maxResumesPerDay) {
      cancelPending('daily-cap');
      setNote('capped', t);
      return;
    }
    const can = adapter.canSend();
    if (!can.ok) { blocked = can.reason || 'blocked'; return; }
    blocked = null;

    sending = true;
    log('send', { chain: p.chain, forced: !!p.force });
    let res;
    try { res = await adapter.send(cfg.message); } catch (e) { res = { ok: false, reason: String(e && e.message || e) }; }
    sending = false;
    const t2 = now();

    if (persisted.pending !== p) return; // cancelled while the send was in flight
    if (res && res.ok) {
      const day = dayKey(t2);
      persisted.daily = { day, n: dailyCount(t2) + 1 };
      persisted.lastSend = { at: t2, chain: p.chain, key: p.key };
      persisted.pending = null;
      ignored = { key: p.key, count: lastScan.notice && lastScan.notice.key === p.key ? lastScan.notice.count : 1 };
      setNote('sent', t2);
      save();
      log('sent', { chain: p.chain });
      return;
    }
    p.failures += 1;
    p.force = false;
    log('send-failed', { reason: res && res.reason, failures: p.failures });
    if (p.failures >= cfg.maxSendFailures) { p.paused = true; p.lastError = res && res.reason; } else p.resumeAt = t2 + cfg.retryBaseMs * Math.pow(2, p.failures - 1);
    save();
  }

  async function tick() {
    const t = now();
    if (!isEnabled()) return;
    if (dirty || t - lastScanAt >= cfg.scanMs) {
      dirty = false;
      lastScanAt = t;
      scanOnce(t);
      step(t);
    }
    if (!persisted.pending && !sending) await maybeContinueAfterTurn(t);
    const p = persisted.pending;
    if (!p || sending || p.paused || t < p.resumeAt) return;
    if (!p.simulated && !p.force) {
      if (phase !== 'live') return;
      const present = !!lastScan.notice && lastScan.notice.key === p.key;
      const vanished = armedSeen && !lastScan.notice && lastScan.len <= (p.len0 || 0) + cfg.movedOnChars;
      if (!present && !vanished) return;
      if (t - tailChangedAt < cfg.settleMs) return;
    }
    await attemptSend(t);
  }

  async function maybeContinueAfterTurn(t) {
    if (phase !== 'live') { turnArmed = false; return; }
    if (!turnArmed || !afterTurnOn() || !lastScan.ready) return;
    if (busySince || !idleSince || t - idleSince < cfg.turnIdleMs) return;
    if (adapter.readTurn && t - tailChangedAt < cfg.quietMs) return;
    // A limit notice ends the turn too; the limit flow (wait for the reset) owns that case.
    if (lastScan.notice) { turnArmed = false; return; }
    if (cfg.maxResumesPerDay > 0 && dailyCount(t) >= cfg.maxResumesPerDay) { turnArmed = false; setNote('capped', t); return; }
    if (cfg.maxTurnContinues > 0 && persisted.turnRuns >= cfg.maxTurnContinues) {
      turnArmed = false;
      persisted.afterTurn = false;
      persisted.turnRuns = 0;
      save();
      setNote('turncap', t);
      log('turn-cap', { max: cfg.maxTurnContinues });
      return;
    }
    const can = adapter.canSend();
    if (!can.ok) { blocked = can.reason || 'blocked'; return; }
    blocked = null;
    turnArmed = false;
    sending = true;
    log('send-turn', { runs: persisted.turnRuns + 1 });
    let res;
    try {
      res = await adapter.send(cfg.message, {
        afterTurn: true, key: turnKey,
        stillEnabled: () => isEnabled() && afterTurnOn() && !persisted.pending,
      });
    } catch (e) { res = { ok: false, reason: String(e && e.message || e) }; }
    sending = false;
    const t2 = now();
    muteQuietUntil = t2 + cfg.quietMs;
    if (res && res.ok) {
      persisted.turnRuns += 1;
      persisted.daily = { day: dayKey(t2), n: dailyCount(t2) + 1 };
      setNote('sentTurn', t2);
      log('sent-turn', { runs: persisted.turnRuns });
    } else {
      log('send-turn-failed', { reason: res && res.reason });
      setNote('failed', t2);
    }
    save();
  }

  function setAfterTurn(on) {
    persisted.afterTurn = !!on;
    persisted.turnRuns = 0;
    turnArmed = false;
    save();
  }

  function enable() {
    const t = now();
    persisted.enabled = true;
    turnArmed = false;
    phase = 'baseline'; baselineStart = t; baselineMinMs = 0;
    scanOnce(t);
    // Turning the switch on while a limit notice is on screen is an explicit request to wait it out.
    if (lastScan.notice && !persisted.pending) createPending(lastScan.notice, t, 'manual');
    save();
  }
  function disable() { persisted.enabled = false; cancelPending('disabled'); blocked = null; save(); }
  function toggle() { if (isEnabled()) disable(); else enable(); }

  function resumeNow() {
    const p = persisted.pending;
    if (!p) return;
    p.resumeAt = now(); p.paused = false; p.failures = 0; p.force = true;
    save();
  }

  /** Send the message right away (also usable as a quick self-test of the adapter). */
  async function sendNow() {
    if (sending) return { ok: false, reason: 'busy' };
    const can = adapter.canSend();
    if (!can.ok) { blocked = can.reason; return { ok: false, reason: can.reason }; }
    sending = true;
    let res;
    try { res = await adapter.send(cfg.message); } catch (e) { res = { ok: false, reason: String(e && e.message || e) }; }
    sending = false;
    log('send-now', res);
    setNote(res.ok ? 'sent' : 'failed', now());
    return res;
  }

  /** Debug: pretend a limit notice appeared and resume after `seconds`. */
  function simulate(seconds) {
    const t = now();
    persisted.pending = { key: 'simulated', raw: 'simulated limit', resetAt: t + seconds * 1000, estimated: false, resumeAt: t + seconds * 1000, chain: 1, failures: 0, createdAt: t, source: 'simulated', simulated: true, paused: false };
    save();
    log('pending', persisted.pending);
  }

  function arm() {
    const t = now();
    scanOnce(t);
    if (lastScan.notice && !persisted.pending) { createPending(lastScan.notice, t, 'manual'); return true; }
    return false;
  }

  function markDirty() { dirty = true; }

  /** Internal state for support: what the engine currently believes. */
  function snapshot() {
    return {
      phase,
      enabled: isEnabled(),
      pending: persisted.pending,
      lastSend: persisted.lastSend,
      daily: persisted.daily,
      ignored,
      armedSeen,
      scan: { ready: lastScan.ready, len: lastScan.len, notice: lastScan.notice },
      blocked,
      afterTurn: afterTurnOn(),
      turnRuns: persisted.turnRuns,
      turnArmed,
      busy: { since: busySince, lastMs: busySeenMs, idleSince },
    };
  }

  /** What the UI should show. */
  function view() {
    const t = now();
    if (note && note.until <= t) note = null;
    const p = persisted.pending;
    let kind;
    if (!isEnabled()) kind = 'off';
    else if (sending) kind = 'sending';
    else if (p && p.paused) kind = 'failed';
    else if (p && blocked && t >= p.resumeAt) kind = 'blocked';
    else if (p) kind = 'waiting';
    else if (note) kind = note.kind;
    else kind = 'idle';
    return {
      kind,
      enabled: isEnabled(),
      resumeAt: p ? p.resumeAt : null,
      estimated: p ? !!p.estimated : false,
      raw: p ? p.raw : (lastScan.notice ? lastScan.notice.raw : null),
      detectedNotice: lastScan.notice ? {
        raw: lastScan.notice.raw,
        resetAt: lastScan.notice.resetAt,
        resetPassed: lastScan.notice.resetPassed,
      } : null,
      reason: kind === 'blocked' ? blocked : (p && p.lastError) || null,
      canArm: isEnabled() && !p && !!lastScan.notice,
      last: events.length ? events[events.length - 1] : null,
      hasPending: !!p,
      afterTurn: afterTurnOn(),
      turnRuns: persisted.turnRuns,
      turnMax: cfg.maxTurnContinues,
      phase,
    };
  }

  return { tick, markDirty, snapshot, enable, disable, toggle, resumeNow, sendNow, setAfterTurn, simulate, arm, view, events, isEnabled, cancel: () => cancelPending('user') };
}

module.exports = { createEngine, DEFAULTS };
