/* SQL Viz — Node test harness for the pure-logic layers (tokenizer, parser,
 * formatter, diagram builder, highlighter). DOM code is exercised separately
 * in the browser. Run: node tools/test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
function load(f) {
  const code = fs.readFileSync(path.join(root, f), 'utf8');
  vm.runInThisContext(code, { filename: f });
}
load('js/tokenizer.js');
load('js/parser.js');
load('js/formatter.js');
load('js/diagram.js'); // buildDiagram is pure; renderDiagram needs DOM (not called here)

const S = globalThis.SQVIZ;

let passed = 0, failed = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  PASS  ' + msg); }
  else { failed++; console.log('  FAIL  ' + msg); }
}
function section(name) { console.log('\n== ' + name + ' =='); }

function readSample(f) {
  return fs.readFileSync(path.join(root, 'samples', f), 'utf8');
}

function nodeByTitle(diagram, titlePart) {
  return diagram.nodes.find(n => n.title.toLowerCase().includes(titlePart.toLowerCase()));
}

/* ---------- tokenizer ---------- */
section('tokenizer');
{
  const toks = S.tokenize("SELECT a.b -- c\nFROM t");
  ok(toks.some(t => t.t === 'comment'), 'line comment tokenized');
  ok(toks.filter(t => t.t !== 'ws' && t.t !== 'comment').length === 6,
    'significant tokens: SELECT a . b FROM t = 6, got ' +
    toks.filter(t => t.t !== 'ws' && t.t !== 'comment').length);
  const t2 = S.tokenize("SELECT 'it''s' FROM [my table]");
  ok(t2.some(t => t.t === 'string' && t.v === "'it''s'"), 'escaped string tokenized');
  ok(t2.some(t => t.bracketed && t.v === '[my table]'), 'bracketed identifier tokenized');
}

/* ---------- sample 1: plain joins ---------- */
section('sample 01-plain-joins');
{
  const src = readSample('01-plain-joins.sql');
  const model = S.parseScript(src);
  ok(model.columnMap['dbo.customers'], 'CREATE TABLE dbo.Customers registered');
  const cust = model.columnMap['dbo.customers'];
  ok(cust && cust.cols.length === 6, 'Customers has 6 columns, got ' + (cust ? cust.cols.length : 0));
  ok(cust && cust.cols[0].name === 'CustomerId' && /INT/i.test(cust.cols[0].type),
    'CustomerId typed INT, got ' + JSON.stringify(cust && cust.cols[0]));
  ok(cust && cust.cols[4].type === 'NVARCHAR(50)', 'Country typed NVARCHAR(50), got ' + (cust ? cust.cols[4].type : ''));

  const d = S.buildDiagram(model);
  ok(!!nodeByTitle(d, 'dbo.Customers'), 'box: dbo.Customers');
  ok(!!nodeByTitle(d, 'dbo.Orders'), 'box: dbo.Orders');
  ok(!!nodeByTitle(d, 'dbo.OrderItems'), 'box: dbo.OrderItems');
  ok(!!nodeByTitle(d, 'dbo.Products'), 'box: dbo.Products');
  const joinEdges = d.edges.filter(e => e.kind === 'join');
  ok(joinEdges.length === 3, '3 join edges, got ' + joinEdges.length);
  ok(joinEdges.some(e => /INNER JOIN/.test(e.label)), 'INNER JOIN edge labeled');
  ok(joinEdges.filter(e => /LEFT JOIN/.test(e.label)).length === 2, '2 LEFT JOIN edges');

  // highlight: Customers (alias c) -> select items + join ON clauses
  const custNode = nodeByTitle(d, 'dbo.Customers');
  const ranges = S.highlightRanges(model, custNode);
  ok(ranges.length >= 3, 'highlight ranges for Customers >= 3, got ' + ranges.length);
  const texts = ranges.map(r => src.slice(r.s, r.e));
  ok(texts.some(t => /CompanyName/.test(t)), 'highlight includes CompanyName select item');
  ok(texts.some(t => /JOIN/i.test(t)), 'highlight includes a JOIN clause');
  // highlight: Orders (alias o) -> its WHERE predicates
  const ordNode = nodeByTitle(d, 'dbo.Orders');
  const oRanges = S.highlightRanges(model, ordNode).map(r => src.slice(r.s, r.e));
  ok(oRanges.some(t => /OrderDate/.test(t) && /WHERE|=|>/.test(t)),
    'Orders highlight includes WHERE predicate on OrderDate');
  ok(oRanges.some(t => /Status/.test(t)), 'Orders highlight includes Status predicate');
}

