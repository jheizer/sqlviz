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
load('js/samples.js'); // the one hardcoded sample (embedded text, page default)

const S = globalThis.SQVIZ;

let passed = 0, failed = 0;
function ok(cond, msg) {
  if (cond) { passed++; console.log('  PASS  ' + msg); }
  else { failed++; console.log('  FAIL  ' + msg); }
}
function section(name) { console.log('\n== ' + name + ' =='); }

function readSample() {
  const samples = globalThis.SQVIZ.SAMPLES;
  return samples[Object.keys(samples)[0]];
}

function nodeByTitle(diagram, titlePart) {
  return diagram.nodes.find(n => n.title.toLowerCase().includes(titlePart.toLowerCase()));
}

/* Inline fixtures + the one hardcoded embedded sample (js/samples.js, key
 * "default") — there is no samples/ folder anymore. */
const JOIN_SRC = [
  '-- Top customers by quantity',
  'CREATE TABLE dbo.Customers (',
  '    CustomerId    INT           NOT NULL,',
  '    CompanyName   NVARCHAR(50)  NULL,',
  '    Country       NVARCHAR(50)  NULL',
  ');',
  'GO',
  '',
  'CREATE TABLE dbo.Orders (',
  '    OrderId       INT           NOT NULL,',
  '    CustomerId    INT           NOT NULL,',
  '    OrderDate     DATETIME2     NULL,',
  '    Status        NVARCHAR(20)  NULL',
  ');',
  'GO',
  '',
  'CREATE TABLE dbo.OrderItems (',
  '    OrderItemId   INT           NOT NULL,',
  '    OrderId       INT           NOT NULL,',
  '    ProductId     INT           NOT NULL,',
  '    Qty           INT           NULL',
  ');',
  'GO',
  '',
  'SELECT c.CompanyName, o.OrderId, SUM(oi.Qty) AS TotalQty',
  'FROM dbo.Customers c',
  'INNER JOIN dbo.Orders o ON o.CustomerId = c.CustomerId',
  'LEFT JOIN dbo.OrderItems oi ON oi.OrderId = o.OrderId',
  "WHERE c.Country = 'USA' AND o.OrderDate >= '2026-01-01'",
  'GROUP BY c.CompanyName, o.OrderId',
  'ORDER BY TotalQty DESC;'
].join('\n');

const APPLY_SRC = [
  'SELECT p.PartName, x.Tag, lo.LatestOrder',
  'FROM dbo.Parts p',
  "CROSS APPLY dbo.SplitString(p.Tags, ',') x",
  'OUTER APPLY (SELECT TOP 1 o.OrderDate AS LatestOrder FROM dbo.PurchaseOrders o WHERE o.PartId = p.PartId ORDER BY o.OrderDate DESC) lo'
].join('\n');

const SUBQ_SRC = [
  'SELECT e.EmployeeName',
  'FROM dbo.Employees e',
  'WHERE e.DeptId IN (SELECT d.DeptId FROM dbo.Departments d WHERE d.Budget > 0)',
  '  AND e.Salary > (SELECT AVG(x.Salary) FROM dbo.Employees x);',
  '',
  'SELECT dept.DeptName',
  'FROM (SELECT d.DeptName FROM dbo.Departments d) dept;'
].join('\n');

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

/* ---------- plain joins (inline fixture) ---------- */
section('plain joins (inline fixture)');
{
  const src = JOIN_SRC;
  const model = S.parseScript(src);
  ok(model.columnMap['dbo.customers'], 'CREATE TABLE dbo.Customers registered');
  const cust = model.columnMap['dbo.customers'];
  ok(cust && cust.cols.length === 3, 'Customers has 3 columns, got ' + (cust ? cust.cols.length : 0));
  ok(cust && cust.cols[0].name === 'CustomerId' && /INT/i.test(cust.cols[0].type),
    'CustomerId typed INT, got ' + JSON.stringify(cust && cust.cols[0]));
  ok(cust && cust.cols[2].type === 'NVARCHAR(50)', 'Country typed NVARCHAR(50), got ' + (cust ? cust.cols[2].type : ''));

  const d = S.buildDiagram(model);
  ok(!!nodeByTitle(d, 'dbo.Customers'), 'box: dbo.Customers');
  ok(!!nodeByTitle(d, 'dbo.Orders'), 'box: dbo.Orders');
  ok(!!nodeByTitle(d, 'dbo.OrderItems'), 'box: dbo.OrderItems');
  const joinEdges = d.edges.filter(e => e.kind === 'join');
  ok(joinEdges.length === 2, '2 join edges, got ' + joinEdges.length);
  ok(joinEdges.some(e => /INNER JOIN/.test(e.label)), 'INNER JOIN edge labeled');
  ok(joinEdges.filter(e => /LEFT JOIN/.test(e.label)).length === 1, '1 LEFT JOIN edge');

  // highlight: Customers (alias c) -> select items + join ON clauses + WHERE segment
  const custNode = nodeByTitle(d, 'dbo.Customers');
  const ranges = S.highlightRanges(model, custNode);
  ok(ranges.length >= 3, 'highlight ranges for Customers >= 3, got ' + ranges.length);
  const texts = ranges.map(r => src.slice(r.s, r.e));
  ok(texts.some(t => /CompanyName/.test(t)), 'highlight includes CompanyName select item');
  ok(texts.some(t => /JOIN/i.test(t)), 'highlight includes a JOIN clause');
  ok(texts.some(t => /Country/.test(t)), 'highlight includes WHERE segment on Country');
  // highlight: Orders -> its WHERE predicate
  const ordNode = nodeByTitle(d, 'dbo.Orders');
  const oRanges = S.highlightRanges(model, ordNode).map(r => src.slice(r.s, r.e));
  ok(oRanges.some(t => /OrderDate/.test(t)), 'Orders highlight includes WHERE predicate on OrderDate');
}

