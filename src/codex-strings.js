'use strict';

const fs = require('fs');
const path = require('path');

const LOCALE_FILE = /^([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)?)-[0-9a-f]{12}\.js$/;
const KEY = /"localConversation\.usageLimit\.([A-Za-z.]+)":`((?:[^`\\]|\\.)*)`/g;
const DEFAULT_MESSAGE = /id:`localConversation\.usageLimit\.([A-Za-z.]+)`,defaultMessage:`((?:[^`\\]|\\.)*)`/g;

const cache = new Map();

function collect(re, source, into) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(source)) !== null) into[m[1]] = m[2];
}

/**
 * Codex renders usage-limit errors from its own translated templates. Read them out of the installed
 * webview bundle (all shipped locales + the English defaults) so detection follows the user's UI
 * language and keeps working when Codex rewords a message. Returns { locale: { key: template } };
 * empty when nothing is found (the built-in en/zh-CN templates still apply).
 */
function extractUsageLimitTemplates(installDir) {
  if (cache.has(installDir)) return cache.get(installDir);
  const out = {};
  const assets = path.join(installDir, 'webview', 'assets');
  let names = [];
  try { names = fs.readdirSync(assets); } catch (e) { names = []; }

  for (const name of names) {
    const m = LOCALE_FILE.exec(name);
    if (!m) continue;
    let src;
    try { src = fs.readFileSync(path.join(assets, name), 'utf8'); } catch (e) { continue; }
    if (src.indexOf('localConversation.usageLimit.') < 0) continue;
    const found = {};
    collect(KEY, src, found);
    if (Object.keys(found).length) out[m[1]] = found;
  }

  // English lives in the main bundle as defaultMessage rather than in a locale file.
  const en = {};
  for (const name of names) {
    if (!/^app-initial-[0-9a-f]+\.js$/.test(name)) continue;
    let src;
    try { src = fs.readFileSync(path.join(assets, name), 'utf8'); } catch (e) { continue; }
    if (src.indexOf('localConversation.usageLimit.') < 0) continue;
    collect(DEFAULT_MESSAGE, src, en);
    if (Object.keys(en).length) break;
  }
  if (Object.keys(en).length) out['en-US'] = en;

  if (Object.keys(out).length) cache.set(installDir, out);
  return out;
}

const BUTTON_KEY = /"composer\.submitButtonTooltip\.(stop|send|queue|steer)":([`"])(.{1,80}?)\2/g;

/** Older builds ship named locale files. The webview also has defaults for missing bundles. */
function extractComposerLabels(installDir) {
  const key = installDir + '#composer';
  if (cache.has(key)) return cache.get(key);
  const stop = new Set(['Stop']);
  const send = new Set(['Send']);
  const followUp = new Set(['Queue', 'Steer']);
  const buttons = { stop, send, queue: followUp, steer: followUp };
  const assets = path.join(installDir, 'webview', 'assets');
  let names = [];
  try { names = fs.readdirSync(assets); } catch (e) { names = []; }
  for (const name of names) {
    if (!LOCALE_FILE.test(name)) continue;
    let src;
    try { src = fs.readFileSync(path.join(assets, name), 'utf8'); } catch (e) { continue; }
    for (const m of src.matchAll(BUTTON_KEY)) buttons[m[1]].add(m[3]);
  }
  const out = { stopLabels: [...stop], sendLabels: [...send], followUpLabels: [...followUp] };
  if (stop.size > 1 || send.size > 1) cache.set(key, out);
  return out;
}

function extractStopLabels(installDir) { return extractComposerLabels(installDir).stopLabels; }

module.exports = { extractUsageLimitTemplates, extractComposerLabels, extractStopLabels };