/* ---------- sample 2: applies ---------- */
section('sample 02-applies');
{
  const src = readSample('02-applies.sql');
  const model = S.parseScript(src);
  const d = S.buildDiagram(model);
  const applyNodes = d.nodes.filter(n => n.kind === 'apply');
  ok(applyNodes.length >= 4, '>=4 apply boxes, got ' + applyNodes.length);
  const applyEdges = d.edges.filter(e => e.kind === 'apply');
  ok(applyEdges.length >= 4, '>=4 dotted apply edges, got ' + applyEdges.length);
  ok(applyEdges.some(e => e.label === 'CROSS APPLY'), 'edge labeled CROSS APPLY');
  ok(applyEdges.some(e => e.label === 'OUTER APPLY'), 'edge labeled OUTER APPLY');
  ok(applyNodes.some(n => /SplitString/.test(n.expr || '')), 'TVF apply box shows SplitString');
  ok(applyNodes.some(n => /subquery as lo/i.test(n.expr || '')), 'OUTER APPLY subquery box present');
  // sections: 4 query statements -> tables from multiple statements rendered
  const custBoxes = d.nodes.filter(n => n.title === 'dbo.Customers');
  ok(custBoxes.length >= 3, 'Customers box per statement section, got ' + custBoxes.length);
}

/* ---------- sample 3: subqueries ---------- */
section('sample 03-subqueries');
{
  const src = readSample('03-subqueries.sql');
  const model = S.parseScript(src);
  const d = S.buildDiagram(model);
  const subNodes = d.nodes.filter(n => n.kind === 'subquery');
  ok(subNodes.length >= 4, '>=4 subquery boxes, got ' + subNodes.length);
  const subEdges = d.edges.filter(e => e.kind === 'subquery');
  ok(subEdges.length >= 4, '>=4 dotted subquery edges, got ' + subEdges.length);
  // derived table box
  ok(subNodes.some(n => /derived table "dept"/.test(n.expr || '')), 'derived table box for "dept"');
  // nested (2-level) subquery parsed without crashing
  const empNode = nodeByTitle(d, 'dbo.Employees');
  ok(!!empNode, 'Employees box present');
  const ranges = S.highlightRanges(model, empNode);
  ok(ranges.length >= 2, 'Employees highlight ranges >= 2, got ' + ranges.length);
}

/* ---------- sample 4: mixed ---------- */
section('sample 04-mixed-everything');
{
  const src = readSample('04-mixed-everything.sql');
  const model = S.parseScript(src);
  ok(model.columnMap['dbo.vactiveparts'], 'CREATE VIEW dbo.vActiveParts registered');
  const v = model.columnMap['dbo.vactiveparts'];
  ok(v && v.cols.length === 3, 'view has 3 columns, got ' + (v ? v.cols.length : 0));
  const d = S.buildDiagram(model);
  ok(d.nodes.some(n => n.kind === 'apply'), 'apply boxes present');
  ok(d.nodes.some(n => n.kind === 'subquery'), 'subquery boxes present');
  ok(d.edges.some(e => e.kind === 'join'), 'join edges present');
  ok(d.nodes.some(n => n.title === 'dbo.vActiveParts'), 'view box present');
  const viewNode = d.nodes.find(n => n.title === 'dbo.vActiveParts');
  ok(viewNode && viewNode.cols.length === 3, 'view box shows registered columns');
}

/* ---------- formatter ---------- */
section('formatter');
{
  const src = readSample('01-plain-joins.sql');
  const out = S.formatSQL(src);
  ok(/\bSELECT\b/.test(out) && /\bFROM\b/.test(out), 'keywords uppercased');
  ok(/INNER JOIN/.test(out), 'INNER JOIN preserved');
  ok(/GROUP BY/.test(out) && /ORDER BY/.test(out), 'GROUP/ORDER BY preserved');
  ok(out.split('\n').length > src.split('\n').length * 0.5, 'output has reasonable length');
  // formatted output must re-parse to the same diagram shape
  const m2 = S.parseScript(out);
  const d2 = S.buildDiagram(m2);
  ok(d2.nodes.filter(n => n.highlightable).length === 4,
    'formatted SQL re-parses to 4 table boxes, got ' + d2.nodes.filter(n => n.highlightable).length);
  ok(d2.edges.filter(e => e.kind === 'join').length === 3, 'formatted SQL keeps 3 join edges');
  // comments survive
  ok(/Top customers by revenue/.test(out), 'comments preserved');
  console.log('\n--- formatted sample 1 (first 30 lines) ---');
  console.log(out.split('\n').slice(0, 30).join('\n'));
}