/* ---------- applies (inline fixture) ---------- */
section('applies (inline fixture)');
{
  const src = APPLY_SRC;
  const model = S.parseScript(src);
  const d = S.buildDiagram(model);
  const applyNodes = d.nodes.filter(n => n.kind === 'apply');
  ok(applyNodes.length >= 2, '>=2 apply boxes, got ' + applyNodes.length);
  const applyEdges = d.edges.filter(e => e.kind === 'apply');
  ok(applyEdges.length >= 2, '>=2 dotted apply edges, got ' + applyEdges.length);
  ok(applyEdges.some(e => e.label === 'CROSS APPLY'), 'edge labeled CROSS APPLY');
  ok(applyEdges.some(e => e.label === 'OUTER APPLY'), 'edge labeled OUTER APPLY');
  ok(applyNodes.some(n => /SplitString/.test(n.expr || '')), 'TVF apply box shows SplitString');
  ok(applyNodes.some(n => /subquery/i.test(n.expr || '')), 'OUTER APPLY subquery box present');
}

/* ---------- subqueries (inline fixture) ---------- */
section('subqueries (inline fixture)');
{
  const src = SUBQ_SRC;
  const model = S.parseScript(src);
  const d = S.buildDiagram(model);
  const subNodes = d.nodes.filter(n => n.kind === 'subquery');
  ok(subNodes.length >= 3, '>=3 subquery boxes, got ' + subNodes.length);
  const subEdges = d.edges.filter(e => e.kind === 'subquery');
  ok(subEdges.length >= 2, '>=2 dotted subquery edges, got ' + subEdges.length);
  // derived table box
  ok(subNodes.some(n => /derived table/i.test(n.expr || '')), 'derived table box present');
  const empNode = nodeByTitle(d, 'dbo.Employees');
  ok(!!empNode, 'Employees box present');
  const ranges = S.highlightRanges(model, empNode);
  ok(ranges.length >= 2, 'Employees highlight ranges >= 2, got ' + ranges.length);
}

