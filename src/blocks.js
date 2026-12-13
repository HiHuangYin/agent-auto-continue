'use strict';

/**
 * Two-sided marker blocks. We only ever touch the text between (and including) our own open and
 * close markers, so other injectors (e.g. the Nonstop extension) can share the same file.
 */

const NAME = 'Agent Auto Continue';

function markers(kind) {
  if (kind === 'html') {
    return { openPrefix: `<!-- >>> ${NAME} (injected) v`, openSuffix: ' >>> -->', close: `<!-- <<< ${NAME} (injected) <<< -->` };
  }
  if (kind === 'template') {
    return { openPrefix: `/* >>> ${NAME} (injected) v`, openSuffix: ' >>> */', close: `/* <<< ${NAME} (injected) <<< */` };
  }
  return { openPrefix: `// >>> ${NAME} (injected) v`, openSuffix: ' >>>', close: `// <<< ${NAME} (injected) <<<` };
}

/** All blocks in `content` as { start, end, version, malformed } (end is exclusive). */
function findBlocks(content, kind) {
  const m = markers(kind);
  const blocks = [];
  let from = 0;
  for (;;) {
    const open = content.indexOf(m.openPrefix, from);
    if (open < 0) break;
    const lineEnd = content.indexOf('\n', open);
    const line = content.slice(open, lineEnd < 0 ? content.length : lineEnd);
    const version = line.endsWith(m.openSuffix) ? line.slice(m.openPrefix.length, line.length - m.openSuffix.length) : null;
    const close = content.indexOf(m.close, open);
    if (close < 0) { blocks.push({ start: open, end: content.length, version, malformed: true }); break; }
    const end = close + m.close.length;
    blocks.push({ start: open, end, version, malformed: false });
    from = end;
  }
  return blocks;
}

function buildBlock(kind, version, body) {
  const m = markers(kind);
  return `${m.openPrefix}${version}${m.openSuffix}\n${body}\n${m.close}`;
}

function removeRange(content, kind, start, end) {
  let s = start;
  let e = end;
  if (content[e] === '\n') e += 1;
  if (kind === 'js') {
    // We appended "\n\n<block>\n": take the separator back too, then keep the file newline-terminated.
    let n = 0;
    while (s > 0 && content[s - 1] === '\n' && n < 2) { s -= 1; n += 1; }
    const head = content.slice(0, s);
    const tail = content.slice(e);
    return head + (head && !head.endsWith('\n') ? '\n' : '') + tail;
  }
  return content.slice(0, s) + content.slice(e);
}

/**
 * Put exactly one current block into `content`. An existing block is replaced where it sits (so
 * repeated runs are byte-for-byte no-ops); otherwise it is appended (js) or placed before
 * </head> (html).
 */
function upsert(content, kind, version, body, anchor) {
  const block = buildBlock(kind, version, body);
  const blocks = findBlocks(content, kind);
  if (blocks.length === 0) {
    if (kind === 'html') {
      const idx = content.indexOf('</head>');
      if (idx < 0) throw new Error('index.html has no </head>');
      return content.slice(0, idx) + block + '\n' + content.slice(idx);
    }
    if (kind === 'template') {
      const targetAnchor = anchor || '<\\/script>\\n</body>\\n</html>';
      let idx = content.indexOf(targetAnchor);
      if (idx < 0) {
        const candidates = ['<\\/script>', '</script>'];
        for (const c of candidates) {
          idx = content.indexOf(c);
          if (idx >= 0) break;
        }
      }
      if (idx < 0) throw new Error('Template anchor not found: ' + targetAnchor);
      return content.slice(0, idx) + block + '\n' + content.slice(idx);
    }
    return content.replace(/\s+$/, '') + '\n\n' + block + '\n';
  }
  let out = content;
  for (let i = blocks.length - 1; i >= 1; i--) out = removeRange(out, kind, blocks[i].start, blocks[i].end);
  const b0 = blocks[0];
  return out.slice(0, b0.start) + block + out.slice(b0.end);
}

function stripAll(content, kind) {
  let out = content;
  const blocks = findBlocks(content, kind);
  for (let i = blocks.length - 1; i >= 0; i--) out = removeRange(out, kind, blocks[i].start, blocks[i].end);
  return out;
}

module.exports = { markers, findBlocks, buildBlock, upsert, stripAll };