/* ---------- robustness ---------- */
section('robustness');
{
  ok(S.parseScript('').main === null, 'empty script -> no main');
  ok(S.parseScript('INSERT INTO t VALUES (1)').main === null, 'INSERT-only script -> no main, no crash');
  ok(S.parseScript('SELECT * FROM dbo.T WHERE x = (SELECT MAX(y) FROM dbo.U)').main !== null,
    'minimal scalar-subquery query parses');
  const broken = S.parseScript('SELECT FROM WHERE ((((( ');
  ok(broken !== undefined, 'garbage input does not throw');
  const fmt = S.formatSQL('select a,b from t where x=1 and y=2');
  ok(/SELECT/.test(fmt) && /WHERE/.test(fmt) && /\bAND\b/.test(fmt), 'lowercase input formatted');
}

/* ---------- review-fix regressions: join keys, layout, wiring, selected cols ---------- */
section('review fixes');
{
  // 1. Join edges carry the join keys (per-side columns).
  const src1 = readSample('01-plain-joins.sql');
  const d1 = S.buildDiagram(S.parseScript(src1));
  const j1 = d1.edges.filter(e => e.kind === 'join');
  ok(j1.length === 3 && j1.every(e => e.keys && e.keys.length > 0),
    'sample 1: all join edges have key labels');
  const allKeys1 = j1.map(e => e.keys).join(' | ');
  ok(/o\.CustomerId\s*=\s*c\.CustomerId/.test(allKeys1), 'sample 1: customer<->order join key shown');
  ok(/oi\.OrderId\s*=\s*o\.OrderId/.test(allKeys1), 'sample 1: orderitem<->order join key shown');
  ok(/p\.ProductId\s*=\s*oi\.ProductId/.test(allKeys1), 'sample 1: product<->orderitem join key shown');

  // 2. No overlapping boxes in any sample.
  ['01-plain-joins.sql', '02-applies.sql', '03-subqueries.sql', '04-mixed-everything.sql'].forEach(f => {
    const d = S.buildDiagram(S.parseScript(readSample(f)));
    let overlaps = 0;
    for (let i = 0; i < d.nodes.length; i++) {
      for (let j = i + 1; j < d.nodes.length; j++) {
        const a = d.nodes[i], b = d.nodes[j];
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlaps++;
      }
    }
    ok(overlaps === 0, f + ': no overlapping boxes (' + d.nodes.length + ' nodes)');
  });

  // 3. APPLY edges hang off the correlated table, not always the first table.
  const src4 = readSample('04-mixed-everything.sql');
  const d4 = S.buildDiagram(S.parseScript(src4));
  const apply4 = d4.edges.filter(e => e.kind === 'apply');
  ok(apply4.length >= 2, 'sample 4: apply edges exist');
  ok(apply4.every(e => e.from === 't:dbo.parts:1'),
    'sample 4: CROSS/OUTER APPLY correlated to p hangs off Parts, not Suppliers');

  // 4. Apply/subquery boxes are clickable and carry highlight ranges.
  const src2 = readSample('02-applies.sql');
  const model2 = S.parseScript(src2);
  const d2 = S.buildDiagram(model2);
  const applyNodes2 = d2.nodes.filter(n => n.kind === 'apply');
  ok(applyNodes2.length === 4 && applyNodes2.every(n => n.highlightable === true),
    'sample 2: all apply boxes are highlightable');
  ok(applyNodes2.every(n => Array.isArray(n.sqlRanges) && n.sqlRanges.length >= 1),
    'sample 2: apply boxes have sql ranges');
  ok(S.highlightRanges(model2, applyNodes2[0]).length >= 1,
    'sample 2: highlightRanges produces ranges for an apply box');
  const src3 = readSample('03-subqueries.sql');
  const d3 = S.buildDiagram(S.parseScript(src3));
  const subNodes3 = d3.nodes.filter(n => n.kind === 'subquery');
  ok(subNodes3.length >= 4 && subNodes3.every(n => n.highlightable === true),
    'sample 3: subquery/derived boxes are highlightable');

  // 5. Selected columns are tracked per table box.
  const cust1 = nodeByTitle(d1, 'dbo.Customers');
  ok(Array.isArray(cust1.selectedCols) && cust1.selectedCols.indexOf('CompanyName') >= 0,
    'sample 1: customers box marks CompanyName as selected');
  const ord1 = nodeByTitle(d1, 'dbo.Orders');
  ok(Array.isArray(ord1.selectedCols) && ord1.selectedCols.indexOf('OrderId') >= 0,
    'sample 1: orders box marks OrderId as selected');
  const prod1 = nodeByTitle(d1, 'dbo.Products');
  ok(prod1.selectedCols === null || Array.isArray(prod1.selectedCols),
    'sample 1: products box selectedCols is null or an array');
}

