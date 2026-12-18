'use strict';

process.env.TZ = 'Asia/Shanghai';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../webview/engine');

const claude = require('../webview/adapters/claude-code').create({ document: {}, window: {} });
const codex = require('../webview/adapters/codex').create({
  document: { documentElement: { lang: 'zh-CN' } },
  window: { navigator: { language: 'zh-CN' } },
});

const START = Date.parse('2026-09-28T21:00:00+08:00'); // 21:00 in Shanghai
const NOTICE = "You've hit your session limit · resets 11:00pm (Asia/Shanghai)";
const SEC = 1000;

function setup(opts) {
  const o = Object.assign({ adapterBase: claude, text: 'earlier conversation', store: new Map(), config: {}, t: START }, opts);
  const world = { t: o.t, text: o.text, can: { ok: true }, result: { ok: true }, sent: [], echo: true, busy: false };
  const adapter = Object.assign({}, o.adapterBase, {
    readText: () => world.text,
    canSend: () => world.can,
    isBusy: () => world.busy,
    send: async (m) => {
      world.sent.push(m);
      if (world.result.ok && world.echo) world.text += m;
      return world.result;
    },
  });
  const storage = { get: (k) => (o.store.has(k) ? o.store.get(k) : null), set: (k, v) => o.store.set(k, v) };
  const engine = createEngine({ adapter, storage, now: () => world.t, rand: () => 0, config: Object.assign({ jitterSeconds: 0 }, o.config) });
  async function advance(ms) {
    for (let i = 0; i < ms / SEC; i++) { world.t += SEC; await engine.tick(); }
  }
  return { world, engine, advance, store: o.store, adapter };
}

async function settleBaseline(env) { await env.advance(12 * SEC); }

test('a notice that is already on screen at load is never acted on', async () => {
  const env = setup({ text: 'old chat' + NOTICE });
  await env.advance(60 * 60 * SEC);
  assert.equal(env.engine.view().hasPending, false);
  assert.deepEqual(env.world.sent, []);
  assert.equal(env.engine.view().canArm, true, 'but the user may arm it explicitly');
});

