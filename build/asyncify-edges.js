#!/usr/bin/env node
// Check recorded suspend stacks against asyncify-add.json.
//
//   node build/asyncify-edges.js <core.wat> build/asyncify-add.json <stacks.json>...
//
// <core.wat>: the same core, linked with --profiling-funcs, disassembled with wasm-dis.
// <stacks.json>: [...globalThis.__knStk] saved from pages running it (asyncify-stack-recorder.py).
//
// With ASYNCIFY_IGNORE_INDIRECT, an indirect call is instrumented only inside a function the ADD
// list names. So for each caller -> callee edge in a recorded stack that is not a direct call
// in the wasm, the caller must be on the list; otherwise the unwind is dropped there and the
// game traps at the next rewind. Prints every such edge (HOLE) and exits 1 if there are any.
// Wasm frames either side of a JS frame (an export call) look adjacent here, so read a HOLE
// whose caller is an export with that in mind. Stacks come in V8 and JavaScriptCore formats.
const fs = require('fs');
const [, , wat, addFile, ...stackFiles] = process.argv;
if (!wat || !addFile || !stackFiles.length) {
  console.error('usage: asyncify-edges.js <core.wat> <asyncify-add.json> <stacks.json>...');
  process.exit(2);
}
const unescape = (s) => s.replace(/\\([0-9a-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
const directCalls = new Map();
let current = null;
for (const line of fs.readFileSync(wat, 'utf8').split('\n')) {
  if (line.startsWith(' (func ')) {
    current = unescape(line.split(' ')[2].slice(1));
    directCalls.set(current, new Set());
    continue;
  }
  if (!current) continue;
  const i = line.indexOf('(call $');
  if (i >= 0) directCalls.get(current).add(unescape(line.slice(i + 7).split(/[ )]/)[0]));
}
const patterns = JSON.parse(fs.readFileSync(addFile, 'utf8')).map(
  (p) => new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$'),
);
const onList = (name) => patterns.some((r) => r.test(name));
// Emscripten's setjmp/exception trampolines (invoke_*) are JS. With IGNORE_INDIRECT they are not
// Asyncify imports, so a suspend beneath one is always dropped: any stack holding one is a HOLE.
const invokeName = (line) => (line.match(/^(?:at )?(?:Object\.)?(invoke_[a-z]+)\b/) || [])[1];
const frameName = (line) => {
  if (invokeName(line)) return invokeName(line);
  const m =
    line.match(/^at [^ ]*\.wasm\.(.*) \((?:blob|https?|wasm|file)/) || // V8
    line.match(/^(.*)@[^ ]*\.wasm:wasm-function/); // JavaScriptCore
  return m ? m[1] : null;
};
const holes = new Map();
const tops = new Map();
let stacks = 0;
let suspends = 0;
for (const file of stackFiles) {
  for (const [stack, count] of JSON.parse(fs.readFileSync(file, 'utf8'))) {
    stacks++;
    suspends += count;
    const frames = stack.split(' < ').map(frameName);
    const top = frames.filter(Boolean).slice(0, 3).join(' < ');
    tops.set(top, (tops.get(top) || 0) + count);
    for (let i = 0; i + 1 < frames.length; i++) {
      const callee = frames[i];
      const caller = frames[i + 1];
      if (callee && caller && callee.startsWith('invoke_')) {
        const edge = `${caller} -> ${callee} (a suspend beneath a setjmp/exception trampoline)`;
        holes.set(edge, (holes.get(edge) || 0) + count);
        continue;
      }
      if (!callee || !caller || !directCalls.has(caller)) continue;
      if (directCalls.get(caller).has(callee) || onList(caller)) continue;
      const edge = `${caller} -> ${callee}`;
      holes.set(edge, (holes.get(edge) || 0) + count);
    }
  }
}
console.log(`${stacks} distinct stacks, ${suspends} suspends`);
for (const [top, count] of [...tops].sort((a, b) => b[1] - a[1])) console.log(`  ${count}\t${top}`);
console.log(`HOLES ${holes.size}`);
for (const [edge, count] of holes) console.log(`  HOLE ${count}\t${edge}`);
process.exit(holes.size ? 1 : 0);
