/* SQL Viz — cursor → table resolver (browser-global, zero deps, no DOM).
 *
 * The REVERSE of the box → SQL direction: when the text caret sits on a
 * table reference in the SQL paste pane, this resolves the identifier under
 * the caret so app.js can light the matching diagram box.
 *
 * tableAtCursor(src, offset) -> { table, alias, col } | null
 *   table: canonical name as it appears in the script ('dbo.Suppliers')
 *   alias: the alias token at the caret ('s'), or null for a direct
 *          table/view/CTE reference
 *   col:   column part of a qualified reference ('s.SupplierId' -> 'SupplierId'),
 *          or null
 *   null when the caret is inside a string/comment, on a keyword or
 *   unrelated identifier, or the token resolves to nothing.
 *
 * Rules (per the feature spec):
 *  1. a table/view/CTE/TVF name present in the script (dbo.X or bare X)
 *  2. an alias bound by FROM/JOIN ... AS a in the enclosing query block
 *  3. alias.column resolves the table via the alias; col = the column
 *  4. strings, comments and non-table keywords/identifiers -> null
 *  5. multiple query blocks: resolve within the block containing the
 *     offset (correlated aliases walk outward to enclosing blocks)
 *
 * Pure functions over parseScript output — tools/test.js exercises the
 * exact code paths the app uses. */
