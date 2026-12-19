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
load('js/highlight.js'); // syntax coloring: pure range/span functions (no DOM)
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
  // (DDL column registration is covered by the column-anchors section fixture)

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
  const d = S.buildDiagram(model);
  ok(d.nodes.some(n => n.kind === 'apply'), 'apply boxes present');
  ok(d.nodes.some(n => n.kind === 'subquery'), 'subquery boxes present');
  ok(d.edges.some(e => e.kind === 'join'), 'join edges present');
  ok(d.nodes.some(n => n.title === 'dbo.vActiveParts'), 'view box present');
  const viewNode = d.nodes.find(n => n.title === 'dbo.vActiveParts');
  ok(viewNode && (!viewNode.cols || viewNode.cols.length === 0),
    'view box has no registered columns (sample carries no view DDL)');
}

/* ---------- syntax highlighting: tokenizer kinds + overlay spans ---------- */
section('syntax highlighting (tokenizer kinds)');
{
  const KNOWN_KINDS = ['keyword', 'string', 'quoted_identifier', 'bracketed_identifier',
    'line_comment', 'block_comment', 'number', 'operator', 'identifier', 'whitespace'];
  const kindsOf = src => S.tokenize(src).map(t => t.kind);

  ok(kindsOf('SELECT')[0] === 'keyword', 'SELECT classified keyword (upper case)');
  ok(kindsOf('select')[0] === 'keyword', 'select classified keyword (lower case)');
  ok(kindsOf('SeLeCt')[0] === 'keyword', 'SeLeCt classified keyword (mixed case)');

  const cardKws = ['SELECT', 'FROM', 'WHERE', 'JOIN', 'ON', 'GROUP', 'ORDER', 'CREATE',
    'VIEW', 'AS', 'DECLARE', 'INSERT', 'UPDATE', 'DELETE'];
  const kwToks = S.tokenize(cardKws.join(' ')).filter(t => t.t !== 'ws');
  ok(kwToks.length === cardKws.length && kwToks.every(t => t.kind === 'keyword'),
    'all card-listed keywords classify as keywords (incl. DECLARE)');
  const lowerToks = S.tokenize(cardKws.join(' ').toLowerCase()).filter(t => t.t !== 'ws');
  ok(lowerToks.every(t => t.kind === 'keyword'), 'keyword classification is case-insensitive');

  const escStr = S.tokenize("SELECT 'it''s ok' FROM t").filter(t => t.t === 'string');
  ok(escStr.length === 1 && escStr[0].kind === 'string' && escStr[0].v === "'it''s ok'",
    "string with '' escape is ONE string token, kind=string");
  ok(S.tokenize("N'unicode'")[0].kind === 'string', "N'...' classified string");
  ok(S.tokenize('-- hi')[0].kind === 'line_comment', 'line comment classified line_comment');
  ok(S.tokenize('/* hi */')[0].kind === 'block_comment', 'block comment classified block_comment');
  const ub = S.tokenize('/* oops');
  ok(ub[0].kind === 'block_comment' && ub.errors.length === 1 &&
    ub.errors[0].msg === 'Unterminated block comment',
    'unterminated block comment: kind set AND tier-1 error intact');

  ok(S.tokenize('42')[0].kind === 'number', 'integer 42 classified number');
  ok(S.tokenize('3.14')[0].kind === 'number', 'decimal 3.14 classified number');
  ok(S.tokenize('0x1F')[0].kind === 'number', 'hex 0x1F classified number');

  const qi = S.tokenize('"odd name"')[0];
  ok(qi.kind === 'quoted_identifier' && qi.quoted === true,
    'quoted identifier classified quoted_identifier');
  const bi = S.tokenize('[odd name]')[0];
  ok(bi.kind === 'bracketed_identifier' && bi.bracketed === true,
    'bracketed identifier classified bracketed_identifier');
  ok(S.tokenize('dbo')[0].kind === 'identifier', 'plain identifier classified identifier');
  ok(S.tokenize(',')[0].kind === 'operator', 'punctuation classified operator');
  ok(S.tokenize('>=')[0].kind === 'operator', 'two-char operator classified operator');
  ok(S.tokenize(' \t ')[0].kind === 'whitespace', 'whitespace classified whitespace');

  // additive-classification guards: known kinds everywhere, stream untouched
  const samp = readSample();
  const sampToks = S.tokenize(samp);
  ok(sampToks.every(t => KNOWN_KINDS.indexOf(t.kind) >= 0),
    'every sample token carries a known kind');
  let contiguous = sampToks.length > 0 && sampToks[0].s === 0;
  for (let i = 1; i < sampToks.length; i++) {
    if (sampToks[i].s !== sampToks[i - 1].e) contiguous = false;
  }
  ok(contiguous && sampToks[sampToks.length - 1].e === samp.length,
    'token stream still covers the source contiguously (classification is additive)');
  ok(S.significant(sampToks).every(t => t.kind), 'significant() tokens keep their kind');

  const ue = S.tokenize("SELECT 'abc");
  ok(JSON.stringify(ue.errors) === JSON.stringify([{ s: 7, e: 11, msg: 'Unterminated string literal' }]),
    'unterminated-string error shape unchanged {s,e,msg}');

  const mTok = S.parseScript(samp);
  ok(mTok.tokens && mTok.tokens.length === sampToks.length,
    'parseScript exposes raw tokens (incl. comments) for the overlay');
}