/* ---------- embedded sample (default page text) ---------- */
section('embedded sample (default page text)');
{
  const src = readSample();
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
  const src = JOIN_SRC;
  const out = S.formatSQL(src);
  ok(/\bSELECT\b/.test(out) && /\bFROM\b/.test(out), 'keywords uppercased');
  ok(/INNER JOIN/.test(out), 'INNER JOIN preserved');
  ok(/GROUP BY/.test(out) && /ORDER BY/.test(out), 'GROUP/ORDER BY preserved');
  ok(out.split('\n').length > src.split('\n').length * 0.5, 'output has reasonable length');
  // formatted output must re-parse to the same diagram shape
  const m2 = S.parseScript(out);
  const d2 = S.buildDiagram(m2);
  ok(d2.nodes.filter(n => n.highlightable).length === 3,
    'formatted SQL re-parses to 3 table boxes, got ' + d2.nodes.filter(n => n.highlightable).length);
  ok(d2.edges.filter(e => e.kind === 'join').length === 2, 'formatted SQL keeps 2 join edges');
  // comments survive
  ok(/Top customers by quantity/.test(out), 'comments preserved');
  console.log('\n--- formatted fixture (first 30 lines) ---');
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
  const d1 = S.buildDiagram(S.parseScript(JOIN_SRC));
  const j1 = d1.edges.filter(e => e.kind === 'join');
  ok(j1.length === 2 && j1.every(e => e.keys && e.keys.length > 0),
    'fixture: all join edges have key labels');
  const allKeys1 = j1.map(e => e.keys).join(' | ');
  ok(/o\.CustomerId\s*=\s*c\.CustomerId/.test(allKeys1), 'fixture: customer<->order join key shown');
  ok(/oi\.OrderId\s*=\s*o\.OrderId/.test(allKeys1), 'fixture: orderitem<->order join key shown');

  // 2. No overlapping boxes in the embedded sample.
  {
    const d = S.buildDiagram(S.parseScript(readSample()));
    let overlaps = 0;
    for (let i = 0; i < d.nodes.length; i++) {
      for (let j = i + 1; j < d.nodes.length; j++) {
        const a = d.nodes[i], b = d.nodes[j];
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) overlaps++;
      }
    }
    ok(overlaps === 0, 'embedded sample: no overlapping boxes (' + d.nodes.length + ' nodes)');
  }

  // 3. APPLY edges hang off the correlated table, not always the first table.
  const src4 = readSample();
  const d4 = S.buildDiagram(S.parseScript(src4));
  const apply4 = d4.edges.filter(e => e.kind === 'apply');
  ok(apply4.length >= 2, 'embedded sample: apply edges exist');
  ok(apply4.every(e => e.from === 't:dbo.parts:1'),
    'embedded sample: CROSS/OUTER APPLY correlated to p hangs off Parts, not Suppliers');

  // 4. Apply/subquery boxes are clickable and carry highlight ranges.
  const model2 = S.parseScript(APPLY_SRC);
  const d2 = S.buildDiagram(model2);
  const applyNodes2 = d2.nodes.filter(n => n.kind === 'apply');
  ok(applyNodes2.length === 2 && applyNodes2.every(n => n.highlightable === true),
    'applies fixture: all apply boxes are highlightable');
  ok(applyNodes2.every(n => Array.isArray(n.sqlRanges) && n.sqlRanges.length >= 1),
    'applies fixture: apply boxes have sql ranges');
  ok(S.highlightRanges(model2, applyNodes2[0]).length >= 1,
    'applies fixture: highlightRanges produces ranges for an apply box');
  const d3 = S.buildDiagram(S.parseScript(SUBQ_SRC));
  const subNodes3 = d3.nodes.filter(n => n.kind === 'subquery');
  ok(subNodes3.length >= 3 && subNodes3.every(n => n.highlightable === true),
    'subqueries fixture: subquery/derived boxes are highlightable');

  // 5. Selected columns are tracked per table box.
  const cust1 = nodeByTitle(d1, 'dbo.Customers');
  ok(Array.isArray(cust1.selectedCols) && cust1.selectedCols.indexOf('CompanyName') >= 0,
    'fixture: customers box marks CompanyName as selected');
  const ord1 = nodeByTitle(d1, 'dbo.Orders');
  ok(Array.isArray(ord1.selectedCols) && ord1.selectedCols.indexOf('OrderId') >= 0,
    'fixture: orders box marks OrderId as selected');
  const oi1 = nodeByTitle(d1, 'dbo.OrderItems');
  ok(oi1.selectedCols === null || Array.isArray(oi1.selectedCols),
    'fixture: orderitems box selectedCols is null or an array');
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
  const fixture = fs.readFileSync(path.join(root, 'tools', 'fixtures', 'warehouse-view.sql'), 'utf8');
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

/* ---------- header github link ---------- */
section('github header link');
{
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const i = html.indexOf('id="gh-link"');
  ok(i >= 0, 'index.html contains the #gh-link anchor');
  if (i >= 0) {
    const tag = html.slice(Math.max(0, i - 200), i + 500);
    ok(tag.includes('https://github.com/jheizer/sqlviz'), 'gh-link href points at jheizer/sqlviz');
    ok(tag.includes('target="_blank"'), 'gh-link opens in a new tab');
    ok(tag.includes('<svg'), 'gh-link carries an inline SVG GitHub mark');
    ok(html.indexOf('id="status"') < i, 'gh-link sits after #status, at the far right of the toolbar');
  }
}

/* ---------- no sample dropdown (removed per review 2026-12-18) ---------- */
section('sample dropdown removed');
{
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  ok(!html.includes('sample-select'), 'index.html has no sample dropdown');
  const app = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
  ok(!app.includes('sampleSelect'), 'app.js has no sample dropdown wiring');
  ok(app.includes('S.SAMPLES'), 'app.js still embeds the default sample text');
}

