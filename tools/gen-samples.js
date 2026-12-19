/* Regenerate js/samples.js from samples/*.sql (embedded copies so the app
 * works from file:// with no fetch). Run: node tools/gen-samples.js */
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'samples');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
let out = '/* SQL Viz — embedded samples (generated from samples/*.sql so the app\n' +
  ' * works from file:// with no fetch). Regenerate: node tools/gen-samples.js */\n';
out += '(function (root) {\n  "use strict";\n  root.SQVIZ = root.SQVIZ || {};\n  root.SQVIZ.SAMPLES = {\n';
for (const f of files) {
  const txt = fs.readFileSync(path.join(dir, f), 'utf8');
  const name = f.replace(/\.sql$/, '');
  out += '    ' + JSON.stringify(name) + ': ' + JSON.stringify(txt) + ',\n';
}
out += '  };\n})(typeof globalThis !== "undefined" ? globalThis : window);\n';
fs.writeFileSync(path.join(__dirname, '..', 'js', 'samples.js'), out);
console.log('wrote js/samples.js with', files.length, 'samples:', files.join(', '));