/* SQL Viz — pragmatic T-SQL parser.
 *
 * Scope (deliberately small, never crashes):
 *  - CREATE TABLE  -> column name/type map (for box column lists)
 *  - CREATE VIEW   -> view registration + columns from select aliases
 *  - SELECT query blocks: select list, FROM items (tables, derived tables,
 *    TVF calls), JOINs (+ON/USING), CROSS/OUTER APPLY, WHERE (split into
 *    AND/OR segments), GROUP/ORDER/HAVING ranges, top-level UNION blocks,
 *    subqueries (in select list, WHERE, derived tables).
 *  - Everything else (INSERT/UPDATE/DECLARE/...) is skipped gracefully.
 *
 * All recorded ranges are absolute offsets into the original source text so
 * the highlighter can mark them inside the SQL pane.
 */
(function (root) {
  'use strict';

  var S = root.SQVIZ;

  var CLAUSE_STOP = ['WHERE', 'GROUP', 'ORDER', 'HAVING', 'OPTION', 'FOR',
    'UNION', 'EXCEPT', 'INTERSECT', 'FOR'];
  var JOIN_WORDS = ['JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER'];
  var NON_ALIAS = ['WHERE', 'GROUP', 'ORDER', 'HAVING', 'OPTION', 'JOIN', 'INNER',
    'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER', 'ON', 'AS', 'UNION', 'EXCEPT',
    'INTERSECT', 'APPLY', 'FOR', 'WITH', 'VALUES', 'USING', 'AND', 'OR', 'NOT',
    'SELECT', 'FROM', 'GO', 'WHEN', 'THEN', 'ELSE', 'END', 'IN', 'EXISTS',
    'ALL', 'ANY', 'DESC', 'ASC'];

  function up(t) { return (t.v || '').toUpperCase(); }
  function isKw(t, word) { return t && t.t === 'word' && !t.quoted && !t.bracketed && up(t) === word; }
  function isAnyKw(t, words) { return t && t.t === 'word' && !t.quoted && !t.bracketed && words.indexOf(up(t)) >= 0; }

  // find index of matching close paren for '(' at index i
  function matchParen(toks, i) {
    var depth = 0;
    for (var k = i; k < toks.length; k++) {
      if (toks[k].v === '(') depth++;
      else if (toks[k].v === ')') { depth--; if (depth === 0) return k; }
    }
    return -1;
  }

  // split token slice on top-level commas; returns [{start,end}] indices into toks
  function splitTopLevelCommas(toks, from, to) {
    var parts = [];
    var depth = 0;
    var start = from;
    for (var i = from; i < to; i++) {
      var v = toks[i].v;
      if (v === '(') depth++;
      else if (v === ')') depth--;
      else if (v === ',' && depth === 0) {
        parts.push({ start: start, end: i });
        start = i + 1;
      }
    }
    if (start < to) parts.push({ start: start, end: to });
    return parts;
  }

  function stripBrackets(name) {
    return name.replace(/^\[|\]$/g, '');
  }

  // "NVARCHAR ( 50 )" -> "NVARCHAR(50)"
  function normType(s) {
    return String(s)
      .replace(/\s*\(\s*/g, '(')
      .replace(/\s*\)\s*/g, ')')
      .replace(/\s*,\s*/g, ',')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // "dbo.Orders" -> {schema:'dbo', name:'Orders', full:'dbo.Orders', last:'Orders'}
  function parseQualifiedName(toks, i) {
    if (!toks[i] || toks[i].t !== 'word') return null;
    var parts = [stripBrackets(toks[i].v)];
    var j = i + 1;
    while (toks[j] && toks[j].v === '.' && toks[j + 1] && toks[j + 1].t === 'word') {
      parts.push(stripBrackets(toks[j + 1].v));
      j += 2;
    }
    return { parts: parts, full: parts.join('.'), last: parts[parts.length - 1], end: j - 1 };
  }

  /* ---------------- CREATE TABLE ---------------- */

  var CONSTRAINT_KWS = ['NOT', 'NULL', 'PRIMARY', 'UNIQUE', 'DEFAULT', 'CONSTRAINT',
    'CHECK', 'REFERENCES', 'COLLATE', 'ON', 'IDENTITY', 'GENERATED', 'HIDDEN',
    'MASKED', 'WITH', 'GO'];

  function parseCreateTable(toks, columnMap) {
    // toks[0]=CREATE toks[1]=TABLE, then name, then '(' ... ')'
    var nameTok = parseQualifiedName(toks, 2);
    if (!nameTok) return null;
    var open = -1;
    for (var i = 2; i < toks.length; i++) {
      if (toks[i].v === '(') { open = i; break; }
    }
    if (open < 0) return null;
    var close = matchParen(toks, open);
    if (close < 0) return null;

    var cols = [];
    var parts = splitTopLevelCommas(toks, open + 1, close);
    parts.forEach(function (p) {
      var seg = toks.slice(p.start, p.end);
      if (!seg.length) return;
      if (isAnyKw(seg[0], ['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'FOREIGN', 'CHECK', 'INDEX'])) return;
      var colName = stripBrackets(seg[0].v);
      // type = tokens until a constraint keyword or end
      var typeParts = [];
      for (var k = 1; k < seg.length; k++) {
        if (isAnyKw(seg[k], CONSTRAINT_KWS) && typeParts.length >= 0 &&
            !(typeParts.length === 0 && isAnyKw(seg[k], ['NULL', 'NOT']))) {
          // allow "NOT NULL"/"NULL" only as constraint; a type never starts with them
          break;
        }
        typeParts.push(seg[k].v);
      }
      var type = normType(typeParts.join(' '));
      cols.push({ name: colName, type: type || '' });
    });
    columnMap[nameTok.full.toLowerCase()] = {
      name: nameTok.full, kind: 'table', cols: cols
    };
    // also index by bare last name
    if (!columnMap[nameTok.last.toLowerCase()]) {
      columnMap[nameTok.last.toLowerCase()] = columnMap[nameTok.full.toLowerCase()];
    }
    return nameTok.full;
  }

  /* ---------------- query block parsing ---------------- */

  function parseQueryBlock(toks, columnMap, cteNames, src) {
    // toks: significant tokens of one statement, starting at SELECT (or WITH)
    var block = {
      start: toks.length ? toks[0].s : 0,
      end: toks.length ? toks[toks.length - 1].e : 0,
      selectItems: [], fromItems: [], joins: [], whereSegments: [],
      subqueries: [], unions: [], groupByRange: null, orderByRange: null,
      havingRange: null, aliases: {}, ctes: [], depth: 0
    };

    var i = 0;
    // WITH cte1 AS (...), cte2 AS (...)
    if (isKw(toks[0], 'WITH')) {
      i = 1;
      while (i < toks.length) {
        var cteName = toks[i] && toks[i].t === 'word' ? stripBrackets(toks[i].v) : null;
        if (!ctenantOk(cteName)) break;
        var asIdx = i + 1;
        if (!isKw(toks[asIdx], 'AS')) break;
        var op = asIdx + 1;
        if (!toks[op] || toks[op].v !== '(') break;
        var cl = matchParen(toks, op);
        if (cl < 0) break;
        var inner = toks.slice(op + 1, cl);
        var si = indexOfTopSelect(inner);
        if (si >= 0) {
          var cteBlock = parseQueryBlock(inner.slice(si), columnMap, cteNames, src);
          block.ctes.push({ name: cteName, block: cteBlock });
          if (cteNames) cteNames.push(cteName.toLowerCase());
        }
        i = cl + 1;
        if (isKw(toks[i], ',')) { i++; continue; }
        break;
      }
    }

    var selIdx = indexOfTopSelect(toks, i);
    if (selIdx < 0) return block;
    block.start = toks[selIdx].s;

    // ---- select list ----
    var p = selIdx + 1;
    // DISTINCT / ALL / TOP n
    while (p < toks.length && (isKw(toks[p], 'DISTINCT') || isKw(toks[p], 'ALL') || isKw(toks[p], 'TOP'))) {
      if (isKw(toks[p], 'TOP')) { p++; while (p < toks.length && toks[p].t === 'number') p++; if (isKw(toks[p], 'PERCENT')) p++; if (isKw(toks[p], 'WITH')) { p++; if (isKw(toks[p], 'TIES')) p++; } }
      else p++;
    }
    var fromIdx = p;
    var depth = 0;
    while (fromIdx < toks.length) {
      var v = toks[fromIdx].v;
      if (v === '(') depth++;
      else if (v === ')') depth--;
      else if (depth === 0 && isAnyKw(toks[fromIdx], ['FROM'])) break;
      fromIdx++;
    }
    var itemParts = splitTopLevelCommas(toks, p, fromIdx);
    itemParts.forEach(function (part) {
      var itemToks = toks.slice(part.start, part.end);
      if (!itemToks.length) return;
      var item = {
        start: itemToks[0].s,
        end: itemToks[itemToks.length - 1].e,
        text: '', alias: null, refs: [], subqueryRanges: [], type: null, isStar: false
      };
      // trailing alias: "AS x" or bare trailing word (never a dotted tail like c.CustomerId)
      var t = itemToks.slice();
      var aliasIdx = -1;
      if (t.length >= 2 && isKw(t[t.length - 2], 'AS') && t[t.length - 1].t === 'word') {
        aliasIdx = t.length - 1;
      } else if (t.length >= 2 && t[t.length - 1].t === 'word' && !t[t.length - 1].quoted &&
                 !t[t.length - 1].bracketed && NON_ALIAS.indexOf(up(t[t.length - 1])) < 0 &&
                 t[t.length - 2].v !== '.') {
        aliasIdx = t.length - 1;
      }
      if (aliasIdx >= 0) {
        item.alias = stripBrackets(t[aliasIdx].v);
        t = t.slice(0, aliasIdx);
      }
      item.text = t.map(function (x) { return x.v; }).join(' ').trim();
      // star?
      for (var q = 0; q < t.length; q++) {
        if (t[q].v === '*') { item.isStar = true; }
      }
      // qualified refs  a.b  /  a.*  (dotted chains resolve to the LAST two
      // parts: dbo.Table.column records as Table.column)
      for (var r = 0; r < t.length; r++) {
        if (t[r].t === 'word' && t[r + 1] && t[r + 1].v === '.') {
          var chain = dottedChain(t, r);
          var refName = null;
          if (t[chain.end] && t[chain.end].v === '.' &&
              t[chain.end + 1] && t[chain.end + 1].v === '*') {
            refName = chain.parts[chain.parts.length - 1] + '.*';
          } else {
            refName = chainRef(chain);
          }
          if (refName && item.refs.indexOf(refName) < 0) item.refs.push(refName);
          r = chain.end - 1;
        }
      }
      // CAST / CONVERT type detection
      for (var c2 = 0; c2 < t.length; c2++) {
        if (t[c2].t === 'word' && !t[c2].quoted &&
            (up(t[c2]) === 'CAST' || up(t[c2]) === 'TRY_CAST') && t[c2 + 1] && t[c2 + 1].v === '(') {
          var closeC = matchParen(t, c2 + 1);
          if (closeC > 0) {
            var seg = t.slice(c2 + 2, closeC);
            for (var a = 0; a < seg.length; a++) {
              if (isKw(seg[a], 'AS')) {
                item.type = normType(seg.slice(a + 1).map(function (x) { return x.v; }).join(' '));
                break;
              }
            }
          }
        }
        if (t[c2].t === 'word' && !t[c2].quoted && up(t[c2]) === 'CONVERT' && t[c2 + 1] && t[c2 + 1].v === '(') {
          var closeCv = matchParen(t, c2 + 1);
          if (closeCv > 0) {
            var segv = t.slice(c2 + 2, closeCv);
            var typeEnd = 1;
            var dp = 0;
            for (var b = 0; b < segv.length; b++) {
              if (segv[b].v === '(') dp++;
              else if (segv[b].v === ')') dp--;
              else if (segv[b].v === ',' && dp === 0) { typeEnd = b; break; }
            }
            item.type = normType(segv.slice(0, typeEnd).map(function (x) { return x.v; }).join(' '));
          }
        }
      }
      // subqueries inside the item: '(' SELECT ... ')'
      for (var s2 = 0; s2 < t.length; s2++) {
        if (t[s2].v === '(' && t[s2 + 1] && isKw(t[s2 + 1], 'SELECT')) {
          var closeS = matchParen(t, s2);
          if (closeS > 0) {
            item.subqueryRanges.push({ start: t[s2].s, end: t[closeS].e });
            var innerToks = t.slice(s2 + 1, closeS);
            var isel = indexOfTopSelect(innerToks);
            if (isel >= 0) {
              var pushed = parseQueryBlock(innerToks.slice(isel), columnMap, cteNames, src);
              pushed.sqlRange = { s: t[s2].s, e: t[closeS].e };
              block.subqueries.push(pushed);
            }
            s2 = closeS;
          }
        }
      }
      block.selectItems.push(item);
    });

    if (fromIdx >= toks.length || !isAnyKw(toks[fromIdx], ['FROM'])) return block;
    var fromStart = fromIdx;
    p = fromIdx + 1;

    // ---- FROM / JOINs / APPLYs ----
    // section end = next top-level clause keyword
    var secEnd = p;
    var d2 = 0;
    while (secEnd < toks.length) {
      var v2 = toks[secEnd].v;
      if (v2 === '(') d2++;
      else if (v2 === ')') d2--;
      else if (d2 === 0 && isAnyKw(toks[secEnd], CLAUSE_STOP)) break;
      secEnd++;
    }

    var prevTableRef = null; // for attaching derived/apply/subquery edges
    while (p < secEnd) {
      var tk = toks[p];
      // comma-join
      if (tk.v === ',') { p++; continue; }

      // CROSS/OUTER APPLY
      if (isKw(tk, 'CROSS') && isKw(toks[p + 1], 'APPLY')) {
        var applyStartIdx = p;
        var res = parseTableRefOrExpr(toks, p + 2, secEnd, columnMap, cteNames, block, src);
        p = res.end;
        block.fromItems.push({
          kind: 'apply', applyType: 'CROSS APPLY', ref: res.ref, alias: res.alias,
          start: tk.s,
          end: (toks[res.end - 1] ? toks[res.end - 1].e : tk.e),
          clauseStartIdx: applyStartIdx, clauseEndIdx: res.end,
          sqlRange: (res.ref && res.ref.sqlRange) || null
        });
        if (res.alias) block.aliases[res.alias.toLowerCase()] = { name: res.ref ? res.ref.full : '(apply)', kind: 'apply' };
        prevTableRef = res.ref;
        continue;
      }
      if (isKw(tk, 'OUTER') && isKw(toks[p + 1], 'APPLY')) {
        var applyStartIdx = p;
        var res2 = parseTableRefOrExpr(toks, p + 2, secEnd, columnMap, cteNames, block, src);
        p = res2.end;
        block.fromItems.push({
          kind: 'apply', applyType: 'OUTER APPLY', ref: res2.ref, alias: res2.alias,
          start: tk.s,
          end: (toks[res2.end - 1] ? toks[res2.end - 1].e : tk.e),
          clauseStartIdx: applyStartIdx, clauseEndIdx: res2.end,
          sqlRange: (res2.ref && res2.ref.sqlRange) || null
        });
        if (res2.alias) block.aliases[res2.alias.toLowerCase()] = { name: res2.ref ? res2.ref.full : '(apply)', kind: 'apply' };
        prevTableRef = res2.ref;
        continue;
      }

      // JOIN
      if (isAnyKw(tk, JOIN_WORDS) && (isKw(tk, 'JOIN') || (isKw(tk, 'INNER')) || (isKw(tk, 'LEFT')) || (isKw(tk, 'RIGHT')) || (isKw(tk, 'FULL')) || (isKw(tk, 'CROSS')) || isKw(tk, 'OUTER'))) {
        var joinStart = tk.s;
        var joinTypeParts = [];
        var q2 = p;
        while (q2 < secEnd && !isKw(toks[q2], 'JOIN')) { joinTypeParts.push(up(toks[q2])); q2++; }
        if (q2 < secEnd) { joinTypeParts.push('JOIN'); q2++; }
        var joinType = joinTypeParts.join(' ') || 'JOIN';
        var refRes = parseTableRefOrExpr(toks, q2, secEnd, columnMap, cteNames, block, src);
        var afterRef = refRes.end;
        var onRange = null;
        var usingRange = null;
        var usingInner = null; // tokens inside USING(...) parens, when present
        // ON ...
        if (isKw(toks[afterRef], 'ON')) {
          var onStart = afterRef;
          var oe = afterRef + 1;
          var d3 = 0;
          while (oe < secEnd) {
            var vo = toks[oe].v;
            if (vo === '(') d3++;
            else if (vo === ')') d3--;
            else if (d3 === 0 && (isKw(toks[oe], 'ON') || isAnyKw(toks[oe], JOIN_WORDS) || isAnyKw(toks[oe], CLAUSE_STOP))) break;
            oe++;
          }
          onRange = { start: toks[onStart].s, end: (toks[oe - 1] ? toks[oe - 1].e : toks[onStart].e) };
          // refs inside ON
          afterRef = oe;
        } else if (isKw(toks[afterRef], 'USING')) {
          usingRange = { start: toks[afterRef].s, end: toks[afterRef].e };
          var ue = afterRef + 1;
          if (toks[ue] && toks[ue].v === '(') {
            var uc = matchParen(toks, ue);
            if (uc > 0) { usingRange.end = toks[uc].e; usingInner = toks.slice(ue + 1, uc); ue = uc + 1; }
          }
          afterRef = ue;
        }
        var joinEntry = {
          joinType: joinType, start: joinStart,
          end: (toks[afterRef - 1] ? toks[afterRef - 1].e : joinStart),
          ref: refRes.ref, alias: refRes.alias, onRange: onRange, usingRange: usingRange,
          onRefs: []
        };
        if (onRange) {
          joinEntry.onRefs = extractRefs(toks.slice(
            idxOf(toks, onRange.start) + 1,
            idxOfEnd(toks, onRange.end)
          ), block.aliases);
        }
        joinEntry.onPairs = [];
        joinEntry.usingCols = [];
        if (onRange) {
          // ON predicate pairs: word . word <op> word . word, split at top-level AND/OR
          var onToks = toks.slice(idxOf(toks, onRange.start) + 1, idxOfEnd(toks, onRange.end));
          var onParts = [];
          var onPartStart = 0;
          var onDepth = 0;
          for (var oi = 0; oi < onToks.length; oi++) {
            var oiv = onToks[oi].v;
            if (oiv === '(') onDepth++;
            else if (oiv === ')') onDepth--;
            else if (onDepth === 0 && (isKw(onToks[oi], 'AND') || isKw(onToks[oi], 'OR'))) {
              onParts.push(onToks.slice(onPartStart, oi));
              onPartStart = oi + 1;
            }
          }
          if (onPartStart < onToks.length) onParts.push(onToks.slice(onPartStart));
          var ON_OPS = ['=', '<', '>', '<=', '>=', '<>', '!='];
          onParts.forEach(function (pt) {
            for (var a = 0; a < pt.length; a++) {
              if (pt[a].t === 'word' && pt[a + 1] && pt[a + 1].v === '.') {
                // chain-aware: each side may be alias.col, Table.col or
                // dbo.Table.col — the pair keeps the last two parts per side
                var leftChain = dottedChain(pt, a);
                var matched = false;
                if (leftChain.end < pt.length && pt[leftChain.end].t === 'punct' &&
                    ON_OPS.indexOf(pt[leftChain.end].v) >= 0) {
                  var opTok = pt[leftChain.end];
                  var b = leftChain.end + 1;
                  if (b < pt.length && pt[b].t === 'word' && pt[b + 1] && pt[b + 1].v === '.') {
                    var rightChain = dottedChain(pt, b);
                    var leftRef = chainRef(leftChain);
                    var rightRef = chainRef(rightChain);
                    if (leftRef && rightRef) {
                      joinEntry.onPairs.push({ left: leftRef, op: opTok.v, right: rightRef });
                      matched = true;
                      a = rightChain.end - 1;
                    }
                  }
                }
                if (!matched) a = leftChain.end - 1;
              }
            }
          });
        }
        if (usingRange && usingInner) {
          // USING (col1, col2): top-level comma-separated words
          splitTopLevelCommas(usingInner, 0, usingInner.length).forEach(function (up) {
            if (up.end - up.start === 1 && usingInner[up.start].t === 'word') {
              var un = stripBrackets(usingInner[up.start].v);
              if (joinEntry.usingCols.indexOf(un) < 0) joinEntry.usingCols.push(un);
            }
          });
        }
        block.joins.push(joinEntry);
        if (refRes.alias) block.aliases[refRes.alias.toLowerCase()] = { name: refRes.ref ? refRes.ref.full : '(join)', kind: 'table' };
        else if (refRes.ref && refRes.ref.kind === 'table') block.aliases[refRes.ref.last.toLowerCase()] = { name: refRes.ref.full, kind: 'table' };
        p = afterRef;
        prevTableRef = refRes.ref || prevTableRef;
        continue;
      }

      // plain from item (table / derived / tvf)
      var plain = parseTableRefOrExpr(toks, p, secEnd, columnMap, cteNames, block, src);
      if (plain.end === p) { p++; continue; } // no progress, skip
      p = plain.end;
      if (plain.ref) {
        block.fromItems.push({
          kind: plain.ref.kind === 'tvf' ? 'tvf' : (plain.ref.kind === 'subquery' ? 'derived' : 'table'),
          ref: plain.ref, alias: plain.alias,
          start: toks[plain.refTokIdx] ? toks[plain.refTokIdx].s : 0,
          end: (toks[plain.end - 1] ? toks[plain.end - 1].e : 0),
          sqlRange: plain.ref.sqlRange || null
        });
        if (plain.alias) block.aliases[plain.alias.toLowerCase()] = { name: plain.ref.full, kind: 'table' };
        else if (plain.ref.kind === 'table') block.aliases[plain.ref.last.toLowerCase()] = { name: plain.ref.full, kind: 'table' };
        prevTableRef = plain.ref;
      }
    }

    // ---- WHERE ----
    var wIdx = -1;
    var d4 = 0;
    for (var w = selIdx; w < toks.length; w++) {
      var vw = toks[w].v;
      if (vw === '(') d4++;
      else if (vw === ')') d4--;
      else if (d4 === 0 && isKw(toks[w], 'WHERE')) { wIdx = w; break; }
    }
    if (wIdx >= 0) {
      var wEnd = wIdx + 1;
      var d5 = 0;
      while (wEnd < toks.length) {
        var vw = toks[wEnd].v;
        if (vw === '(') d5++;
        else if (vw === ')') d5--;
        else if (d5 === 0 && isAnyKw(toks[wEnd], ['GROUP', 'ORDER', 'HAVING', 'OPTION', 'FOR', 'UNION', 'EXCEPT', 'INTERSECT'])) break;
        wEnd++;
      }
      // split into AND/OR segments at top level
      var segStart = wIdx + 1;
      var d6 = 0;
      for (var s3 = wIdx + 1; s3 < wEnd; s3++) {
        var vs = toks[s3].v;
        if (vs === '(') d6++;
        else if (vs === ')') d6--;
        else if (d6 === 0 && isAnyKw(toks[s3], ['AND', 'OR'])) {
          block.whereSegments.push(makeWhereSegment(toks, segStart, s3, block, src));
          segStart = s3 + 1;
        }
      }
      if (segStart < wEnd) block.whereSegments.push(makeWhereSegment(toks, segStart, wEnd, block, src));
    }

    // ---- GROUP / ORDER / HAVING ranges ----
    recordClauseRange(toks, 'GROUP', 'BY', block, 'groupByRange');
    recordClauseRange(toks, 'ORDER', 'BY', block, 'orderByRange');
    recordClauseRange(toks, 'HAVING', null, block, 'havingRange');

    // ---- top-level UNION blocks ----
    var d7 = 0;
    for (var u = 0; u < toks.length; u++) {
      var vu = toks[u].v;
      if (vu === '(') d7++;
      else if (vu === ')') d7--;
      else if (d7 === 0 && isAnyKw(toks[u], ['UNION', 'EXCEPT', 'INTERSECT'])) {
        var rest = toks.slice(u);
        var selR = indexOfTopSelect(rest);
        if (selR >= 0) {
          block.unions.push(parseQueryBlock(rest.slice(selR), columnMap, cteNames, src));
        }
        break;
      }
    }

    // which columns of which tables are used in the SELECT list
    block.selectedCols = {};
    block.selectItems.forEach(function (it) {
      (it.refs || []).forEach(function (r) {
        var dot = r.indexOf('.');
        if (dot < 0) return;
        var aliasKey = r.slice(0, dot).toLowerCase();
        var col = r.slice(dot + 1);
        var arr = block.selectedCols[aliasKey] || (block.selectedCols[aliasKey] = []);
        if (col === '*') { if (arr.indexOf('*') < 0) arr.push('*'); return; }
        if (arr.indexOf(col) < 0) arr.push(col);
      });
      // unqualified plain column name in a single-table block
      if (!(it.refs || []).length && !it.isStar && /^[A-Za-z_][\w@#$]*$/.test(it.text || '')) {
        var tables = block.fromItems.filter(function (fi) { return fi.kind === 'table' || fi.kind === 'tvf'; });
        if (tables.length === 1) {
          var t0 = tables[0];
          var key = (t0.alias || (t0.ref && t0.ref.last) || '').toLowerCase();
          if (key) {
            var arr2 = block.selectedCols[key] || (block.selectedCols[key] = []);
            if (arr2.indexOf(it.text) < 0) arr2.push(it.text);
          }
        }
      }
    });

    // correlated aliases of each subquery block (aliases of THIS block's tables
    // referenced from inside the subquery)
    (block.subqueries || []).forEach(function (sb) {
      var set = {};
      blockRefs(sb).forEach(function (r) { set[r.split('.')[0].toLowerCase()] = true; });
      sb.correlatedAliases = [];
      Object.keys(set).forEach(function (a) {
        var info = block.aliases[a];
        if (info && info.kind === 'table' && sb.correlatedAliases.indexOf(a) < 0) {
          sb.correlatedAliases.push(a);
        }
      });
    });

    // correlated aliases of each APPLY (aliases referenced anywhere in the apply clause)
    block.fromItems.forEach(function (fi) {
      if (fi.kind !== 'apply') return;
      var set = {};
      if (fi.clauseStartIdx != null && fi.clauseEndIdx != null) {
        extractRefs(toks.slice(fi.clauseStartIdx, fi.clauseEndIdx), null).forEach(function (r) {
          set[r.split('.')[0].toLowerCase()] = true;
        });
      }
      fi.correlatedAliases = [];
      Object.keys(set).forEach(function (a) {
        var info = block.aliases[a];
        if (info && info.kind === 'table' && fi.correlatedAliases.indexOf(a) < 0) {
          fi.correlatedAliases.push(a);
        }
      });
    });

    block.end = toks.length ? toks[toks.length - 1].e : block.start;
    return block;
  }

  function ctenantOk(name) {
    return !!name && name !== ',' && NON_ALIAS.indexOf(name.toUpperCase()) < 0;
  }

  function makeWhereSegment(toks, from, to, block, src) {
    var segToks = toks.slice(from, to);
    if (!segToks.length) return null;
    var seg = {
      start: segToks[0].s,
      end: segToks[segToks.length - 1].e,
      refs: [], subqueries: []
    };
    seg.refs = extractRefs(segToks, block.aliases);
    for (var i = 0; i < segToks.length; i++) {
      if (segToks[i].v === '(' && segToks[i + 1] && isKw(segToks[i + 1], 'SELECT')) {
        var close = matchParen(segToks, i);
        if (close > 0) {
          seg.subqueries.push({ start: segToks[i].s, end: segToks[close].e });
          var inner = segToks.slice(i + 1, close);
          var isel = indexOfTopSelect(inner);
          if (isel >= 0) {
            var segSub = parseQueryBlock(inner.slice(isel), null, null, src);
            segSub.sqlRange = { s: segToks[i].s, e: segToks[close].e };
            block.subqueries.push(segSub);
          }
          i = close;
        }
      }
    }
    return seg;
  }

  // Consume a dotted chain starting at toks[i] (a word): word ( . word )*
  // Schema-qualified names (dbo.Table.column) chain through all parts.
  function dottedChain(toks, i) {
    var parts = [stripBrackets(toks[i].v)];
    var j = i + 1;
    while (j + 1 < toks.length && toks[j].v === '.' && toks[j + 1].t === 'word') {
      parts.push(stripBrackets(toks[j + 1].v));
      j += 2;
    }
    return { parts: parts, end: j };
  }
  // qualifier.column from a dotted chain: the LAST two parts, so
  // dbo.Table.column resolves to Table.column (the schema prefix is noise).
  function chainRef(chain) {
    var p = chain.parts;
    if (p.length < 2) return null;
    return p[p.length - 2] + '.' + p[p.length - 1];
  }

  function extractRefs(toks, aliases) {
    var refs = [];
    for (var i = 0; i < toks.length; i++) {
      if (toks[i].t === 'word' && toks[i + 1] && toks[i + 1].v === '.') {
        var chain = dottedChain(toks, i);
        var r = chainRef(chain);
        if (r && refs.indexOf(r) < 0) refs.push(r);
        i = chain.end - 1;
      }
    }
    return refs;
  }

  // all dotted refs used inside a parsed block (select list + WHERE + JOIN ON)
  function blockRefs(b) {
    var refs = [];
    if (!b) return refs;
    (b.selectItems || []).forEach(function (it) { refs = refs.concat(it.refs || []); });
    (b.whereSegments || []).forEach(function (s) { if (s) refs = refs.concat(s.refs || []); });
    (b.joins || []).forEach(function (j) { refs = refs.concat(j.onRefs || []); });
    return refs;
  }

  // parse a table reference, derived table, or TVF call starting at index i
  function parseTableRefOrExpr(toks, i, secEnd, columnMap, cteNames, block, src) {
    if (i >= (secEnd || toks.length)) return { end: i, ref: null, alias: null };
    var tk = toks[i];
    var ref = null;
    var end = i;
    var refTokIdx = i;

    if (tk.v === '(') {
      // derived table / subquery expression
      var close = matchParen(toks, i);
      if (close < 0) close = (secEnd || toks.length) - 1;
      var inner = toks.slice(i + 1, close);
      var isel = indexOfTopSelect(inner);
      var subBlock = null;
      if (isel >= 0) {
        subBlock = parseQueryBlock(inner.slice(isel), columnMap, cteNames, src);
        if (block) block.subqueries.push(subBlock);
      }
      ref = { kind: 'subquery', full: '(subquery)', last: '(subquery)', block: subBlock,
              sqlRange: { s: toks[i].s, e: toks[close].e } };
      end = close + 1;
    } else if (tk.t === 'word' && toks[i + 1] && toks[i + 1].v === '(' &&
               !tk.quoted && !tk.bracketed) {
      // TVF call:  dbo.fn(...)  or  OPENJSON(...) / STRING_SPLIT(...)
      var closeT = matchParen(toks, i + 1);
      if (closeT < 0) closeT = (secEnd || toks.length) - 1;
      var nameTok = parseQualifiedName(toks, i);
      var fnName = nameTok ? nameTok.full : tk.v;
      var openIdx = i + 1; // index of the '(' token
      var argsText = '';
      if (src && toks[openIdx]) {
        argsText = src.slice(toks[openIdx].e, toks[closeT].s).trim();
      }
      if (!argsText) {
        argsText = toks.slice(i + 2, closeT).map(function (x) { return x.v; }).join(' ');
      }
      ref = { kind: 'tvf', full: fnName, last: fnName, args: argsText };
      end = closeT + 1;
    } else if (tk.t === 'word') {
      var qn = parseQualifiedName(toks, i);
      if (qn) {
        // schema-qualified TVF call: dbo.fn(...)
        if (toks[qn.end + 1] && toks[qn.end + 1].v === '(' && !tk.quoted && !tk.bracketed) {
          var closeQ = matchParen(toks, qn.end + 1);
          if (closeQ < 0) closeQ = (secEnd || toks.length) - 1;
          var openQ = qn.end + 1; // index of the '(' token
          var argsQ = '';
          if (src && toks[openQ]) {
            argsQ = src.slice(toks[openQ].e, toks[closeQ].s).trim();
          }
          if (!argsQ) {
            argsQ = toks.slice(qn.end + 2, closeQ).map(function (x) { return x.v; }).join(' ');
          }
          ref = { kind: 'tvf', full: qn.full, last: qn.last, args: argsQ };
          end = closeQ + 1;
        } else {
          ref = { kind: 'table', full: qn.full, last: qn.last, parts: qn.parts };
          end = qn.end + 1;
        }
      }
    }

    // alias
    var alias = null;
    if (end < (secEnd || toks.length) && isKw(toks[end], 'AS')) {
      if (toks[end + 1] && toks[end + 1].t === 'word') {
        alias = stripBrackets(toks[end + 1].v);
        end += 2;
      } else end += 1;
    } else if (end < (secEnd || toks.length) && toks[end].t === 'word' &&
               !toks[end].quoted && !toks[end].bracketed &&
               NON_ALIAS.indexOf(up(toks[end])) < 0) {
      alias = stripBrackets(toks[end].v);
      end += 1;
    }

    return { end: end, ref: ref, alias: alias, refTokIdx: refTokIdx };
  }

  function indexOfTopSelect(toks, from) {
    from = from || 0;
    var depth = 0;
    for (var i = from; i < toks.length; i++) {
      var v = toks[i].v;
      if (v === '(') depth++;
      else if (v === ')') depth--;
      else if (depth === 0 && isKw(toks[i], 'SELECT')) return i;
    }
    return -1;
  }

  function recordClauseRange(toks, kw1, kw2, block, field) {
    var depth = 0;
    for (var i = 0; i < toks.length; i++) {
      var v = toks[i].v;
      if (v === '(') depth++;
      else if (v === ')') depth--;
      else if (depth === 0 && isKw(toks[i], kw1) && (!kw2 || (toks[i + 1] && isKw(toks[i + 1], kw2)))) {
        var e = i + 1;
        var d2 = 0;
        while (e < toks.length) {
          var ve = toks[e].v;
          if (ve === '(') d2++;
          else if (ve === ')') d2--;
          else if (d2 === 0 && isAnyKw(toks[e], CLAUSE_STOP) && !(e === i + 1 && kw2 && isKw(toks[e], kw2))) break;
          e++;
        }
        block[field] = { start: toks[i].s, end: (toks[e - 1] ? toks[e - 1].e : toks[i].e) };
        return;
      }
    }
  }

  function idxOf(toks, offset) {
    for (var i = 0; i < toks.length; i++) if (toks[i].s >= offset) return i;
    return toks.length;
  }
  function idxOfEnd(toks, offset) {
    for (var i = toks.length - 1; i >= 0; i--) if (toks[i].e <= offset) return i + 1;
    return toks.length;
  }

  /* ---------------- CREATE VIEW ---------------- */

  function parseCreateView(toks, columnMap, cteNames, src) {
    var nameTok = parseQualifiedName(toks, 2);
    if (!nameTok) return null;
    var asIdx = -1;
    var depth = 0;
    for (var i = 2; i < toks.length; i++) {
      var v = toks[i].v;
      if (v === '(') depth++;
      else if (v === ')') depth--;
      else if (depth === 0 && isKw(toks[i], 'AS')) { asIdx = i; break; }
    }
    if (asIdx < 0) return null;
    var selIdx = indexOfTopSelect(toks, asIdx + 1);
    if (selIdx < 0) return null;
    var block = parseQueryBlock(toks.slice(selIdx), columnMap, cteNames, src);
    block.isView = true;
    // view columns = select item aliases / simple names
    var cols = block.selectItems.map(function (it) {
      var name = it.alias;
      if (!name) {
        var m = it.text.match(/^([A-Za-z_@\[#\]][\w@#$\]])*(\.)?([\w@#$\]]+)$/);
        if (m) name = m[3];
      }
      if (!name && (it.refs || []).length === 1) {
        // e.g. "s.SupplierName" with no alias: use the column part after the dot
        var dotPos = it.refs[0].indexOf('.');
        if (dotPos >= 0 && dotPos < it.refs[0].length - 1) {
          name = it.refs[0].slice(dotPos + 1);
        }
      }
      if (!name) name = 'col';
      return { name: name, type: it.type || '' };
    });
    columnMap[nameTok.full.toLowerCase()] = { name: nameTok.full, kind: 'view', cols: cols };
    if (!columnMap[nameTok.last.toLowerCase()]) {
      columnMap[nameTok.last.toLowerCase()] = columnMap[nameTok.full.toLowerCase()];
    }
    return block;
  }

  /* ---------------- script entry ---------------- */

  function parseScript(src) {
    var rawTokens = S.tokenize(src);
    var tokens = S.significant(rawTokens);
    var columnMap = {};
    var cteNames = [];
    var queries = [];
    var statements = [];
    var depth = 0;
    var start = 0;
    for (var i = 0; i <= tokens.length; i++) {
      if (i < tokens.length) {
        var v = tokens[i].v;
        if (v === '(') depth++;
        else if (v === ')') depth--;
        else if (v === ';' && depth === 0) {
          statements.push(tokens.slice(start, i));
          start = i + 1;
          continue;
        } else if (tokens[i].t === 'word' && !tokens[i].quoted && !tokens[i].bracketed &&
                   v.toUpperCase() === 'GO' && depth === 0) {
          // GO batch separator ends the statement
          statements.push(tokens.slice(start, i));
          start = i + 1;
          continue;
        }
      }
      if (i === tokens.length && start < tokens.length) {
        statements.push(tokens.slice(start, tokens.length));
      }
    }

    statements.forEach(function (stmt) {
      if (!stmt.length) return;
      var first = up(stmt[0]);
      var second = stmt.length > 1 ? up(stmt[1]) : '';
      if (first === 'CREATE' && second === 'TABLE') {
        parseCreateTable(stmt, columnMap);
      } else if (first === 'CREATE' && second === 'VIEW') {
        var vb = parseCreateView(stmt, columnMap, cteNames, src);
        if (vb) queries.push(vb);
      } else if (first === 'SELECT' || (first === 'WITH' && indexOfTopSelect(stmt) >= 0)) {
        queries.push(parseQueryBlock(stmt, columnMap, cteNames, src));
      }
      // other statement types: ignored on purpose
    });

    var main = null;
    for (var q = 0; q < queries.length; q++) {
      if (queries[q].fromItems.length > 0) { main = queries[q]; break; }
    }
    if (!main && queries.length) main = queries[0];

    return { src: src, columnMap: columnMap, cteNames: cteNames, queries: queries, main: main,
             errors: rawTokens.errors || [], tokens: rawTokens };
  }

  /* ---------------- highlight ranges (pure model logic) ---------------- */

  function collectAllBlocks(model) {
    var blocks = [];
    function walk(b) {
      if (!b) return;
      blocks.push(b);
      (b.subqueries || []).forEach(walk);
      (b.unions || []).forEach(walk);
      (b.ctes || []).forEach(function (c) { walk(c.block); });
    }
    (model.queries || []).forEach(walk);
    return blocks;
  }

  function refMatches(ref, keys) {
    var qual = String(ref).split('.')[0].toLowerCase();
    return keys.indexOf(qual) >= 0;
  }

  /* Ranges in the original source text related to a diagram node:
   * its SELECT column-list entries, WHERE predicates, JOIN/ON clauses, and
   * its own FROM reference(s). Nodes carrying explicit sqlRanges (apply /
   * subquery boxes) highlight exactly their SQL text instead. */
  function highlightRanges(model, node) {
    var ranges = [];
    var seen = {};
    function push(s, e) {
      if (s == null || e == null || e <= s) return;
      var k = s + ':' + e;
      if (seen[k]) return;
      seen[k] = true;
      ranges.push({ s: s, e: e });
    }

    if (node && node.sqlRanges && node.sqlRanges.length) {
      // apply/subquery nodes: highlight exactly their SQL text
      node.sqlRanges.forEach(function (r) { push(r.s, r.e); });
    } else {
      var keys = ((node && node.keys) || []).map(function (k) { return String(k).toLowerCase(); });
      collectAllBlocks(model).forEach(function (block) {
        (block.selectItems || []).forEach(function (it) {
          if ((it.refs || []).some(function (r) { return refMatches(r, keys); })) push(it.start, it.end);
        });
        (block.whereSegments || []).forEach(function (seg) {
          if (seg && (seg.refs || []).some(function (r) { return refMatches(r, keys); })) push(seg.start, seg.end);
        });
        (block.joins || []).forEach(function (j) {
          if ((j.onRefs || []).some(function (r) { return refMatches(r, keys); })) push(j.start, j.end);
        });
        // NEW: the table's own FROM reference(s)
        (block.fromItems || []).forEach(function (fi) {
          if (!fi.ref) return;
          var full = String(fi.ref.full || '').toLowerCase();
          var last = full.split('.').pop();
          var aliasKey = fi.alias ? String(fi.alias).toLowerCase() : '';
          if (keys.indexOf(full) >= 0 || keys.indexOf(last) >= 0 || (aliasKey && keys.indexOf(aliasKey) >= 0)) {
            if (fi.start != null) push(fi.start, fi.end != null ? fi.end : fi.start);
          }
        });
      });
    }
    ranges.sort(function (a, b) { return a.s - b.s; });
    var merged = [];
    ranges.forEach(function (r) {
      var last = merged[merged.length - 1];
      if (last && r.s <= last.e) { last.e = Math.max(last.e, r.e); }
      else merged.push({ s: r.s, e: r.e });
    });
    return merged;
  }

  S.parseScript = parseScript;
  S.parseQueryBlock = parseQueryBlock;
  S.highlightRanges = highlightRanges;
  S.collectAllBlocks = collectAllBlocks;
})(typeof globalThis !== 'undefined' ? globalThis : window);