/* ---------- samples folder removed; one hardcoded sample (review 2026-12-18) ---------- */
section('samples folder removed, single hardcoded sample');
{
  ok(!fs.existsSync(path.join(root, 'samples')), 'samples/ folder is gone');
  ok(!fs.existsSync(path.join(root, 'tools', 'gen-samples.js')), 'tools/gen-samples.js is gone');
  ok(!fs.existsSync(path.join(root, 'tools', 'diag.js')), 'tools/diag.js is gone');
  const keys = Object.keys(S.SAMPLES);
  ok(keys.length === 1, 'exactly one embedded sample, got ' + keys.length);
  ok(keys[0] === 'default', 'embedded sample key is "default"');
  const src = readSample();
  ok(src.startsWith('CREATE TABLE'), 'embedded sample starts with the first statement (no header banner)');
  ok(!src.includes('===='), 'embedded sample has no banner header');
  ok(!src.includes('Sample 4'), 'embedded sample has no "Sample 4" header text');
}

/* ---------- tier-1 syntax errors (lexer-level, no grammar knowledge) ---------- */
section('tier-1 syntax errors');
{
  function errs(src) { return S.tokenize(src).errors || []; }
  function msgs(list) { return list.map(e => e.msg).join(' | '); }

  ok(errs('SELECT a, b FROM t WHERE x = (1 + 2)').length === 0, 'clean SQL: zero errors');
  ok(errs("SELECT 'abc FROM t").length === 1 && /Unterminated string/i.test(msgs(errs("SELECT 'abc FROM t"))),
    "unterminated ' string flagged");
  ok(errs("SELECT N'abc").length === 1, "unterminated N' string flagged");
  ok(errs("SELECT 'it''s fine' FROM t").length === 0, "'' escape inside a string is not an error");
  ok(errs("SELECT 'abc''").length === 1, "string ending in an '' escape is still unterminated");
  ok(errs('SELECT "abc FROM t').length === 1 && /quoted identifier/i.test(msgs(errs('SELECT "abc FROM t'))),
    'unterminated " quoted identifier flagged');
  ok(errs('SELECT [abc FROM t').length === 1 && /bracketed/i.test(msgs(errs('SELECT [abc FROM t'))),
    'unterminated [bracketed identifier flagged');
  ok(errs('SELECT 1 /* oops').length === 1 && /comment/i.test(msgs(errs('SELECT 1 /* oops'))),
    'unterminated block comment flagged');
  ok(errs('SELECT 1 -- ) not a paren').length === 0, "parens inside line comments don't count");
  ok(errs("SELECT '(' , ')' FROM t").length === 0, 'parens inside string literals do not count');
  ok(errs('SELECT /* ( */ 1').length === 0, 'parens inside block comments do not count');
  ok(errs('SELECT [(] FROM t').length === 0, 'parens inside bracketed identifiers do not count');
  ok(errs('SELECT (1 + 2 * 3) / 4]').length === 1 && /Unmatched '\]'/.test(msgs(errs('SELECT (1 + 2 * 3) / 4]'))),
    'stray ] flagged');
  ok(errs('SELECT (1').length === 1 && /Unclosed/.test(msgs(errs('SELECT (1'))), "unclosed '(' flagged");
  ok(errs('SELECT 1)').length === 1 && /Unmatched/.test(msgs(errs('SELECT 1)'))), "unmatched ')' flagged");
  {
    const oe = errs('SELECT (1')[0];
    ok(oe && oe.s === 7 && oe.e === 8, 'unclosed ( error points at the paren (s=7), got s=' + (oe && oe.s));
  }
  {
    const multi = errs("SELECT ) , 'oops");
    ok(multi.length === 2, "unmatched ) + unterminated string -> 2 errors, got " + multi.length);
  }
  {
    const e1 = errs("SELECT 'abc\nFROM t")[0];
    ok(e1 && e1.e === 11, "unterminated-string highlight capped at EOL (e=11), got e=" + (e1 && e1.e));
  }
  ok((S.parseScript("SELECT 'abc").errors || []).length === 1, 'parseScript passes lexer errors to the model');
  ok((S.parseScript(readSample()).errors || []).length === 0, 'embedded sample: zero errors (regression guard)');
  ok((S.parseScript(JOIN_SRC).errors || []).length === 0, 'JOIN_SRC fixture: zero errors');
  ok((S.parseScript(APPLY_SRC).errors || []).length === 0, 'APPLY_SRC fixture: zero errors');
  ok((S.parseScript(SUBQ_SRC).errors || []).length === 0, 'SUBQ_SRC fixture: zero errors');
  {
    const fixture = fs.readFileSync(path.join(root, 'tools', 'fixtures', 'warehouse-view.sql'), 'utf8');
    ok((S.parseScript(fixture).errors || []).length === 0, 'warehouse fixture (real-world SQL): zero lexer errors');
  }
  {
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    ok(html.indexOf('id="err-badge"') >= 0, 'index.html has the #err-badge toolbar element');
  }
}

console.log('\n================');
console.log('PASSED: ' + passed + '   FAILED: ' + failed);
process.exit(failed ? 1 : 0);