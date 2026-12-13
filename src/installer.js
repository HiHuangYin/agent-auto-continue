'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const blocks = require('./blocks');
const { writeVerified } = require('./fsutil');
const { ASSET_PREFIX, BACKUP_SUFFIX } = require('./targets');

const ASSET_RE = new RegExp('^' + ASSET_PREFIX.replace(/\./g, '\\.') + '[0-9a-f]{8}\\.js$');

function extensionBases(home) {
  const h = home || process.env.AAC_TEST_HOME || os.homedir();
  return ['.vscode', '.vscode-server', '.vscode-insiders', '.vscode-server-insiders', '.cursor', '.cursor-server']
    .map((d) => path.join(h, d, 'extensions'));
}

function versionFromDir(name, prefix) {
  const m = name.slice(prefix.length).match(/^(\d+\.\d+\.\d+)/);
  return m ? m[1] : null;
}

function readObsolete(base) {
  try {
    const raw = fs.readFileSync(path.join(base, '.obsolete'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e) {
    return {};
  }
}

function scanBase(base, target, opts) {
  let entries;
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch (e) { return []; }
  const includeObsolete = Boolean(opts && opts.includeObsolete);
  const obsolete = includeObsolete ? {} : readObsolete(base);
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory() || !e.name.startsWith(target.dirPrefix)) continue;
    if (!includeObsolete && obsolete[e.name]) continue;
    const dir = path.join(base, e.name);
    if (!fs.existsSync(path.join(dir, target.entry))) continue;
    out.push({ dir, name: e.name, version: versionFromDir(e.name, target.dirPrefix), active: false });
  }
  return out;
}

function scanInstalls(target, home, opts) {
  return extensionBases(home).flatMap((base) => scanBase(base, target, opts));
}

/** The copy VS Code actually runs plus any non-obsolete staged updates waiting on disk. */
function resolveInstalls(target, vscodeApi, home, opts) {
  const ext = vscodeApi && vscodeApi.extensions && vscodeApi.extensions.getExtension(target.extensionId);
  if (ext && ext.extensionPath && fs.existsSync(path.join(ext.extensionPath, target.entry))) {
    const activeName = path.basename(ext.extensionPath);
    const activeItem = {
      dir: ext.extensionPath,
      name: activeName,
      version: (ext.packageJSON && ext.packageJSON.version) || versionFromDir(activeName, target.dirPrefix),
      active: true,
    };
    const base = path.dirname(ext.extensionPath);
    const resolvedActive = path.resolve(ext.extensionPath);
    const siblings = scanBase(base, target, opts).filter(
      (item) => item.name !== activeName && path.resolve(item.dir) !== resolvedActive,
    );
    return [activeItem, ...siblings];
  }
  return scanInstalls(target, home, opts);
}

function assetNameFor(bundle) {
  return ASSET_PREFIX + crypto.createHash('sha256').update(bundle).digest('hex').slice(0, 8) + '.js';
}

function escapeForTemplate(code) {
  return code
    .replace(/<\/script/gi, '<\\/script')
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${');
}

function listAssets(install, target) {
  if (!target.assetDir) return [];
  try { return fs.readdirSync(path.join(install.dir, target.assetDir)).filter((f) => ASSET_RE.test(f)); } catch (e) { return []; }
}

function ensureBackup(file) {
  const bp = file + BACKUP_SUFFIX;
  if (!fs.existsSync(bp)) { try { fs.copyFileSync(file, bp); } catch (e) { /* best effort */ } }
}

function readEntry(install, target) {
  return fs.readFileSync(path.join(install.dir, target.entry), 'utf8');
}

function inspect(install, target) {
  try {
    const found = blocks.findBlocks(readEntry(install, target), target.kind);
    const ok = found.length === 1 && !found[0].malformed;
    return { injected: ok, version: ok ? found[0].version : null };
  } catch (e) {
    return { injected: false, version: null, error: e.message };
  }
}

/** Install or refresh the hook. status: 'injected' (changed on disk) | 'current' | 'error'. */
function apply(install, target, input) {
  try {
    const file = path.join(install.dir, target.entry);
    const content = fs.readFileSync(file, 'utf8');
    let changed = false;

    if (target.kind === 'js') {
      const next = blocks.upsert(content, 'js', input.version, input.bundle);
      if (next !== content) {
        ensureBackup(file);
        if (!writeVerified(file, next)) return { status: 'error', error: 'could not write ' + file };
        changed = true;
      }
      return { status: changed ? 'injected' : 'current' };
    }

    if (target.kind === 'template') {
      const body = escapeForTemplate(input.bundle);
      const next = blocks.upsert(content, 'template', input.version, body, target.anchor);
      if (next !== content) {
        ensureBackup(file);
        if (!writeVerified(file, next)) return { status: 'error', error: 'could not write ' + file };
        changed = true;
      }
      return { status: changed ? 'injected' : 'current' };
    }

    const name = assetNameFor(input.bundle);
    const assetFile = path.join(install.dir, target.assetDir, name);
    let have = null;
    try { have = fs.readFileSync(assetFile, 'utf8'); } catch (e) { have = null; }
    if (have !== input.bundle) {
      if (!writeVerified(assetFile, input.bundle)) return { status: 'error', error: 'could not write ' + assetFile };
      changed = true;
    }
    const tag = `<script defer src="./assets/${name}"></script>`;
    const next = blocks.upsert(content, 'html', input.version, tag);
    if (next !== content) {
      ensureBackup(file);
      if (!writeVerified(file, next)) return { status: 'error', error: 'could not write ' + file };
      changed = true;
    }
    listAssets(install, target).filter((f) => f !== name).forEach((f) => {
      try { fs.unlinkSync(path.join(install.dir, target.assetDir, f)); changed = true; } catch (e) { /* in use */ }
    });
    return { status: changed ? 'injected' : 'current' };
  } catch (e) {
    return { status: 'error', error: e.message };
  }
}

/** Remove only our own block / asset files. status: 'removed' | 'absent' | 'error'. */
function remove(install, target) {
  try {
    const file = path.join(install.dir, target.entry);
    const content = fs.readFileSync(file, 'utf8');
    let changed = false;
    if (blocks.findBlocks(content, target.kind).length > 0) {
      if (!writeVerified(file, blocks.stripAll(content, target.kind))) return { status: 'error', error: 'could not write ' + file };
      changed = true;
    }
    listAssets(install, target).forEach((f) => {
      try { fs.unlinkSync(path.join(install.dir, target.assetDir, f)); changed = true; } catch (e) { /* in use */ }
    });
    if (changed) { try { fs.unlinkSync(file + BACKUP_SUFFIX); } catch (e) { /* none */ } }
    return { status: changed ? 'removed' : 'absent' };
  } catch (e) {
    return { status: 'error', error: e.message };
  }
}

module.exports = { extensionBases, readObsolete, scanBase, scanInstalls, resolveInstalls, inspect, apply, remove, assetNameFor, listAssets, escapeForTemplate };