section('syntax highlighting (overlay ranges + spans)');
{
  const src = "SELECT name, 'x' AS lbl -- note\nFROM dbo.T";
  const ranges = S.syntaxRangesOf(src);

  const kw = ranges.find(r => r.cls === 'tk-keyword' && src.slice(r.s, r.e) === 'SELECT');
  ok(kw && kw.s === 0 && kw.e === 6, 'keyword range covers SELECT at exact offsets');
  ok(ranges.some(r => r.cls === 'tk-string' && src.slice(r.s, r.e) === "'x'"),
    'string range covers the literal');
  ok(ranges.some(r => r.cls === 'tk-comment' && src.slice(r.s, r.e) === '-- note'),
    'comment range covers the line comment');
  ok(ranges.length > 0 && ranges.every(r => r.cls.indexOf('tk-') === 0),
    'syntax ranges only ever carry tk-* classes (never err)');
  let sorted = true;
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].s < ranges[i - 1].e) sorted = false;
  }
  ok(sorted && ranges[0].s >= 0 && ranges[ranges.length - 1].e <= src.length,
    'syntax ranges sorted, non-overlapping, in bounds');

  // overlap priority: err > gold > syntax
  const err = [{ s: 0, e: 6, cls: 'err', title: 'boom' }];
  const mergedErr = S.mergeRanges([], err, ranges);
  const errSeg = mergedErr.find(r => r.cls === 'err');
  ok(errSeg && errSeg.s === 0 && errSeg.e === 6 && errSeg.title === 'boom',
    'error range wins over syntax inside its span');
  ok(mergedErr.some(r => r.cls === 'tk-string'), 'syntax survives outside the error span');
  const fIdx = src.indexOf('FROM');
  const mergedGold = S.mergeRanges([{ s: fIdx, e: fIdx + 4, cls: 'hl' }], [], ranges);
  const goldSeg = mergedGold.find(r => r.s <= fIdx && r.e >= fIdx + 4);
  ok(goldSeg && goldSeg.cls === 'hl', 'gold range wins over syntax (selection stays a <mark>)');

  // cls-less legacy gold ranges (currentGoldRanges shape: {s, e} only) must
  // not throw, must paint as <mark>, and must outrank syntax on overlap
  const mergedBare = S.mergeRanges([{ s: 0, e: 6 }], [], ranges);
  ok(mergedBare.some(r => r.cls === 'hl' && r.s === 0 && r.e === 6),
    'cls-less gold range normalized to hl (outranks syntax)');
  ok(S.paintHighlight(src, mergedBare).includes('<mark>SELECT</mark>'),
    'cls-less gold paints as <mark> without throwing');

  // painted HTML: spans for syntax, marks reserved for err/gold
  const html = S.paintHighlight(src, ranges);
  ok(html.includes('<span class="tk-keyword">SELECT</span>'), 'keyword span rendered');
  ok(html.includes('<span class="tk-comment">-- note</span>'), 'comment span rendered');
  ok(html.includes('<span class="tk-string">'), 'string span rendered');
  ok(!html.includes('<mark'), 'no marks when only syntax ranges are painted');
  ok(html.includes('name') && !html.includes('tk-identifier'),
    'uncolored categories stay plain text (identifiers never get a span)');

  // byte-identical legacy outputs (gold + err only, no syntax)
  ok(S.paintHighlight('FROM t', [{ s: 0, e: 4, cls: 'hl' }]) === '<mark>FROM</mark> t',
    'gold mark HTML byte-identical to legacy paintHighlight');
  const badX = S.tokenize("SELECT 'x");
  const xErr = badX.errors.map(er => ({ s: er.s, e: er.e, cls: 'err', title: 'line 1: Unterminated string literal' }));
  ok(S.paintHighlight("SELECT 'x", xErr) ===
    'SELECT <mark class="err" title="line 1: Unterminated string literal">\'x</mark>',
    'error mark HTML byte-identical to legacy paintHighlight');
  ok(S.esc('<a & "b">') === '&lt;a &amp; &quot;b&quot;&gt;', 'esc() unchanged (&, <, >, ")');

  // error marks coexist with coloring on a broken script
  const badSrc = "SELECT 'unterminated";
  const badToks = S.tokenize(badSrc);
  const badErr = badToks.errors.map(er => ({ s: er.s, e: er.e, cls: 'err', title: 'x' }));
  const badHtml = S.paintHighlight(badSrc, S.mergeRanges([], badErr, S.syntaxRanges(badToks)));
  ok(badHtml.includes('<mark class="err"'), 'error mark still present alongside coloring');
  ok(badHtml.includes('<span class="tk-keyword">SELECT</span>'),
    'keyword colored next to the error mark');
  ok(!badHtml.includes('tk-string'), 'unterminated string stays an error mark, not a string span');

  // end-to-end on the embedded sample
  const sampHtml = S.paintHighlight(readSample(), S.syntaxRangesOf(readSample()));
  ok(/<span class="tk-keyword">SELECT/.test(sampHtml), 'sample: keyword spans rendered');
  ok(/<span class="tk-comment">--/.test(sampHtml), 'sample: comment spans rendered');
  ok(/<span class="tk-string">'/.test(sampHtml), 'sample: string spans rendered');
  ok(/<span class="tk-number">/.test(sampHtml), 'sample: number spans rendered');
  ok(!sampHtml.includes('mark class="err"'), 'sample: zero error marks alongside coloring');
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
  const firstSql = src.split('\n').find(l => l.trim() && !l.trim().startsWith('--'));
  ok(firstSql && firstSql.trim().startsWith('SELECT'),
    'embedded sample starts with the first statement (no header banner)');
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

/* ---------- edge routing: children fan out under the driver, diagonal spokes ---------- */
section('edge routing (fan-out, no crossings)');
{
  // segments a route is made of, for the pierce audit
  function routeSegs(rt) {
    if (rt.kind === 'fan') return [[rt.x1, rt.y1, rt.x2, rt.y2]];
    return [
      [rt.x1, rt.y1, rt.x1, rt.midY],
      [rt.x1, rt.midY, rt.x2, rt.midY],
      [rt.x2, rt.midY, rt.x2, rt.y2]
    ];
  }

  function audit(src, label, minRouted) {
    var d = S.buildDiagram(S.parseScript(src));
    var routes = S.edgeRoutes(d.nodes, d.edges);
    var routed = [];
    d.edges.forEach(function (e, i) { if (routes[i]) routed.push({ e: e, rt: routes[i] }); });
    ok(routed.length >= minRouted, label + ': ' + routed.length + ' routed edges (want >= ' + minRouted + ')');
    var problems = [];
    // per driver: bottom ports distinct AND ordered by child-x, so spokes never cross
    var byDriver = {};
    routed.forEach(function (r) {
      (byDriver[r.rt.drv.id] || (byDriver[r.rt.drv.id] = [])).push(r);
    });
    Object.keys(byDriver).forEach(function (k) {
      var g = byDriver[k];
      var ports = g.map(function (r) { return r.rt.x1; });
      if (new Set(ports).size !== ports.length) problems.push('shared bottom port in driver ' + k);
      var byPort = g.slice().sort(function (p, q) { return p.rt.x1 - q.rt.x1; });
      var byChild = g.slice().sort(function (p, q) {
        return (p.rt.child.x + p.rt.child.w / 2) - (q.rt.child.x + q.rt.child.w / 2);
      });
      for (var i = 0; i < g.length; i++) {
        if (byPort[i].rt.child.id !== byChild[i].rt.child.id) { problems.push('fan crossing in driver ' + k); break; }
      }
    });
    // no routed segment may pierce a box other than its own endpoints
    routed.forEach(function (r) {
      routeSegs(r.rt).forEach(function (sg) {
        d.nodes.forEach(function (n) {
          if (n === r.rt.drv || n === r.rt.child) return;
          if (S.segHitsBox(sg[0], sg[1], sg[2], sg[3], n, 2)) {
            problems.push((r.e.label || '?') + ' pierces ' + n.title);
          }
        });
      });
    });
    ok(problems.length === 0,
      label + ': routing clean' + (problems.length ? ' — ' + JSON.stringify(problems) : ''));
    return { d: d, routes: routes, routed: routed };
  }

  var samp = audit(readSample(), 'embedded sample', 4);
  var joinRouted = samp.d.edges.some(function (e, i) { return e.kind === 'join' && samp.routes[i]; });
  ok(!joinRouted, 'join edges are not fan-routed (stay straight)');
  var fans = samp.routed.filter(function (r) { return r.rt.kind === 'fan'; });
  var elbows = samp.routed.filter(function (r) { return r.rt.kind === 'elbow'; });
  ok(fans.length === 4, 'sample: all 4 applies/subqueries fan out as diagonals (got ' + fans.length + ')');
  ok(elbows.length === 0, 'sample: clear band needs no elbows (got ' + elbows.length + ')');
  var f0 = fans[0].rt;
  ok(f0.x1 >= f0.drv.x && f0.x1 <= f0.drv.x + f0.drv.w, 'fan port sits on the driver bottom');
  ok(f0.y1 === f0.drv.y + f0.drv.h, 'fan leaves the driver bottom edge');
  ok(f0.y2 === f0.child.y, 'fan enters the child top edge');
  ok(f0.x2 === f0.child.x + f0.child.w / 2, 'fan lands on the child top centre');
  // the children themselves must be fanned out in one spread row, not a single file
  var kids = [];
  samp.routed.forEach(function (r) { if (kids.indexOf(r.rt.child) < 0) kids.push(r.rt.child); });
  ok(kids.every(function (k) { return k.y === kids[0].y; }), 'sample: children fan in one row (same y)');
  var byX = kids.slice().sort(function (a, b) { return a.x - b.x; });
  var noOv = true;
  for (var i = 0; i < byX.length - 1; i++) {
    if (byX[i].x + byX[i].w > byX[i + 1].x) noOv = false;
  }
  ok(noOv, 'sample: fanned children do not overlap');
  ok(byX[byX.length - 1].x - byX[0].x > 600,
    'sample: children spread wide (span ' + (byX[byX.length - 1].x - byX[0].x) + 'px), not in a line');
  audit(APPLY_SRC, 'applies fixture', 2);
  audit(SUBQ_SRC, 'subqueries fixture', 0);
  audit(JOIN_SRC, 'joins fixture', 0);
}

/* ---------- column-accurate join anchors (attach at the matched field row) ---------- */
section('column-accurate join anchors');
{
  const COL_SRC = [
    'CREATE TABLE dbo.Customers (CustomerId INT, CompanyName NVARCHAR(200), Country NVARCHAR(50));',
    'CREATE TABLE dbo.Orders (OrderId INT, CustomerId INT, OrderDate DATE, Status NVARCHAR(20));',
    'SELECT c.CompanyName, o.OrderId',
    'FROM dbo.Customers c',
    'INNER JOIN dbo.Orders o ON o.CustomerId = c.CustomerId;'
  ].join('\n');
  const dJ = S.buildDiagram(S.parseScript(COL_SRC));
  const cj = nodeByTitle(dJ, 'dbo.Customers');
  const oj = nodeByTitle(dJ, 'dbo.Orders');
  ok(cj && oj && cj.cols && cj.cols.length === 3 && oj.cols && oj.cols.length === 4,
    'DDL columns reach the diagram nodes');
  ok(cj.cols[0].name === 'CustomerId' && /INT/i.test(cj.cols[0].type), 'CustomerId typed INT');
  ok(cj.cols[2].type === 'NVARCHAR(50)', 'Country typed NVARCHAR(50)');
  const eCO = dJ.edges.find(e => e.kind === 'join' && e.from === cj.id && e.to === oj.id);
  ok(eCO && eCO.fromCol === 'CustomerId' && eCO.toCol === 'CustomerId',
    'join edge records matched column names, got ' + JSON.stringify(eCO && [eCO.fromCol, eCO.toCol]));
  const rCust = S.rowY(cj, 'CustomerId');
  const anch = S.joinAnchor(cj, oj, 'CustomerId', 'CustomerId');
  ok(rCust != null && anch[1] === rCust,
    'anchor attaches at CustomerId row center, got y=' + anch[1] + ' want ' + rCust);
  ok(rCust !== cj.y + cj.h / 2, 'row center differs from box center (sanity)');
  ok(S.rowY(cj, 'CompanyName') === rCust + 22, 'successive column rows are 22px apart');
  ok(S.rowY(oj, 'CustomerId') === S.rowY(oj, 'OrderId') + 22, 'Orders CustomerId is row 2');
  const anchFall = S.joinAnchor(cj, oj, 'Nope', 'Nope');
  ok(anchFall[1] === cj.y + cj.h / 2 && anchFall[3] === oj.y + oj.h / 2,
    'unknown columns fall back to box centers');
  // no DDL in scope: a box showing only selectedCols still resolves rows
  const dS = S.buildDiagram(S.parseScript(readSample()));
  const sup = nodeByTitle(dS, 'dbo.Suppliers');
  ok(sup && S.rowY(sup, 'SupplierId') != null,
    'selectedCols-only box resolves row for SupplierId');
  // CREATE VIEW column registration (the sample no longer carries view DDL)
  const VIEW_SRC = [
    "CREATE VIEW dbo.vBigOrders AS SELECT OrderId, CustomerId FROM dbo.Orders WHERE Status = 'BIG';",
    'SELECT v.OrderId FROM dbo.vBigOrders AS v;'
  ].join('\n');
  const mV = S.parseScript(VIEW_SRC);
  ok(mV.columnMap['dbo.vbigorders'] && mV.columnMap['dbo.vbigorders'].cols.length === 2,
    'CREATE VIEW registers columns');
}

/* ---------- collapse-to-header on large diagrams (>= COLLAPSE_THRESHOLD) ---------- */
section('collapse-to-header (large diagrams)');
{
  const wideSrc = fs.readFileSync(path.join(root, 'tools', 'fixtures', 'wide-schema.sql'), 'utf8');

  // segment-vs-rect intersection (Liang-Barsky clipping); pad shrinks the
  // rect so anchors sitting exactly on a box border don't count as pierces
  function segHitsRect(x1, y1, x2, y2, r, pad) {
    const xmin = r.x + pad, ymin = r.y + pad, xmax = r.x + r.w - pad, ymax = r.y + r.h - pad;
    if (xmax <= xmin || ymax <= ymin) return false;
    const dx = x2 - x1, dy = y2 - y1;
    const p = [-dx, dx, -dy, dy], q = [x1 - xmin, xmax - x1, y1 - ymin, ymax - y1];
    let t0 = 0, t1 = 1;
    for (let i = 0; i < 4; i++) {
      if (p[i] === 0) { if (q[i] < 0) return false; continue; }
      const t = q[i] / p[i];
      if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
      else { if (t < t0) return false; if (t < t1) t1 = t; }
    }
    return t0 <= t1;
  }
  function overlaps(a, b) {
    return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  }
  function overlapCount(nodes) {
    let n = 0;
    for (let i = 0; i < nodes.length; i++)
      for (let j = i + 1; j < nodes.length; j++)
        if (overlaps(nodes[i], nodes[j])) n++;
    return n;
  }
  function pierceCount(diagram) {
    const anchors = S.computeEdgeAnchors(diagram);
    let n = 0;
    anchors.forEach((anch, i) => {
      if (!anch) return;
      const e = diagram.edges[i];
      diagram.nodes.forEach(nd => {
        if (nd.id === e.from || nd.id === e.to) return; // anchors sit on endpoint borders
        if (segHitsRect(anch.x1, anch.y1, anch.x2, anch.y2, nd, 2)) n++;
      });
    });
    return n;
  }

  // threshold constant
  ok(S.COLLAPSE_THRESHOLD === 20, 'COLLAPSE_THRESHOLD defaults to 20, got ' + S.COLLAPSE_THRESHOLD);

  // (1) collapse engages at the threshold
  ok((S.parseScript(wideSrc).errors || []).length === 0, 'wide-schema fixture: zero lexer errors');
  const wide = S.buildDiagram(S.parseScript(wideSrc));
  const wideTables = wide.nodes.filter(S.isTableBox);
  ok(wide.tableBoxCount === 22, 'wide fixture has 22 table boxes, got ' + wide.tableBoxCount);
  ok(wide.collapsed === true, 'wide diagram (>= 20 tables) collapses to header-only');
  ok(wideTables.every(n => n.collapsed), 'every table box is collapsed');
  ok(wideTables.every(n => n.h === 34), 'collapsed boxes are header-height only (34px), got ' +
    [...new Set(wideTables.map(n => n.h))].join(','));
  ok(wideTables.every(n => Array.isArray(n.cols) && n.cols.length >= 2),
    'collapsed boxes keep their column data (schema intact, just not rendered)');

  // (2) no box overlaps in the collapsed diagram
  ok(overlapCount(wide.nodes) === 0, 'collapsed diagram: no overlapping boxes (' + wide.nodes.length + ' nodes)');

  // (3) edges route without piercing; anchors on borders; nothing collinear
  ok(wide.edges.length === 20, 'wide fixture has 20 join edges, got ' + wide.edges.length);
  const wideAnchors = S.computeEdgeAnchors(wide);
  ok(wideAnchors.every(a => a), 'every wide-fixture edge resolves anchors (no missing endpoint boxes)');
  ok(pierceCount(wide) === 0, 'collapsed diagram: no edge pierces a third-party box (' + pierceCount(wide) + ' piercings)');
  let offBorder = 0;
  wideAnchors.forEach((anch, i) => {
    if (!anch) return;
    const e = wide.edges[i];
    const A = wide.nodes.find(n => n.id === e.from), B = wide.nodes.find(n => n.id === e.to);
    const onRect = (n, x, y) => x >= n.x - 0.01 && x <= n.x + n.w + 0.01 && y >= n.y - 0.01 && y <= n.y + n.h + 0.01;
    if (!onRect(A, anch.x1, anch.y1) || !onRect(B, anch.x2, anch.y2)) offBorder++;
  });
  ok(offBorder === 0, 'collapsed anchors sit on endpoint box borders (' + offBorder + ' off)');
  const anchorTuples = new Set(wideAnchors.map(a => a && [a.x1, a.y1, a.x2, a.y2].join(',')));
  ok(anchorTuples.size === wideAnchors.filter(Boolean).length,
    'no collinear/stacked edges: all anchor lines distinct (' + anchorTuples.size + '/' + wideAnchors.length + ')');

  // boundary behaviour: just under / exactly at / just over the threshold
  function chainSql(n) {
    const L = [], al = 'abcdefghijklmnopqrstuvwxyz';
    for (let i = 1; i <= n; i++)
      L.push('CREATE TABLE dbo.T' + String(i).padStart(2, '0') + ' (Id INT NOT NULL' + (i > 1 ? ', PrevId INT' : '') + ');');
    L.push('SELECT ' + al.slice(0, n).split('').map(a => a + '.Id').join(', '));
    L.push('FROM dbo.T01 AS ' + al[0]);
    for (let i = 2; i <= n; i++)
      L.push('INNER JOIN dbo.T' + String(i).padStart(2, '0') + ' AS ' + al[i - 1] + ' ON ' + al[i - 1] + '.PrevId = ' + al[i - 2] + '.Id');
    L.push(';');
    return L.join('\n');
  }
  const d19 = S.buildDiagram(S.parseScript(chainSql(19)));
  ok(d19.collapsed === false && d19.tableBoxCount === 19, '19 tables: no collapse (below threshold)');
  ok(d19.nodes.filter(S.isTableBox).every(n => n.h > 34 && !n.collapsed), '19-table diagram keeps full column boxes');
  ok(overlapCount(d19.nodes) === 0, '19-table diagram: no overlaps');
  const d20 = S.buildDiagram(S.parseScript(chainSql(20)));
  ok(d20.collapsed === true && d20.tableBoxCount === 20, '20 tables: collapse engages (at threshold)');
  ok(d20.nodes.filter(S.isTableBox).every(n => n.collapsed && n.h === 34), '20-table diagram: all boxes header-only');
  ok(overlapCount(d20.nodes) === 0, '20-table diagram: no overlaps');
  const d21 = S.buildDiagram(S.parseScript(chainSql(21)));
  ok(d21.collapsed === true && d21.nodes.filter(S.isTableBox).every(n => n.collapsed), '21 tables: collapse engages');
  ok(overlapCount(d21.nodes) === 0, '21-table diagram: no overlaps');

  // (4) default sample (7 nodes, under threshold): unchanged full-column rendering
  const samp = S.buildDiagram(S.parseScript(readSample()));
  ok(samp.collapsed === false, 'default sample (under threshold) does not collapse');
  ok(samp.nodes.length === 7, 'default sample still has 7 nodes, got ' + samp.nodes.length);
  const sampTables = samp.nodes.filter(S.isTableBox);
  ok(sampTables.length === 3 && sampTables.every(n => !n.collapsed && n.h > 34),
    'sample table boxes render full columns (not collapsed)');
  ok(overlapCount(samp.nodes) === 0, 'default sample: no overlapping boxes');
  ok(S.computeEdgeAnchors(samp).every(a => a), 'sample: every edge resolves anchors');
}

console.log('\n================');
console.log('PASSED: ' + passed + '   FAILED: ' + failed);
process.exit(failed ? 1 : 0);
