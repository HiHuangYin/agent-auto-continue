'use strict';

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');

const { TARGETS } = require('./targets');
const installer = require('./installer');
const { buildBundle } = require('./bundle');

const FOCUS_THROTTLE_MS = 30000;
const PERIODIC_CHECK_MS = 6 * 3600 * 1000;
const WATCH_DEBOUNCE_MS = 3000;

let statusItem;
let extensionId = 'Johnnyease.agent-auto-continue';
let lastFocusCheck = 0;
let lastReport = [];
let notifiedSig = '';
let pendingReloadLabels = [];

const getConfig = () => vscode.workspace.getConfiguration('autoContinue');

/** Settings that are baked into the injected script (changing them needs a panel reload). */
function webviewConfig() {
  const c = getConfig();
  return {
    message: c.get('message', 'continue') || 'continue',
    defaultEnabled: c.get('defaultEnabled', true),
    resumeDelaySeconds: c.get('resumeDelaySeconds', 90),
    fallbackWaitMinutes: c.get('fallbackWaitMinutes', 30),
    maxAttemptsPerLimit: c.get('maxAttemptsPerLimit', 6),
    maxResumesPerDay: c.get('maxResumesPerDay', 20),
    continueAfterTurn: c.get('continueAfterTurn', false),
    maxTurnContinues: c.get('maxTurnContinues', 5),
    debug: c.get('debug', false),
    customNoticePatterns: c.get('customNoticePatterns', []),
  };
}

/** Bring every installed target in line with the settings: hook the enabled ones, unhook the rest. */
function sync(context) {
  const enabled = getConfig().get('enabledTargets', TARGETS.map((t) => t.id));
  const version = context.extension.packageJSON.version;
  const config = webviewConfig();
  const report = [];

  for (const target of TARGETS) {
    const wanted = enabled.includes(target.id);
    const installs = installer.resolveInstalls(target, vscode);
    const entry = { target, wanted, installs: [] };
    for (const install of installs) {
      let result;
      if (!wanted) {
        result = installer.remove(install, target);
      } else {
        // Built per install: some settings (e.g. Codex's message templates) come from that copy.
        let bundle = null;
        try {
          const extra = target.prepare ? target.prepare(install.dir) : {};
          bundle = buildBundle(context.extensionPath, target, Object.assign({ version }, config, extra));
        } catch (e) { result = { status: 'error', error: e.message }; }
        if (bundle) result = installer.apply(install, target, { version, bundle });
      }
      entry.installs.push(Object.assign({ name: install.name, version: install.version, active: Boolean(install.active) }, result));
    }
    report.push(entry);
  }
  const installedLabels = new Set(report.filter((r) => r.installs.length).map((r) => r.target.label));
  pendingReloadLabels = pendingReloadLabels.filter((l) => installedLabels.has(l));
  for (const label of activeChangedLabels(report)) {
    if (!pendingReloadLabels.includes(label)) pendingReloadLabels.push(label);
  }
  lastReport = report;
  refreshStatusBar();
  return report;
}

/** Read-only view of what is currently hooked (never writes to the other extensions). */
function snapshot() {
  const enabled = getConfig().get('enabledTargets', TARGETS.map((t) => t.id));
  lastReport = TARGETS.map((target) => ({
    target,
    wanted: enabled.includes(target.id),
    installs: installer.resolveInstalls(target, vscode).map((install) => {
      const s = installer.inspect(install, target);
      return { name: install.name, version: install.version, active: Boolean(install.active), status: s.error ? 'error' : s.injected ? 'current' : 'absent', error: s.error };
    }),
  }));
  refreshStatusBar();
  return lastReport;
}

function changedLabels(report) {
  return report
    .filter((r) => r.installs.some((i) => i.status === 'injected' || i.status === 'removed'))
    .map((r) => r.target.label);
}

function activeChangedLabels(report) {
  return report
    .filter((r) => r.installs.some((i) => i.active && (i.status === 'injected' || i.status === 'removed')))
    .map((r) => r.target.label);
}

function offerReload(report, opts) {
  const force = Boolean(opts && opts.force);
  const labels = activeChangedLabels(report);
  if (!labels.length) return;
  if (!force && !getConfig().get('promptReload', false)) return;
  const sig = labels.join(',') + '|' + report.map((r) => r.installs.filter((i) => i.active).map((i) => i.name).join(',')).join(';');
  if (!force && sig === notifiedSig) return;
  notifiedSig = sig;
  vscode.window
    .showInformationMessage(
      `Agent Auto Continue updated the hook for ${labels.join(' and ')}. Reload the window (or reopen the panel) to load it.`,
      'Reload Window')
    .then((choice) => { if (choice === 'Reload Window') vscode.commands.executeCommand('workbench.action.reloadWindow'); });
}

function describe(entry) {
  if (!entry.installs.length) return 'not installed';
  const hasActive = entry.installs.some((i) => i.active);
  return entry.installs.map((i) => {
    const v = (i.version ? 'v' + i.version : i.name) + (hasActive && !i.active ? ' (staged)' : '');
    if (i.status === 'error') return `${v}: error – ${i.error}`;
    return `${v}: ${i.status === 'current' || i.status === 'injected' ? 'hook active' : 'hook not installed'}`;
  }).join('; ');
}

