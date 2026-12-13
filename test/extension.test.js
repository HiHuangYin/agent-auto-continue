'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..');
process.env.AAC_TEST_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'aac-home-'));
const settings = {};
const messages = [];
const commands = new Map();
const dirs = {};
const statusBar = { text: '', tooltip: null, show() {}, dispose() {} };
let onConfigChange = null;

function fakeExtension(id, dir, version) {
  return { id, extensionPath: dir, packageJSON: { version } };
}

const fakeVscode = {
  workspace: {
    getConfiguration: () => ({ get: (k, d) => (k in settings ? settings[k] : d) }),
    onDidChangeConfiguration: (fn) => { onConfigChange = fn; return { dispose() {} }; },
  },
  window: {
    createStatusBarItem: () => statusBar,
    onDidChangeWindowState: () => ({ dispose() {} }),
    showInformationMessage: (m) => { messages.push(m); return Promise.resolve(undefined); },
    showQuickPick: () => Promise.resolve(undefined),
  },
  commands: {
    registerCommand: (name, fn) => { commands.set(name, fn); return { dispose() {} }; },
    executeCommand: () => Promise.resolve(),
  },
  extensions: {
    getExtension: (id) => (dirs[id] ? fakeExtension(id, dirs[id].dir, dirs[id].version) : undefined),
    onDidChange: () => ({ dispose() {} }),
  },
  StatusBarAlignment: { Right: 2 },
  QuickPickItemKind: { Separator: -1 },
  MarkdownString: class { constructor(v) { this.value = v; } },
};

const origLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === 'vscode' ? fakeVscode : origLoad.call(this, request, ...rest);
};
test.after(() => { Module._load = origLoad; });

function makeDirs() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aac-ext-'));
  const claude = path.join(base, 'anthropic.claude-code-2.1.288-linux-x64');
  const codex = path.join(base, 'openai.chatgpt-26.930.31730-linux-x64');
  fs.mkdirSync(path.join(claude, 'webview'), { recursive: true });
  fs.mkdirSync(path.join(codex, 'webview', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(claude, 'webview', 'index.js'), 'console.log(1);\n');
  fs.writeFileSync(path.join(codex, 'webview', 'assets', 'zh-CN-3ed9eb1db28a.js'), 'x{"localConversation.usageLimit.retry.noReset":`你已达到使用上限。请稍后再试。`}');
  fs.writeFileSync(path.join(codex, 'webview', 'index.html'), '<html><head></head><body></body></html>\n');
  dirs['anthropic.claude-code'] = { dir: claude, version: '2.1.288' };
  dirs['openai.chatgpt'] = { dir: codex, version: '26.930.31730' };
  return { claude, codex };
}

test('activation hooks both agents quietly by default, the settings decide which, and remove undoes it', async () => {
  const { claude, codex } = makeDirs();
  const ext = require('../src/extension');
  const context = { subscriptions: [], extensionPath: ROOT, extension: { packageJSON: { version: '0.3.1' } } };
  const hooked = (f) => fs.readFileSync(f, 'utf8').includes('Agent Auto Continue (injected)');
  const claudeFile = path.join(claude, 'webview', 'index.js');
  const codexFile = path.join(codex, 'webview', 'index.html');

  try {
    ext.activate(context);
    await new Promise((r) => setTimeout(r, 1800)); // the first sync runs shortly after activation
    assert.equal(hooked(claudeFile), true);
    assert.equal(hooked(codexFile), true);
    assert.equal(statusBar.text, '$(sync) Auto-Continue 2/2');
    assert.equal(messages.length, 0);

    const assetDir = path.join(codex, 'webview', 'assets');
    const script = fs.readFileSync(path.join(assetDir, fs.readdirSync(assetDir)[0]), 'utf8');
    assert.ok(script.includes('noticeTemplates'), 'Codex script carries its message templates');
    assert.ok(script.includes('请稍后再试'), 'templates read from the installed Codex bundle are embedded');

    // Only Codex wanted: manual install updates active Claude Code hook removal and prompts reload.
    settings.enabledTargets = ['codex'];
    commands.get('autoContinue.install')();
    assert.equal(hooked(claudeFile), false);
    assert.equal(hooked(codexFile), true);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /Claude Code/);

    // autoInstall off: the read-only status command must not write anything.
    settings.enabledTargets = ['claude-code', 'codex'];
    settings.autoInstall = false;
    await commands.get('autoContinue.status')();
    assert.equal(hooked(claudeFile), false);

    commands.get('autoContinue.remove')();
    assert.equal(hooked(codexFile), false);
    assert.deepEqual(fs.readdirSync(path.join(codex, 'webview', 'assets')).filter((f) => f.startsWith('agent-auto-continue.')), []);
  } finally {
    context.subscriptions.forEach((d) => d.dispose && d.dispose());
  }
});

test('staged updates are pre-hooked without prompting reload, .obsolete is skipped, and promptReload=true notifies on active changes', async () => {
  Object.keys(settings).forEach((k) => delete settings[k]);
  messages.length = 0;
  const { claude } = makeDirs();
  const base = path.dirname(claude);
  const ext = require('../src/extension');
  const context = { subscriptions: [], extensionPath: ROOT, extension: { packageJSON: { version: '0.3.1' } } };
  const hooked = (f) => fs.readFileSync(f, 'utf8').includes('Agent Auto Continue (injected)');

  try {
    ext.activate(context);
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(messages.length, 0);

    settings.promptReload = true;
    const staged = path.join(base, 'anthropic.claude-code-2.1.333-linux-x64');
    const obsolete = path.join(base, 'anthropic.claude-code-2.1.200-linux-x64');
    fs.mkdirSync(path.join(staged, 'webview'), { recursive: true });
    fs.mkdirSync(path.join(obsolete, 'webview'), { recursive: true });
    const stagedFile = path.join(staged, 'webview', 'index.js');
    const obsoleteFile = path.join(obsolete, 'webview', 'index.js');
    fs.writeFileSync(stagedFile, 'console.log("staged");\n');
    fs.writeFileSync(obsoleteFile, 'console.log("obsolete");\n');
    fs.writeFileSync(path.join(base, '.obsolete'), JSON.stringify({ 'anthropic.claude-code-2.1.200-linux-x64': true }));

    onConfigChange({ affectsConfiguration: (section) => section === 'autoContinue' });
    assert.equal(hooked(stagedFile), true);
    assert.equal(hooked(obsoleteFile), false);
    assert.equal(messages.length, 0);

    settings.message = 'go on';
    onConfigChange({ affectsConfiguration: (section) => section === 'autoContinue' });
    assert.equal(messages.length, 1);
    assert.match(messages[0], /Reload the window/);
  } finally {
    context.subscriptions.forEach((d) => d.dispose && d.dispose());
  }
});
