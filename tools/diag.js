// Diagnostic: dump parsed structure + built diagram of all samples.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.join(__dirname, '..');
function load(f) { vm.runInThisContext(fs.readFileSync(path.join(root, f), 'utf8'), { filename: f }); }
load('js/tokenizer.js');
load('js/parser.js');
load('js/formatter.js');
load('js/diagram.js');
const S = globalThis.SQVIZ;

const samples = fs.readdirSync(path.join(root, 'samples')).filter(f => f.endsWith('.sql')).map(f => f.replace(/\.sql$/, ''));
for (const s of samples) {
  const src = fs.readFileSync(path.join(root, 'samples', s + '.sql'), 'utf8');
  const model = S.parseScript(src);
  console.log('=== ' + s + ' ===');
  console.log(' queries=' + model.queries.length + ' main=' + (model.main ? 'yes' : 'null'));
  const d = S.buildDiagram(model);
  console.log(' nodes=' + d.nodes.length + ' edges=' + d.edges.length);
  d.nodes.forEach(n => {
    console.log(`  [${n.kind.padEnd(8)}] ${String(n.title).padEnd(28)} x=${String(n.x).padStart(5)} y=${String(n.y).padStart(5)} w=${n.w} h=${n.h} expr=${JSON.stringify((n.expr || '').slice(0, 40))}`);
  });
  d.edges.forEach(e => {
    console.log(`  edge ${String(e.from).padEnd(20)} -> ${String(e.to).padEnd(20)} kind=${e.kind.padEnd(8)} label=${JSON.stringify(e.label)} keys=${JSON.stringify(e.keys || '')}`);
  });
  // overlap check
  let overlaps = 0;
  for (let i = 0; i < d.nodes.length; i++)
    for (let j = i + 1; j < d.nodes.length; j++) {
      const a = d.nodes[i], b = d.nodes[j];
      if (!(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)) overlaps++;
    }
  console.log(' OVERLAPPING PAIRS: ' + overlaps);
}