function refreshStatusBar() {
  if (!statusItem) return;
  const found = lastReport.filter((r) => r.installs.length);
  const ready = found.filter((r) => r.wanted && r.installs.every((i) => i.status === 'current' || i.status === 'injected'));
  const failed = found.some((r) => r.installs.some((i) => i.status === 'error'));
  if (failed) statusItem.text = '$(warning) Auto-Continue';
  else if (pendingReloadLabels.length) statusItem.text = `$(sync) Auto-Continue ${ready.length}/${found.length}`;
  else statusItem.text = `$(debug-continue) Auto-Continue ${ready.length}/${found.length}`;
  const tooltipLines = ['**Agent Auto Continue**', ...lastReport.map((r) => `- ${r.target.label}: ${describe(r)}`)];
  if (pendingReloadLabels.length) {
    tooltipLines.push('', `Hook updated for ${pendingReloadLabels.join(' and ')} — reopen panel or reload window to apply.`);
  }
  tooltipLines.push('', 'Click for actions.');
  statusItem.tooltip = new vscode.MarkdownString(tooltipLines.join('\n'));
  statusItem.show();
}

async function showStatus() {
  const report = snapshot();
  const items = [
    ...report.map((r) => ({ label: `$(${r.installs.length ? 'check' : 'circle-slash'}) ${r.target.label}`, description: describe(r) })),
    { label: '', kind: vscode.QuickPickItemKind.Separator },
    ...(pendingReloadLabels.length
      ? [{ label: '$(refresh) Reload window to load updated hooks', description: pendingReloadLabels.join(', '), action: 'reload' }]
      : []),
    { label: '$(sync) Install / update hooks', action: 'install' },
    { label: '$(trash) Remove hooks', action: 'remove' },
    { label: '$(gear) Open settings', action: 'settings' },
  ];
  const pick = await vscode.window.showQuickPick(items, { title: 'Agent Auto Continue', placeHolder: 'Status of the Claude Code, Codex, and ACP Client hooks' });
  if (!pick || !pick.action) return;
  if (pick.action === 'reload') await vscode.commands.executeCommand('workbench.action.reloadWindow');
  else if (pick.action === 'install') await vscode.commands.executeCommand('autoContinue.install');
  else if (pick.action === 'remove') await vscode.commands.executeCommand('autoContinue.remove');
  else await vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${extensionId}`);
}

function removeAll() {
  const report = TARGETS.map((target) => ({
    target, wanted: false,
    installs: installer.resolveInstalls(target, vscode, undefined, { includeObsolete: true }).map((install) =>
      Object.assign({ name: install.name, version: install.version, active: Boolean(install.active) }, installer.remove(install, target))),
  }));
  pendingReloadLabels = [];
  lastReport = report;
  refreshStatusBar();
  return report;
}

function watchExtensions(context, onRelevantChange) {
  const bases = new Set(installer.extensionBases());
  for (const target of TARGETS) {
    const ext = vscode.extensions && vscode.extensions.getExtension(target.extensionId);
    if (ext && ext.extensionPath) bases.add(path.dirname(ext.extensionPath));
  }
  const watchers = [];
  let debounce = null;
  const trigger = () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      onRelevantChange();
    }, WATCH_DEBOUNCE_MS);
    if (debounce.unref) debounce.unref();
  };
  for (const base of bases) {
    try {
      if (!fs.existsSync(base)) continue;
      const w = fs.watch(base, (_event, filename) => {
        if (!filename || filename === '.obsolete' || TARGETS.some((t) => String(filename).startsWith(t.dirPrefix))) {
          trigger();
        }
      });
      if (w.unref) w.unref();
      watchers.push(w);
    } catch (e) { /* watch unsupported or permission error */ }
  }
  context.subscriptions.push({
    dispose: () => {
      if (debounce) clearTimeout(debounce);
      for (const w of watchers) { try { w.close(); } catch (e) { /* ignore */ } }
    },
  });
}

function activate(context) {
  extensionId = (context.extension && context.extension.id) || extensionId;
  pendingReloadLabels = [];
  notifiedSig = '';
  lastFocusCheck = 0;
  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
  statusItem.command = 'autoContinue.status';
  context.subscriptions.push(statusItem);

  const autoSync = () => {
    if (!getConfig().get('autoInstall', true)) { snapshot(); return; }
    offerReload(sync(context));
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('autoContinue.install', () => {
      const report = sync(context);
      const activeLabels = activeChangedLabels(report);
      const allLabels = changedLabels(report);
      if (activeLabels.length) offerReload(report, { force: true });
      else if (allLabels.length) vscode.window.showInformationMessage(`Agent Auto Continue: pre-hooked staged update for ${allLabels.join(' and ')}. Active hooks are already up to date.`);
      else vscode.window.showInformationMessage('Agent Auto Continue: hooks are already up to date. ' + report.map((r) => `${r.target.label}: ${describe(r)}`).join(' | '));
    }),
    vscode.commands.registerCommand('autoContinue.remove', () => {
      const report = removeAll();
      const n = report.reduce((a, r) => a + r.installs.filter((i) => i.status === 'removed').length, 0);
      vscode.window.showInformationMessage(`Agent Auto Continue: removed ${n} hook(s). Reload the window to unload them.`);
    }),
    vscode.commands.registerCommand('autoContinue.status', () => showStatus()),
    vscode.window.onDidChangeWindowState((s) => {
      if (!s.focused || Date.now() - lastFocusCheck < FOCUS_THROTTLE_MS) return;
      lastFocusCheck = Date.now();
      autoSync();
    }),
    vscode.extensions.onDidChange(() => autoSync()),
    vscode.workspace.onDidChangeConfiguration((e) => { if (e.affectsConfiguration('autoContinue')) autoSync(); }),
  );

  const timer = setInterval(autoSync, PERIODIC_CHECK_MS);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });

  // Reading the host app's bundles takes a moment; keep it off the activation path.
  snapshot();
  watchExtensions(context, autoSync);
  const first = setTimeout(autoSync, 1500);
  context.subscriptions.push({ dispose: () => clearTimeout(first) });
}

function deactivate() {}

module.exports = { activate, deactivate };
