'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const blocks = require('../src/blocks');

const JS = 'var a = 1;\nconsole.log(a);\n';
const HTML = '<!doctype html>\n<html>\n  <head>\n    <title>x</title>\n  </head>\n  <body></body>\n</html>\n';

test('js: append, idempotent, replace in place, strip back to the original', () => {
  const once = blocks.upsert(JS, 'js', '1.0.0', 'BODY1');
  assert.ok(once.startsWith(JS.trimEnd()));
  assert.equal(blocks.findBlocks(once, 'js').length, 1);
  assert.equal(blocks.upsert(once, 'js', '1.0.0', 'BODY1'), once, 'no-op when current');

  const updated = blocks.upsert(once, 'js', '1.1.0', 'BODY2');
  assert.equal(blocks.findBlocks(updated, 'js').length, 1);
  assert.equal(blocks.findBlocks(updated, 'js')[0].version, '1.1.0');
  assert.ok(updated.includes('BODY2') && !updated.includes('BODY1'));

  assert.equal(blocks.stripAll(updated, 'js'), JS);
});

test('js: duplicate blocks collapse into one and foreign content is preserved', () => {
  const foreign = '// >>> Someone Else (injected) v1 >>>\nOTHER\n// <<< Someone Else (injected) <<<';
  let c = JS + '\n' + foreign + '\n';
  c = blocks.upsert(c, 'js', '1.0.0', 'A');
  const dup = c + '\n' + blocks.buildBlock('js', '0.9.0', 'OLD') + '\n';
  assert.equal(blocks.findBlocks(dup, 'js').length, 2);
  const fixed = blocks.upsert(dup, 'js', '1.0.0', 'A');
  assert.equal(blocks.findBlocks(fixed, 'js').length, 1);
  assert.ok(fixed.includes('OTHER'));
  assert.ok(!blocks.stripAll(fixed, 'js').includes('Agent Auto Continue'));
  assert.ok(blocks.stripAll(fixed, 'js').includes('OTHER'));
});

test('js: an unterminated block is treated as malformed and stripped', () => {
  const broken = JS + '\n// >>> Agent Auto Continue (injected) v1 >>>\nhalf';
  const [b] = blocks.findBlocks(broken, 'js');
  assert.equal(b.malformed, true);
  assert.equal(blocks.stripAll(broken, 'js').includes('half'), false);
});

test('html: inserted before </head>, idempotent, restored exactly by strip', () => {
  const tag = '<script defer src="./assets/x.js"></script>';
  const once = blocks.upsert(HTML, 'html', '1.0.0', tag);
  assert.ok(once.indexOf(tag) < once.indexOf('</head>'));
  assert.equal(blocks.upsert(once, 'html', '1.0.0', tag), once);
  assert.equal(blocks.stripAll(once, 'html'), HTML);
});

test('html: refuses a document without </head>', () => {
  assert.throws(() => blocks.upsert('<html></html>', 'html', '1', 'x'), /no <\/head>/);
});
