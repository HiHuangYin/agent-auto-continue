'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const installer = require('../src/installer');
const { buildBundle } = require('../src/bundle');
const { TARGETS, BACKUP_SUFFIX } = require('../src/targets');

const ROOT = path.join(__dirname, '..');
const claude = TARGETS.find((t) => t.id === 'claude-code');
const codex = TARGETS.find((t) => t.id === 'codex');
const acp = TARGETS.find((t) => t.id === 'acp-client');
const CONFIG = { message: 'continue', defaultEnabled: true, resumeDelaySeconds: 45, fallbackWaitMinutes: 30, maxAttemptsPerLimit: 6, maxResumesPerDay: 20, debug: false };

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'aac-')); }

function fakeClaude(home) {
  const dir = path.join(home, '.vscode-server', 'extensions', 'anthropic.claude-code-2.1.288-linux-x64');
  fs.mkdirSync(path.join(dir, 'webview'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'webview', 'index.js'), 'console.log("claude");\n');
  return dir;
}

function fakeCodex(home) {
  const dir = path.join(home, '.vscode-server', 'extensions', 'openai.chatgpt-26.930.31730-linux-x64');
  fs.mkdirSync(path.join(dir, 'webview', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'webview', 'index.html'), '<html>\n  <head>\n    <!-- PROD_CSP_TAG_HERE -->\n  </head>\n  <body></body>\n</html>\n');
  return dir;
}

function fakeAcp(home) {
  const dir = path.join(home, '.vscode-server', 'extensions', 'formulahendry.acp-client-0.2.0');
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'dist', 'extension.js'), 'function getHtml(){return `<html><body><script nonce="${n}">console.log("acp");<\\/script>\\n</body>\\n</html>`;}\n');
  return dir;
}

test('scan finds installs by directory prefix and parses the version', () => {
  const home = tmp();
  fakeClaude(home); fakeCodex(home);
  const c = installer.scanInstalls(claude, home);
  const x = installer.scanInstalls(codex, home);
  assert.equal(c.length, 1); assert.equal(c[0].version, '2.1.288');
  assert.equal(x.length, 1); assert.equal(x[0].version, '26.930.31730');
});

test('Claude Code: inject, refresh on config change, remove', () => {
  const home = tmp();
  const dir = fakeClaude(home);
  const [install] = installer.scanInstalls(claude, home);
  const file = path.join(dir, 'webview', 'index.js');
  const original = fs.readFileSync(file, 'utf8');

  const b1 = buildBundle(ROOT, claude, CONFIG);
  assert.equal(installer.apply(install, claude, { version: '0.1.0', bundle: b1 }).status, 'injected');
  assert.equal(installer.inspect(install, claude).injected, true);
  assert.ok(fs.existsSync(file + BACKUP_SUFFIX));
  assert.equal(installer.apply(install, claude, { version: '0.1.0', bundle: b1 }).status, 'current');

  const b2 = buildBundle(ROOT, claude, Object.assign({}, CONFIG, { message: 'go on' }));
  assert.equal(installer.apply(install, claude, { version: '0.1.0', bundle: b2 }).status, 'injected');
  assert.ok(fs.readFileSync(file, 'utf8').includes('go on'));

  assert.equal(installer.remove(install, claude).status, 'removed');
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.equal(installer.remove(install, claude).status, 'absent');
  assert.equal(fs.existsSync(file + BACKUP_SUFFIX), false);
});

test('Codex: asset file + script tag, stale assets pruned, remove restores index.html', () => {
  const home = tmp();
  const dir = fakeCodex(home);
  const [install] = installer.scanInstalls(codex, home);
  const html = path.join(dir, 'webview', 'index.html');
  const original = fs.readFileSync(html, 'utf8');

  const b1 = buildBundle(ROOT, codex, CONFIG);
  assert.equal(installer.apply(install, codex, { version: '0.1.0', bundle: b1 }).status, 'injected');
  const name1 = installer.assetNameFor(b1);
  assert.ok(fs.existsSync(path.join(dir, 'webview', 'assets', name1)));
  const content = fs.readFileSync(html, 'utf8');
  assert.ok(content.includes(`<script defer src="./assets/${name1}"></script>`));
  assert.ok(content.indexOf('Agent Auto Continue') < content.indexOf('</head>'));
  assert.equal(installer.apply(install, codex, { version: '0.1.0', bundle: b1 }).status, 'current');

  const b2 = buildBundle(ROOT, codex, Object.assign({}, CONFIG, { message: 'keep going' }));
  assert.equal(installer.apply(install, codex, { version: '0.1.0', bundle: b2 }).status, 'injected');
  assert.deepEqual(installer.listAssets(install, codex), [installer.assetNameFor(b2)]);

  assert.equal(installer.remove(install, codex).status, 'removed');
  assert.equal(fs.readFileSync(html, 'utf8'), original);
  assert.deepEqual(installer.listAssets(install, codex), []);
});