test('a live notice: wait for the reset, send "continue" once', async () => {
  const env = setup();
  await settleBaseline(env);
  env.world.text += NOTICE;
  await env.advance(2 * SEC);
  const v = env.engine.view();
  assert.equal(v.kind, 'waiting');
  assert.equal(v.resumeAt, Date.parse('2026-09-28T23:00:45+08:00'));

  await env.advance(2 * 3600 * SEC); // up to 23:00:xx, still before reset + delay
  assert.deepEqual(env.world.sent, []);
  await env.advance(60 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
  assert.equal(env.engine.view().hasPending, false);
  assert.equal(env.engine.view().kind, 'sent');

  await env.advance(10 * 60 * SEC);
  assert.deepEqual(env.world.sent, ['continue'], 'no repeat sends');
});

test('an already-passed reset resumes after a short settle', async () => {
  const env = setup({ t: Date.parse('2026-09-28T23:10:00+08:00') });
  await settleBaseline(env);
  env.world.text += NOTICE; // 11:00pm, now is ~11:10pm
  await env.advance(10 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
});

test('pending survives a reload and fires when the panel is back', async () => {
  const first = setup();
  await settleBaseline(first);
  first.world.text += NOTICE;
  await first.advance(2 * SEC);
  assert.equal(first.engine.view().hasPending, true);

  // "reload": new engine, same storage, same transcript, 90 minutes later
  const second = setup({ store: first.store, text: first.world.text, t: first.world.t + 90 * 60 * SEC });
  await settleBaseline(second);
  assert.equal(second.engine.view().hasPending, true);
  await second.advance(31 * 60 * SEC);
  assert.deepEqual(second.world.sent, ['continue']);
});

test('if the user continues manually, the pending resume is dropped', async () => {
  const env = setup();
  await settleBaseline(env);
  env.world.text += NOTICE;
  await env.advance(2 * SEC);
  env.world.text += 'user typed something else and the agent replied';
  await env.advance(3 * 3600 * SEC);
  assert.deepEqual(env.world.sent, []);
  assert.equal(env.engine.view().hasPending, false);
});

test('small changes in trailing UI chrome do not cancel the pending resume', async () => {
  const env = setup();
  await settleBaseline(env);
  env.world.text += NOTICE + 'Copy';
  await env.advance(2 * SEC);
  env.world.text += ' (3)';
  await env.advance(2 * 3600 * SEC + 60 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
});

test('a draft in the input box defers the send without losing it', async () => {
  const env = setup({ t: Date.parse('2026-09-28T23:10:00+08:00') });
  await settleBaseline(env);
  env.world.text += NOTICE;
  env.world.can = { ok: false, reason: 'draft' };
  await env.advance(30 * SEC);
  assert.deepEqual(env.world.sent, []);
  assert.equal(env.engine.view().kind, 'blocked');
  env.world.can = { ok: true };
  await env.advance(5 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
});

test('send failures back off, then pause until the user retries', async () => {
  const env = setup({ t: Date.parse('2026-09-28T23:10:00+08:00') });
  await settleBaseline(env);
  env.world.text += NOTICE;
  env.world.result = { ok: false, reason: 'not-submitted' };
  await env.advance(15 * 60 * SEC);
  assert.equal(env.world.sent.length, 4, 'maxSendFailures attempts');
  assert.equal(env.engine.view().kind, 'failed');
  await env.advance(60 * 60 * SEC);
  assert.equal(env.world.sent.length, 4, 'paused');

  env.world.result = { ok: true };
  env.engine.resumeNow();
  await env.advance(3 * SEC);
  assert.equal(env.world.sent.length, 5);
  assert.equal(env.engine.view().hasPending, false);
});

test('a limit that comes straight back is retried with backoff and eventually abandoned', async () => {
  const env = setup({ t: Date.parse('2026-09-28T23:10:00+08:00'), config: { maxAttemptsPerLimit: 3 } });
  await settleBaseline(env);
  // the agent answers every "continue" with the same limit notice again
  const origSend = env.adapter.send;
  env.world.echo = false;
  env.adapter.send = async (m) => { const r = await origSend(m); env.world.text += m + NOTICE; return r; };
  env.world.text += NOTICE;
  await env.advance(2 * 3600 * SEC);
  assert.equal(env.world.sent.length, 3);
  assert.equal(env.engine.view().hasPending, false);
  await env.advance(3600 * SEC);
  assert.equal(env.world.sent.length, 3, 'gave up');
});

test('daily cap stops automatic sends', async () => {
  const env = setup({ t: Date.parse('2026-09-28T23:10:00+08:00'), config: { maxResumesPerDay: 1 } });
  await settleBaseline(env);
  env.world.text += NOTICE;
  await env.advance(10 * SEC);
  assert.equal(env.world.sent.length, 1);
  await env.advance(15 * 60 * SEC); // outside the chain window, so it is a fresh limit
  env.world.text += 'worked a while' + NOTICE;
  await env.advance(15 * SEC);
  assert.equal(env.world.sent.length, 1);
  assert.equal(env.engine.view().kind, 'capped');
});

test('replacing the whole transcript (conversation switch) re-baselines instead of triggering', async () => {
  const env = setup();
  await settleBaseline(env);
  env.world.text = 'a completely different conversation '.repeat(400) + NOTICE;
  await env.advance(60 * SEC);
  assert.equal(env.engine.view().hasPending, false);
  assert.deepEqual(env.world.sent, []);
});

test('turning the switch on while a notice is on screen arms it', async () => {
  const env = setup({ text: 'old' + NOTICE, config: { defaultEnabled: false } });
  await env.advance(30 * SEC);
  assert.equal(env.engine.view().kind, 'off');
  env.engine.enable();
  assert.equal(env.engine.view().hasPending, true);
  await env.advance(2 * 3600 * SEC + 60 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
});

test('a notice that vanishes without new content (banner cleared at reset) does not cancel the resume', async () => {
  const env = setup();
  await settleBaseline(env);
  const before = env.world.text;
  env.world.text += NOTICE;
  await env.advance(2 * SEC);
  env.world.text = before; // the notice disappears, nothing was added
  await env.advance(2 * 3600 * SEC + 60 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
});

test('a restored resume never fires into a page that does not show its notice', async () => {
  const first = setup();
  await settleBaseline(first);
  first.world.text += NOTICE;
  await first.advance(2 * SEC);
  const second = setup({ store: first.store, text: 'some other conversation', t: first.world.t + 60 * 60 * SEC });
  await second.advance(3 * 3600 * SEC);
  assert.deepEqual(second.world.sent, []);
  assert.equal(second.engine.view().hasPending, false);
});

test('a conversation switch drops the pending resume', async () => {
  const env = setup();
  await settleBaseline(env);
  env.world.text += NOTICE;
  await env.advance(2 * SEC);
  env.world.text = 'another conversation entirely '.repeat(10);
  await env.advance(3 * 3600 * SEC);
  assert.deepEqual(env.world.sent, []);
});

test('"Stop waiting" is not undone by the notice that is still on screen', async () => {
  const env = setup();
  await settleBaseline(env);
  env.world.text += NOTICE;
  await env.advance(2 * SEC);
  env.engine.cancel();
  await env.advance(3 * 3600 * SEC);
  assert.deepEqual(env.world.sent, []);
  assert.equal(env.engine.view().hasPending, false);
  assert.equal(env.engine.view().canArm, true);
  assert.equal(env.engine.arm(), true);
});

test('disabled engine never sends and disabling cancels a pending resume', async () => {
  const env = setup();
  await settleBaseline(env);
  env.world.text += NOTICE;
  await env.advance(2 * SEC);
  env.engine.disable();
  await env.advance(3 * 3600 * SEC);
  assert.deepEqual(env.world.sent, []);
});

test('notice without a reset time (Codex) falls back to a fixed wait', async () => {
  const env = setup({ adapterBase: codex, text: 'thread' });
  await settleBaseline(env);
  env.world.text += "You've hit your usage limit. Try again later.";
  await env.advance(2 * SEC);
  const v = env.engine.view();
  assert.equal(v.estimated, true);
  assert.equal(v.resumeAt - env.world.t < 31 * 60 * SEC, true);
  await env.advance(31 * 60 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
});

test('Codex (zh-CN UI): the app\'s own Chinese notice with a dated reset arms and resumes', async () => {
  const env = setup({ adapterBase: codex, text: 'thread' });
  await settleBaseline(env);
  env.world.text += '你已达到使用上限。升级套餐以继续，或在 2026年9月29日 02:00后重试。';
  await env.advance(2 * SEC);
  const v = env.engine.view();
  assert.equal(v.kind, 'waiting');
  assert.equal(v.estimated, false);
  assert.equal(v.resumeAt, Date.parse('2026-09-29T02:00:45+08:00'));
  await env.advance(5 * 3600 * SEC + 2 * 60 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
});

test('Codex: the "no reset time yet" message is replaced by the dated one once usage loads', async () => {
  const env = setup({ adapterBase: codex, text: 'thread' });
  await settleBaseline(env);
  env.world.text += '你已达到使用上限。升级套餐以继续，或稍后重试。';
  await env.advance(3 * SEC);
  assert.equal(env.engine.view().estimated, true);
  env.world.text = 'thread你已达到使用上限。升级套餐以继续，或在 2026年9月29日 02:00后重试。';
  await env.advance(3 * SEC);
  assert.equal(env.engine.view().estimated, false);
  assert.equal(env.engine.view().resumeAt, Date.parse('2026-09-29T02:00:45+08:00'));
});

test('unknown reset time: keeps polling far longer before giving up', async () => {
  const env = setup({ adapterBase: codex, text: 'thread', config: { maxAttemptsPerLimit: 3, fallbackWaitMinutes: 10 } });
  await settleBaseline(env);
  const origSend = env.adapter.send;
  env.world.echo = false;
  env.adapter.send = async (m) => { const r = await origSend(m); env.world.text += '你已达到使用上限。请稍后再试。'; return r; };
  env.world.text += '你已达到使用上限。请稍后再试。';
  await env.advance(5 * 3600 * SEC);
  assert.ok(env.world.sent.length > 3, 'sent ' + env.world.sent.length);
  assert.ok(env.world.sent.length <= 16);
});

test('Codex notice with its own clock time', async () => {
  const env = setup({ adapterBase: codex, text: 'thread' });
  await settleBaseline(env);
  env.world.text += 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at 9:18 PM.';
  await env.advance(2 * SEC);
  assert.equal(env.engine.view().resumeAt, Date.parse('2026-09-28T21:18:45+08:00'));
});

test('simulate() exercises the wait-and-send path without a real limit', async () => {
  const env = setup();
  await settleBaseline(env);
  env.engine.simulate(20);
  await env.advance(15 * SEC);
  assert.deepEqual(env.world.sent, []);
  await env.advance(10 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
});

test('continue-after-reply: fires once a busy stretch ends and the panel stays idle', async () => {
  const env = setup({ config: { continueAfterTurn: true } });
  await settleBaseline(env);
  env.world.busy = true;
  await env.advance(10 * SEC);
  assert.deepEqual(env.world.sent, [], 'not while the agent is busy');
  env.world.busy = false;
  await env.advance(2 * SEC);
  assert.deepEqual(env.world.sent, [], 'needs the idle settle time');
  await env.advance(15 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
});

test('continue-after-reply: off by default and per-panel switchable', async () => {
  const env = setup();
  await settleBaseline(env);
  env.world.busy = true; await env.advance(10 * SEC); env.world.busy = false; await env.advance(30 * SEC);
  assert.deepEqual(env.world.sent, []);
  env.engine.setAfterTurn(true);
  env.world.busy = true; await env.advance(10 * SEC); env.world.busy = false; await env.advance(30 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
  assert.equal(env.engine.view().afterTurn, true);
});

test('continue-after-reply: switches itself off at the cap', async () => {
  const env = setup({ config: { continueAfterTurn: true, maxTurnContinues: 2 } });
  await settleBaseline(env);
  for (let i = 0; i < 4; i++) { env.world.busy = true; await env.advance(10 * SEC); env.world.busy = false; await env.advance(30 * SEC); }
  assert.deepEqual(env.world.sent, ['continue', 'continue']);
  assert.equal(env.engine.view().afterTurn, false);
});

test('continue-after-reply: a turn that ends in a limit notice is left to the limit flow', async () => {
  const env = setup({ config: { continueAfterTurn: true } });
  await settleBaseline(env);
  env.world.busy = true; await env.advance(10 * SEC);
  env.world.text += NOTICE; env.world.busy = false;
  await env.advance(60 * SEC);
  assert.deepEqual(env.world.sent, []);
  assert.equal(env.engine.view().kind, 'waiting');
});

test('continue-after-reply: waits while the input has a draft', async () => {
  const env = setup({ config: { continueAfterTurn: true } });
  await settleBaseline(env);
  env.world.busy = true; await env.advance(10 * SEC); env.world.busy = false;
  env.world.can = { ok: false, reason: 'draft' };
  await env.advance(30 * SEC);
  assert.deepEqual(env.world.sent, []);
  env.world.can = { ok: true };
  await env.advance(5 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
});

test('continue-after-reply: transcript growth alone counts as busy when there is no busy signal', async () => {
  const env = setup({ config: { continueAfterTurn: true }, adapterBase: Object.assign({}, claude, { isBusy: undefined }) });
  env.adapter.isBusy = () => null;
  await settleBaseline(env);
  for (let i = 0; i < 6; i++) { env.world.text += ' streamed token'; await env.advance(2 * SEC); }
  assert.deepEqual(env.world.sent, []);
  await env.advance(20 * SEC);
  assert.deepEqual(env.world.sent, ['continue']);
});

test('Codex: a quiet transcript and unknown controls cannot end a turn', async () => {
  const env = setup({ adapterBase: codex, config: { continueAfterTurn: true } });
  env.adapter.readTurn = () => ({ key: 'thread', busy: env.world.busy });
  await settleBaseline(env);
  env.world.text += 'I will check the project.';
  await env.advance(30 * SEC);
  assert.deepEqual(env.world.sent, [], 'transcript changes alone cannot start a turn');
  env.world.busy = true;
  await env.advance(10 * SEC);
  env.world.busy = null;
  await env.advance(120 * SEC);
  assert.deepEqual(env.world.sent, [], 'losing Stop is not proof of completion');
  env.world.busy = false;
  await env.advance(3 * SEC);
  env.world.busy = true;
  await env.advance(20 * SEC);
  assert.deepEqual(env.world.sent, [], 'a resumed turn cancels the idle timer');
  env.world.busy = false;
  env.world.text += 'Done.';
  await env.advance(5 * SEC);
  assert.deepEqual(env.world.sent, [], 'allow trailing output to settle');
  await env.advance(30 * SEC);
  assert.deepEqual(env.world.sent, ['continue'], 'own echo cannot restart the cycle');
});

test('Codex: an idle panel cannot inherit a continuation from another conversation', async () => {
  const env = setup({ adapterBase: codex, config: { continueAfterTurn: true } });
  let key = 'thread-a';
  env.adapter.readTurn = () => ({ key, busy: env.world.busy });
  await settleBaseline(env);
  env.world.busy = true;
  await env.advance(10 * SEC);
  env.world.busy = false;
  await env.advance(2 * SEC);
  key = 'thread-b';
  await env.advance(30 * SEC);
  assert.deepEqual(env.world.sent, []);
});
