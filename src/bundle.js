'use strict';

const fs = require('fs');
const path = require('path');

const WEBVIEW_FILES = ['parser.js', 'templates.js', 'engine.js', 'ui.js', 'domutil.js', 'boot.js'];

/**
 * Assemble the single script that runs inside the agent panel: the shared webview modules plus the
 * adapter for one target, wrapped in a tiny CommonJS shim and a try/catch so a bug in our code can
 * never take the host bundle down with it.
 */
function buildBundle(extensionRoot, target, config) {
  const read = (rel) => fs.readFileSync(path.join(extensionRoot, 'webview', rel), 'utf8');
  const modules = WEBVIEW_FILES.map((f) => [f.replace(/\.js$/, ''), read(f)]);
  modules.push([target.id, read(path.join('adapters', target.id + '.js'))]);

  const defs = modules
    .map(([name, src]) => `__def(${JSON.stringify(name)}, function (module, exports, require) {\n${src}\n});`)
    .join('\n');

  const bundle = [
    '(function () {',
    "  'use strict';",
    '  try {',
    '    var __mods = {};',
    '    function __req(n) { var k = String(n).replace(/^.*\\//, "").replace(/\\.js$/, ""); if (!(k in __mods)) throw new Error("missing module " + k); return __mods[k]; }',
    '    function __def(name, factory) { var m = { exports: {} }; factory(m, m.exports, __req); __mods[name] = m.exports; }',
    defs,
    `    var __config = ${JSON.stringify(config)};`,
    `    __req("boot").start(__config, __req(${JSON.stringify(target.id)}));`,
    '  } catch (e) { console.error("[AgentAutoContinue] failed to start", e); }',
    '})();',
  ].join('\n');

  new Function(bundle); // throws on a syntax error, so a broken bundle is never written to disk
  return bundle;
}

module.exports = { buildBundle, WEBVIEW_FILES };