/* ---------- regression: join edges without aliases (lines-gone fix) ---------- */
section('join edge resolution (no-alias regression)');
{
  function edgesFor(sql) {
    return S.buildDiagram(S.parseScript(sql)).edges;
  }
  let e = edgesFor('SELECT * FROM a INNER JOIN b ON a.id = b.aid');
  ok(e.length === 1 && e[0].from === 't:a:1' && e[0].to === 't:b:1' && e[0].kind === 'join',
    'un-aliased INNER JOIN produces its edge, got ' + JSON.stringify(e.map(x => x.from + '->' + x.to)));
  ok(e[0] && e[0].label === 'INNER JOIN', 'un-aliased join keeps its label');
  ok(e[0] && /a\.id = b\.aid/.test(e[0].keys || ''), 'un-aliased join shows ON keys, got ' + (e[0] && e[0].keys));

  e = edgesFor('SELECT * FROM a LEFT JOIN b ON a.id = b.aid INNER JOIN c ON b.id = c.cid');
  ok(e.length === 2, 'un-aliased 2-join chain produces 2 edges, got ' + e.length);
  ok(e.some(x => x.from === 't:a:1' && x.to === 't:b:1') && e.some(x => x.from === 't:b:1' && x.to === 't:c:1'),
    'un-aliased chain connects a->b and b->c, got ' + JSON.stringify(e.map(x => x.from + '->' + x.to)));

  e = edgesFor('SELECT * FROM dbo.a JOIN sales.b ON dbo.a.id = sales.b.aid');
  ok(e.length === 1 && e[0].from === 't:dbo.a:1' && e[0].to === 't:sales.b:1',
    'schema-qualified un-aliased join resolves, got ' + JSON.stringify(e.map(x => x.from + '->' + x.to)));

  e = edgesFor('SELECT * FROM a CROSS JOIN b');
  ok(e.length === 1 && e[0].label === 'CROSS JOIN', 'CROSS JOIN without ON still chains, got ' + e.length);

  // aliased path must be unchanged
  e = edgesFor('SELECT * FROM Customers c INNER JOIN Orders o ON c.Id = o.CustomerId');
  ok(e.length === 1 && e[0].from === 't:customers:1' && e[0].to === 't:orders:1',
    'aliased join still resolves via alias, got ' + JSON.stringify(e.map(x => x.from + '->' + x.to)));

  // mixed: alias on one side, name on the other
  e = edgesFor('SELECT * FROM Customers c JOIN Orders ON c.Id = Orders.CustomerId');
  ok(e.length === 1, 'mixed alias/name ON resolves to one edge, got ' + e.length);

  // two batches each with an un-aliased join
  e = edgesFor('SELECT * FROM a JOIN b ON a.id = b.aid;\nGO\nSELECT * FROM c JOIN d ON c.id = d.cid;');
  ok(e.length === 2, 'two batches: one edge each, got ' + e.length);
}