test('ACP Client: template literal inject, refresh on config change, remove restores extension.js', () => {
  const home = tmp();
  const dir = fakeAcp(home);
  const [install] = installer.scanInstalls(acp, home);
  assert.equal(install.version, '0.2.0');
  const file = path.join(dir, 'dist', 'extension.js');
  const original = fs.readFileSync(file, 'utf8');

  const b1 = buildBundle(ROOT, acp, CONFIG);
  assert.equal(installer.apply(install, acp, { version: '0.2.0', bundle: b1 }).status, 'injected');
  const injectedCode = fs.readFileSync(file, 'utf8');
  assert.ok(injectedCode.includes('Agent Auto Continue (injected)'));
  assert.doesNotThrow(() => new Function(injectedCode), 'extension.js is valid syntax after injection');

  // Check that when the template is evaluated, the bundle executes or is intact
  const fn = new Function('const n = "test-nonce";\n' + injectedCode + '\nreturn getHtml();');
  const htmlOutput = fn();
  assert.ok(htmlOutput.includes('acp-client'));
  assert.ok(htmlOutput.includes('__agentAutoContinue'));

  // Second apply is current
  assert.equal(installer.apply(install, acp, { version: '0.2.0', bundle: b1 }).status, 'current');

  // Remove restores original
  assert.equal(installer.remove(install, acp).status, 'removed');
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  assert.equal(fs.existsSync(file + BACKUP_SUFFIX), false);
});

test('resolveInstalls includes non-obsolete staged siblings and skips .obsolete entries', () => {
  const home = tmp();
  const extBase = path.join(home, '.vscode-server', 'extensions');
  const activeDir = fakeClaude(home);
  const stagedDir = path.join(extBase, 'anthropic.claude-code-2.1.333-linux-x64');
  const obsoleteDir = path.join(extBase, 'anthropic.claude-code-2.1.200-linux-x64');
  fs.mkdirSync(path.join(stagedDir, 'webview'), { recursive: true });
  fs.mkdirSync(path.join(obsoleteDir, 'webview'), { recursive: true });
  fs.writeFileSync(path.join(stagedDir, 'webview', 'index.js'), 'console.log("staged");\n');
  fs.writeFileSync(path.join(obsoleteDir, 'webview', 'index.js'), 'console.log("obsolete");\n');
  fs.writeFileSync(path.join(extBase, '.obsolete'), JSON.stringify({ 'anthropic.claude-code-2.1.200-linux-x64': true }));

  const scanned = installer.scanInstalls(claude, home);
  assert.deepEqual(scanned.map((i) => i.name).sort(), [
    'anthropic.claude-code-2.1.288-linux-x64',
    'anthropic.claude-code-2.1.333-linux-x64',
  ]);

  const fakeVs = {
    extensions: {
      getExtension: (id) => (id === claude.extensionId ? { extensionPath: activeDir, packageJSON: { version: '2.1.288' } } : undefined),
    },
  };
  const resolved = installer.resolveInstalls(claude, fakeVs, home);
  assert.equal(resolved.length, 2);
  assert.equal(resolved[0].name, 'anthropic.claude-code-2.1.288-linux-x64');
  assert.equal(resolved[0].active, true);
  assert.equal(resolved[1].name, 'anthropic.claude-code-2.1.333-linux-x64');
  assert.equal(resolved[1].active, false);
});

test('the bundle is syntactically valid for every target and embeds its config', () => {
  for (const t of TARGETS) {
    const b = buildBundle(ROOT, t, CONFIG);
    assert.doesNotThrow(() => new Function(b));
    assert.ok(b.includes('"message":"continue"'));
  }
});
