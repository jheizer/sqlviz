/* SQL Viz — self-contained T-SQL formatter (no network deps).
 * Uppercases keywords, indents clauses, one select item / column per line,
 * keeps comments. Not a full sql-formatter port, but produces clean,
 * readable T-SQL for the common shapes this app handles.
 */
(function (root) {
  'use strict';

  var S = root.SQVIZ;

  var KEYWORDS = [
    'ADD', 'ALL', 'ALTER', 'AND', 'ANY', 'AS', 'ASC', 'BEGIN', 'BETWEEN', 'BREAK',
    'BY', 'CASCADE', 'CASE', 'CAST', 'CHECK', 'COLUMN', 'COMMIT', 'CONSTRAINT',
    'CONTAINS', 'CONTAINSTABLE', 'CREATE', 'CROSS', 'CURRENT', 'CURRENT_DATE',
    'CURRENT_TIME', 'CURRENT_TIMESTAMP', 'CURRENT_USER', 'DATABASE', 'DEFAULT',
    'DELETE', 'DESC', 'DISTINCT', 'DROP', 'ELSE', 'END', 'EXCEPT', 'EXEC',
    'EXECUTE', 'EXISTS', 'EXIT', 'EXTERNAL', 'FULL', 'FROM', 'FULLTEXT', 'GO',
    'GRANT', 'GROUP', 'HAVING', 'HOLDLOCK', 'IDENTITY', 'IF', 'IN', 'INDEX',
    'INNER', 'INSERT', 'INTERSECT', 'INTO', 'IS', 'JOIN', 'KEY', 'LEFT', 'LIKE',
    'NOCHECK', 'NOLOCK', 'NOT', 'NULL', 'OF', 'OFF', 'ON', 'OPEN', 'OPTION',
    'OR', 'ORDER', 'OUTER', 'OVER', 'PERCENT', 'PIVOT', 'PRIMARY', 'PRINT',
    'PROC', 'PROCEDURE', 'PUBLIC', 'RAISERROR', 'READ', 'READTEXT', 'REPLICATION',
    'RESTORE', 'RESTRICT', 'RETURN', 'REVOKE', 'RIGHT', 'ROLLBACK', 'ROWCOUNT',
    'ROWGUIDCOL', 'ROWLOCK', 'ROWS', 'RULE', 'SAVE', 'SCHEMA', 'SECURITYAUDIT',
    'SELECT', 'SEMANTICKEYPHRASETABLE', 'SET', 'SETUSER', 'SHUTDOWN', 'SOME',
    'STATISTICS', 'TABLE', 'TEXTSIZE', 'THEN', 'TO', 'TOP', 'TRAN',
    'TRANSACTION', 'TRIGGER', 'TRUNCATE', 'TRY_CONVERT', 'TSEQUAL', 'UNION',
    'UNIQUE', 'UPDATE', 'UPDATETEXT', 'USE', 'USER', 'VALUES', 'VARYING', 'VIEW',
    'WHEN', 'WHERE', 'WHILE', 'WITH', 'WRITETEXT',
    'APPLY', 'MERGE', 'OUTPUT', 'OFFSET', 'FETCH', 'NEXT', 'ONLY', 'TIES', 'FILTER'
  ];
  var KW = {};
  KEYWORDS.forEach(function (k) { KW[k] = true; });

  // keywords that start a new line at depth 0
  var NEWLINE_KWS = ['SELECT', 'FROM', 'WHERE', 'GROUP', 'ORDER', 'HAVING',
    'OPTION', 'UNION', 'EXCEPT', 'INTERSECT', 'VALUES', 'SET', 'OUTPUT'];
  var NEWLINE_JOIN = ['JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER', 'ON', 'APPLY'];
  var NEWLINE_LOGIC = ['AND', 'OR'];
  var JOIN_MODS = ['INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'OUTER'];
  // '(' after these keywords keeps its space and is NOT a function call
  var PAREN_KEYWORDS = ['IN', 'VALUES', 'AS', 'FROM', 'SELECT', 'BY', 'ON', 'AND', 'OR',
    'WHERE', 'JOIN', 'USING', 'ALL', 'ANY', 'EXISTS', 'TOP', 'APPLY', 'THEN', 'ELSE',
    'RETURN', 'SET', 'BETWEEN', 'WHEN', 'CASE'];
  // a word chain containing one of these before '(' means a column list, not a call
  var LIST_CONTEXT_WORDS = ['TABLE', 'VIEW', 'INDEX', 'INSERT'];
  var MAJOR_KWS = ['SELECT', 'FROM', 'WHERE', 'GROUP', 'ORDER', 'HAVING', 'ON',
    'UNION', 'EXCEPT', 'INTERSECT', 'SET', 'VALUES'];

  function isWordTok(t) { return t.t === 'word' && !t.quoted && !t.bracketed; }
  function up(t) { return t.v.toUpperCase(); }
  function nextSig(toks, i) {
    for (var k = i + 1; k < toks.length; k++) {
      if (toks[k].t !== 'ws' && toks[k].t !== 'comment') return toks[k];
    }
    return null;
  }

  function formatSQL(src) {
    var toks = S.tokenize(src);
    var out = [];          // array of line strings
    var line = '';
    var depth = 0;         // paren depth
    var parenIsCall = [];  // stack: was the matching '(' a function call?
    var parenIsList = [];  // stack: was the matching '(' a column list?
    var prevMeaningful = null;
    var wordTrail = [];    // recent significant word tokens (uppercased)
    var lastMajorKw = '';  // last major clause keyword seen
    var logicIndent = false; // inside WHERE/HAVING/ON: indent AND/OR one more level

    function curIndent() {
      var extra = 0;
      for (var i = 0; i < parenIsCall.length; i++) if (!parenIsCall[i]) extra++;
      return '    '.repeat(extra);
    }
    function pushLine() {
      out.push(line.replace(/\s+$/, ''));
      line = '';
    }
    function noteWord(u) {
      wordTrail.push(u);
      if (wordTrail.length > 4) wordTrail.shift();
      if (MAJOR_KWS.indexOf(u) >= 0) lastMajorKw = u;
    }

    var i = 0;
    while (i < toks.length) {
      var t = toks[i];

      if (t.t === 'ws') {
        var ns = nextSig(toks, i);
        var suppress = (prevMeaningful && prevMeaningful.v === '(') ||
                       (ns && ns.v === ')');
        if (!suppress && line.length && !/\s$/.test(line)) line += ' ';
        i++;
        continue;
      }

      if (t.t === 'comment') {
        var cmt = t.v.replace(/\s+$/, '');
        if (line.trim()) { pushLine(); }
        out.push(cmt);
        line = '';
        i++;
        continue;
      }

      var isW = isWordTok(t);
      var u = isW ? up(t) : null;

      // GO batch separator: own line
      if (isW && u === 'GO') {
        if (line.trim()) pushLine();
        out.push('GO');
        line = '';
        prevMeaningful = t;
        i++;
        continue;
      }

      // --- newline decisions ---
      if (depth === 0) {
        var nsW = nextSig(toks, i);
        var nsU = nsW && isWordTok(nsW) ? up(nsW) : null;
        if (isW && NEWLINE_KWS.indexOf(u) >= 0 && !(u === 'SET' && prevMeaningful && up(prevMeaningful) === 'UPDATE')) {
          if (line.trim()) pushLine();
          logicIndent = false;
        } else if (isW && (u === 'GROUP' || u === 'ORDER') && nsU === 'BY') {
          if (line.trim()) pushLine();
          logicIndent = false;
        } else if (isW && NEWLINE_JOIN.indexOf(u) >= 0 &&
                   !(u === 'OUTER' && nsU !== 'JOIN' && nsU !== 'APPLY') &&
                   !(u === 'CROSS' && nsU !== 'JOIN' && nsU !== 'APPLY') &&
                   !(u === 'INNER' && nsU !== 'JOIN') &&
                   !(u === 'LEFT' && nsU !== 'JOIN') &&
                   !(u === 'RIGHT' && nsU !== 'JOIN') &&
                   !(u === 'FULL' && nsU !== 'JOIN') &&
                   !(u === 'APPLY' && prevMeaningful && isWordTok(prevMeaningful) &&
                     (up(prevMeaningful) === 'CROSS' || up(prevMeaningful) === 'OUTER')) &&
                   !(u === 'JOIN' && prevMeaningful && isWordTok(prevMeaningful) &&
                     JOIN_MODS.indexOf(up(prevMeaningful)) >= 0)) {
          if (line.trim()) pushLine();
          line += curIndent() + (u === 'ON' ? '    ' : '');
          logicIndent = (u === 'ON');
        } else if (isW && NEWLINE_LOGIC.indexOf(u) >= 0) {
          if (line.trim()) pushLine();
          line += curIndent() + (logicIndent ? '    ' : '');
        }
      }

      // --- emit token ---
      var txt = t.v;
      if (isW && KW[u]) txt = u;

      if (t.v === ',') {
        var inCall = depth > 0 && parenIsCall.length && parenIsCall[parenIsCall.length - 1];
        if (inCall || (depth === 0 && lastMajorKw !== 'SELECT')) {
          line += ', '; // keep inline (function args, GROUP/ORDER BY lists)
        } else {
          line += ',';  // select list / column list: one item per line
          pushLine();
          line += curIndent() + (lastMajorKw === 'SELECT' ? '    ' : '');
        }
        prevMeaningful = t;
        i++;
        continue;
      }

      if (t.v === '(') {
        var prevWord = prevMeaningful && isWordTok(prevMeaningful);
        var kwBlock = prevWord && PAREN_KEYWORDS.indexOf(up(prevMeaningful)) >= 0;
        var listCtx = wordTrail.some(function (w) { return LIST_CONTEXT_WORDS.indexOf(w) >= 0; });
        var isCall = prevWord && !kwBlock && !listCtx;
        parenIsCall.push(isCall);
        parenIsList.push(listCtx && !isCall);
        if (isCall) {
          line = line.replace(/\s+$/, ''); // COUNT( not COUNT (
        } else if (listCtx && !isCall) {
          if (line.trim()) pushLine(); // CREATE TABLE x \n ( \n col, col \n )
          line += '(';
          depth++;
          prevMeaningful = t;
          pushLine();            // '(' on its own line
          line = curIndent();    // first column indented
          i++;
          continue;
        } else if (line.length && !/\s$/.test(line)) {
          line += ' ';
        }
        line += '(';
        depth++;
        prevMeaningful = t;
        i++;
        continue;
      }
      if (t.v === ')') {
        var wasList = parenIsList.pop();
        depth = Math.max(0, depth - 1);
        parenIsCall.pop();
        if (wasList) {
          if (line.trim()) pushLine();
          line = ')';
          pushLine();
        } else {
          line += ')';
        }
        prevMeaningful = t;
        i++;
        continue;
      }

      if (t.v === ';') {
        if (!line.trim() && out.length) {
          out[out.length - 1] += ';'; // attach to the ')' line
        } else {
          line += ';';
          pushLine();
          line = '';
        }
        prevMeaningful = t;
        lastMajorKw = '';
        logicIndent = false;
        i++;
        continue;
      }

      // spacing rules
      if (line.length && !/\s$/.test(line)) {
        var needSpace = true;
        if (t.v === '.' || t.v === ',' || t.v === ')' || t.v === ';') needSpace = false;
        else if (prevMeaningful && (prevMeaningful.v === '.' || prevMeaningful.v === '(')) needSpace = false;
        if (needSpace) line += ' ';
      }
      line += txt;
      if (isW) noteWord(u);
      prevMeaningful = t;
      i++;
    }
    if (line.trim()) pushLine();

    // clean up: remove leading blank lines, collapse 3+ blanks
    var res = [];
    var blanks = 0;
    out.forEach(function (l) {
      if (!l.trim()) { blanks++; if (blanks <= 1 && res.length) res.push(''); return; }
      blanks = 0;
      res.push(l);
    });
    while (res.length && !res[0].trim()) res.shift();
    return res.join('\n') + '\n';
  }

  S.formatSQL = formatSQL;
})(typeof globalThis !== 'undefined' ? globalThis : window);