/* ---------- schema-qualified refs (dbo.Table.column): warehouse-view fixture ---------- */
section('schema-qualified refs (selected cols, ON pairs, highlights)');
{
  const fixture = fs.readFileSync(path.join(root, 'samples', '05-warehouse-view.sql'), 'utf8');
  const model = S.parseScript(fixture);
  const main = model.main;

  // selected columns resolve to table.column, not a bogus 'dbo' bucket
  ok(main.selectedCols.warehousesite && main.selectedCols.warehousesite.indexOf('item_TopId') >= 0,
    'selectedCols[warehousesite] includes item_TopId, got ' + JSON.stringify(main.selectedCols.warehousesite));
  ok(!main.selectedCols.dbo,
    'no bogus "dbo" bucket in selectedCols, got ' + JSON.stringify(main.selectedCols.dbo || null));
  ok(main.selectedCols.test && main.selectedCols.test.indexOf('qc_Status') >= 0,
    'APPLY alias "test" selected col qc_Status recorded, got ' + JSON.stringify(main.selectedCols.test || null));

  // ON pairs keep full qualifier.column on both sides (no schema truncation)
  const p0 = main.joins[0].onPairs[0];
  ok(p0 && p0.left === 'WarehouseSite.item_Id' && p0.right === 'InventoryItem.item_Id',
    'ON pair keeps full table.column both sides, got ' + JSON.stringify(p0));

  const diag = S.buildDiagram(model);

  // every node highlights at least one region (click-to-highlight reliability)
  let zeroHighlight = [];
  diag.nodes.forEach(n => {
    if (!n.highlightable) return;
    if (S.highlightRanges(model, n).length === 0) zeroHighlight.push(n.id);
  });
  ok(zeroHighlight.length === 0,
    'every node highlights >=1 region, zeroHighlightNodes=' + JSON.stringify(zeroHighlight));

  // APPLY edge hangs off the CORRELATED table (InventoryItem), not the last-joined one
  const applyEdge = diag.edges.find(e => e.kind === 'apply');
  ok(applyEdge && applyEdge.from === 't:dbo.inventoryitem:1',
    'OUTER APPLY driven by correlated InventoryItem, got ' + JSON.stringify(applyEdge && applyEdge.from));

  // apply box carries its alias + selected column
  const applyNode = diag.nodes.find(n => n.kind === 'apply');
  ok(applyNode && applyNode.alias === 'test', 'apply node carries alias "test", got ' + JSON.stringify(applyNode && applyNode.alias));
  ok(applyNode && applyNode.selectedCols && applyNode.selectedCols.indexOf('qc_Status') >= 0,
    'apply node selectedCols include qc_Status, got ' + JSON.stringify(applyNode && applyNode.selectedCols));

  // UNION box highlights its branch SQL
  const unionNode = diag.nodes.find(n => n.title === 'UNION');
  ok(unionNode && S.highlightRanges(model, unionNode).length >= 1,
    'UNION box highlights its branch SQL');

  // join edge key labels are complete on both sides
  const joinEdge = diag.edges.find(e => e.kind === 'join' && e.keys);
  ok(joinEdge && !/= *dbo\./.test(joinEdge.keys),
    'join edge keys not truncated at schema part, got ' + JSON.stringify(joinEdge && joinEdge.keys));

  // un-aliased 2-part joins unchanged (regression guard for the old samples)
  const m2 = S.parseScript('SELECT * FROM a JOIN b ON a.id = b.aid');
  const d2 = S.buildDiagram(m2);
  ok(d2.edges.length === 1 && d2.edges[0].keys === 'a.id = b.aid',
    'plain un-aliased join keys unchanged, got ' + JSON.stringify(d2.edges[0] && d2.edges[0].keys));
}

/* ---------- zoom helpers ---------- */
section('zoom helpers');
{
  ok(S.clampZoom(0.05) === 0.25, 'zoom clamped to min 0.25, got ' + S.clampZoom(0.05));
  ok(S.clampZoom(10) === 2, 'zoom clamped to max 2, got ' + S.clampZoom(10));
  ok(typeof S.zoomToFit === 'function', 'zoomToFit is exported');
  S.zoomToFit(); // no live canvas here: must fall back to 100% without throwing
  ok(S.getZoom() === 1, 'zoomToFit falls back to 100% without a live canvas');
  ok(S.clampZoom(1.4) === 1.4, 'zoom passes through valid values');
  ok(S.clampZoom(NaN) === 1, 'zoom NaN falls back to 1');
  ok(S.getZoom() === 1, 'default zoom is 1, got ' + S.getZoom());
}

console.log('\n================');
console.log('PASSED: ' + passed + '   FAILED: ' + failed);
process.exit(failed ? 1 : 0);