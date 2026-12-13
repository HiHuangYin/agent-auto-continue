'use strict';

/**
 * The agent panels we can hook into. `kind` decides how the script reaches the webview:
 *  - js:   append a marker-wrapped block to an existing bundle (Claude Code's webview/index.js)
 *  - html: drop a script file next to the webview assets and reference it from index.html
 *          (Codex builds its page from index.html and its CSP only allows scripts from the
 *          extension's own webview folder, so no inline script is possible).
 */
const TARGETS = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    extensionId: 'anthropic.claude-code',
    dirPrefix: 'anthropic.claude-code-',
    entry: 'webview/index.js',
    kind: 'js',
  },
  {
    id: 'codex',
    label: 'Codex',
    extensionId: 'openai.chatgpt',
    dirPrefix: 'openai.chatgpt-',
    entry: 'webview/index.html',
    kind: 'html',
    assetDir: 'webview/assets',
    // Settings derived from the installed copy (Codex renders its own, localised limit messages).
    prepare: (installDir) => {
      const strings = require('./codex-strings');
      return { noticeTemplates: strings.extractUsageLimitTemplates(installDir), stopLabels: strings.extractStopLabels(installDir) };
    },
  },
  {
    id: 'acp-client',
    label: 'ACP Client',
    extensionId: 'formulahendry.acp-client',
    dirPrefix: 'formulahendry.acp-client-',
    entry: 'dist/extension.js',
    kind: 'template',
    anchor: '<\\/script>\\n</body>\\n</html>',
  },
];

const ASSET_PREFIX = 'agent-auto-continue.';
const BACKUP_SUFFIX = '.agent-auto-continue-backup';

function byId(id) { return TARGETS.find((t) => t.id === id) || null; }

module.exports = { TARGETS, ASSET_PREFIX, BACKUP_SUFFIX, byId };