(function (root) {
  'use strict';
  var S = root.SQVIZ || (root.SQVIZ = {});

  function stripBrackets(name) {
    return String(name).replace(/^\[|\]$/g, '');
  }

  /* Every parsed query block that contains the offset, innermost first.
   * Alias lookup walks this chain so correlated references inside a
   * subquery still resolve against the enclosing blocks' FROM aliases. */
  function blockChainAt(model, offset) {
    var out = [];
    function walk(b) {
      if (!b) return;
      if (b.start != null && b.end != null && offset >= b.start && offset <= b.end) out.push(b);
      (b.subqueries || []).forEach(walk);
      (b.unions || []).forEach(walk);
      (b.ctes || []).forEach(function (c) { walk(c.block); });
    }
    (model.queries || []).forEach(walk);
    out.sort(function (x, y) { return (x.end - x.start) - (y.end - y.start); });
    return out;
  }

  /* Script-wide set of known object names: lowercased full name AND lowercased
   * last part -> canonical full name. Built from the CREATE TABLE/VIEW
   * registrations plus every FROM/JOIN/APPLY reference the parser saw
   * (tables, views, CTEs and TVFs alike). */
  function collectScriptTables(model) {
    var tables = {};
    function add(full) {
      if (!full) return;
      var f = String(full);
      var fl = f.toLowerCase();
      if (!tables[fl]) tables[fl] = f;
      var last = fl.split('.').pop();
      if (!tables[last]) tables[last] = f;
    }
    Object.keys(model.columnMap || {}).forEach(function (k) {
      var info = model.columnMap[k];
      if (info && info.name) add(info.name);
    });
    function walk(b) {
      if (!b) return;
      (b.fromItems || []).forEach(function (fi) {
        if (fi.ref && (fi.ref.kind === 'table' || fi.ref.kind === 'tvf')) add(fi.ref.full);
      });
      (b.joins || []).forEach(function (j) {
        if (j.ref && (j.ref.kind === 'table' || j.ref.kind === 'tvf')) add(j.ref.full);
      });
      (b.subqueries || []).forEach(walk);
      (b.unions || []).forEach(walk);
      (b.ctes || []).forEach(function (c) { walk(c.block); });
    }
    (model.queries || []).forEach(walk);
    // cteNames are stored lowercased by the parser — only a fallback for
    // CTEs defined but never referenced in a FROM (walk refs keep the casing)
    (model.cteNames || []).forEach(add);
    return tables;
  }

  function tableAtCursor(src, offset, model) {
    if (typeof src !== 'string' || !src.length) return null;
    if (offset == null || offset < 0 || offset > src.length) return null;
    // reuse an already-parsed model of the SAME text when the caller has one
    var m = (model && model.src === src) ? model : S.parseScript(src);
    var tokens = m.tokens || [];

    /* ---- token under the caret ----
     * Tokens partition the whole source, so containment always finds one;
     * a caret on whitespace resolves the word next to it ("caret right
     * after dbo.Suppliers" still lights Suppliers). */
    var tok = null, tokIdx = -1, i;
    for (i = 0; i < tokens.length; i++) {
      if (tokens[i].s <= offset && offset < tokens[i].e) { tok = tokens[i]; tokIdx = i; break; }
    }
    if (tok && tok.t === 'ws') {
      var left = tokIdx > 0 ? tokens[tokIdx - 1] : null;
      var right = tokens[tokIdx + 1] || null;
      if (left && left.t === 'word' && left.v.toUpperCase() !== 'AS') { tok = left; tokIdx -= 1; }
      else if (right && right.t === 'word') { tok = right; tokIdx += 1; }
      else tok = null;
    }
    if (!tok && offset === src.length && tokens.length) {
      var lt = tokens[tokens.length - 1]; // caret at very end of script
      if (lt.t === 'word') { tok = lt; tokIdx = tokens.length - 1; }
    }
    if (!tok) return null;
    // caret on a '.' operator: resolve through the word to its left
    if (tok.t === 'punct' && tok.v === '.' && tokIdx > 0 && tokens[tokIdx - 1].t === 'word') {
      tok = tokens[tokIdx - 1];
      tokIdx -= 1;
    }
    // strings, comments, numbers and other punctuation -> null
    if (tok.t !== 'word') return null;

    /* ---- dotted chain around the token (whitespace stops the walk) ---- */
    var parts = [stripBrackets(tok.v)];
    var k = tokIdx + 1;
    while (tokens[k] && tokens[k].v === '.' && tokens[k + 1] && tokens[k + 1].t === 'word') {
      parts.push(stripBrackets(tokens[k + 1].v));
      k += 2;
    }
    var b2 = tokIdx - 1;
    while (b2 >= 1 && tokens[b2].v === '.' && tokens[b2 - 1] && tokens[b2 - 1].t === 'word') {
      parts.unshift(stripBrackets(tokens[b2 - 1].v));
      b2 -= 2;
    }

    /* ---- resolution context ---- */
    var chain = blockChainAt(m, offset);          // innermost block first
    var tables = collectScriptTables(m);         // lowercased name -> canonical
    var lo = parts.map(function (p) { return p.toLowerCase(); });

    function aliasInfo(name) {
      for (var ci = 0; ci < chain.length; ci++) {
        var info = chain[ci].aliases ? chain[ci].aliases[name] : null;
        if (info) return info;
      }
      return null;
    }
    // derived-table / apply-subquery aliases bind sentinel names ('(subquery)',
    // '(apply)') that are not diagram table boxes — treat them as unresolved
    function realTable(info) {
      return (info && info.name && info.name.charAt(0) !== '(') ? info.name : null;
    }

    if (parts.length === 1) {
      var p0 = lo[0];
      if (tables[p0]) return { table: tables[p0], alias: null, col: null };   // rule 1
      var rt = realTable(aliasInfo(p0));
      if (rt) return { table: rt, alias: parts[0], col: null };               // rule 2
      return null;                                                            // rule 4
    }

    // qualifier.column (rule 3) or schema-qualified table[.column]
    var info2 = aliasInfo(lo[0]);
    var rt2 = realTable(info2);
    if (rt2) return { table: rt2, alias: parts[0], col: parts.slice(1).join('.') };
    var full2 = lo[0] + '.' + lo[1];
    if (tables[full2]) {
      return { table: tables[full2], alias: null,
               col: parts.length > 2 ? parts.slice(2).join('.') : null };
    }
    // unaliased table-qualified column: Customers.OrderId
    if (tables[lo[1]] && tables[lo[1]].toLowerCase().split('.').pop() === lo[0]) {
      return { table: tables[lo[1]], alias: null, col: parts[1] };
    }
    return null;
  }

  /* Map a resolved { table, alias } to a diagram node: alias match wins
   * (disambiguates self-joins), then exact title, then last title part.
   * Pure — app.js feeds it state.diagram. */
  function nodeForTable(diagram, resolved) {
    if (!diagram || !resolved || !resolved.table) return null;
    var nodes = diagram.nodes || [];
    var tl = String(resolved.table).toLowerCase();
    var lastPart = tl.split('.').pop();
    var al = resolved.alias ? String(resolved.alias).toLowerCase() : null;
    function titleMatches(n) {
      var t = String(n.title || '').toLowerCase();
      return t === tl || t.split('.').pop() === lastPart;
    }
    var i;
    if (al) {
      for (i = 0; i < nodes.length; i++) {
        if (nodes[i].alias && String(nodes[i].alias).toLowerCase() === al && titleMatches(nodes[i])) {
          return nodes[i];
        }
      }
    }
    for (i = 0; i < nodes.length; i++) {
      if (String(nodes[i].title).toLowerCase() === tl) return nodes[i];
    }
    for (i = 0; i < nodes.length; i++) {
      if (titleMatches(nodes[i])) return nodes[i];
    }
    return null;
  }

  S.tableAtCursor = tableAtCursor;
  S.nodeForTable = nodeForTable;
})(typeof globalThis !== 'undefined' ? globalThis : window);