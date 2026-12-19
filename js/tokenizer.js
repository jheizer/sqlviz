/* SQL Viz — T-SQL tokenizer (browser-global, no deps).
 * Emits tokens with absolute character offsets so the parser and the
 * highlighter can map back into the original text.
 *
 * Every token also carries a `kind` classification (additive — the t/v/s/e
 * fields and the attached .errors array are untouched): keyword, string,
 * quoted_identifier, bracketed_identifier, line_comment, block_comment,
 * number, operator, identifier, whitespace. Consumed by js/highlight.js
 * for editor syntax coloring.
 *
 * Tier-1 syntax errors: the lexer pass also collects "broken under any
 * dialect" problems — unterminated strings / quoted identifiers / bracketed
 * identifiers / block comments and unbalanced parens & brackets — as
 * `tokens.errors`: [{s, e, msg}] with offsets into src. Attached as a
 * property on the returned array; significant() drops it and the parser
 * reads it before filtering. Grammar-level diagnostics are deliberately
 * out of scope (tier 2/3): syntax the subset parser doesn't model stays
 * silently skipped, never red.
 */
(function (root) {
  'use strict';

  function isWordStart(c) {
    return /[A-Za-z_@#]/.test(c);
  }
  function isWordChar(c) {
    return /[A-Za-z0-9_@#$]/.test(c);
  }
  function isDigit(c) {
    return c >= '0' && c <= '9';
  }

  var TWO_CHAR_OPS = ['<=', '>=', '<>', '!=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '::'];

  // Keyword set for syntax coloring — mirrors the KEYWORDS list in
  // js/formatter.js (keep the two in sync) plus DECLARE, which the
  // formatter list lacks but SQL editors are expected to highlight.
  var SYNTAX_KEYWORDS = (function () {
    var list = ('ADD ALL ALTER AND ANY AS ASC BEGIN BETWEEN BREAK BY CASCADE CASE ' +
      'CAST CHECK COLUMN COMMIT CONSTRAINT CONTAINS CONTAINSTABLE CREATE CROSS ' +
      'CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP CURRENT_USER DATABASE ' +
      'DEFAULT DELETE DESC DISTINCT DROP ELSE END EXCEPT EXEC EXECUTE EXISTS EXIT ' +
      'EXTERNAL FULL FROM FULLTEXT GO GRANT GROUP HAVING HOLDLOCK IDENTITY IF IN ' +
      'INDEX INNER INSERT INTERSECT INTO IS JOIN KEY LEFT LIKE NOCHECK NOLOCK NOT ' +
      'NULL OF OFF ON OPEN OPTION OR ORDER OUTER OVER PERCENT PIVOT PRIMARY PRINT ' +
      'PROC PROCEDURE PUBLIC RAISERROR READ READTEXT REPLICATION RESTORE RESTRICT ' +
      'RETURN REVOKE RIGHT ROLLBACK ROWCOUNT ROWGUIDCOL ROWLOCK ROWS RULE SAVE ' +
      'SCHEMA SECURITYAUDIT SELECT SEMANTICKEYPHRASETABLE SET SETUSER SHUTDOWN ' +
      'SOME STATISTICS TABLE TEXTSIZE THEN TO TOP TRAN TRANSACTION TRIGGER ' +
      'TRUNCATE TRY_CONVERT TSEQUAL UNION UNIQUE UPDATE UPDATETEXT USE USER ' +
      'VALUES VARYING VIEW WHEN WHERE WHILE WITH WRITETEXT APPLY MERGE OUTPUT ' +
      'OFFSET FETCH NEXT ONLY TIES FILTER DECLARE').split(' ');
    var m = {};
    for (var i = 0; i < list.length; i++) m[list[i]] = true;
    return m;
  })();

  // Additive post-pass: stamps `kind` on every token. Never mutates the
  // token stream itself (t/v/s/e) nor the attached .errors property.
  function classify(tokens) {
    for (var i = 0; i < tokens.length; i++) {
      var t = tokens[i];
      if (t.t === 'ws') t.kind = 'whitespace';
      else if (t.t === 'comment') t.kind = t.v.charAt(1) === '*' ? 'block_comment' : 'line_comment';
      else if (t.t === 'string') t.kind = 'string';
      else if (t.t === 'number') t.kind = 'number';
      else if (t.t === 'word') {
        t.kind = t.quoted ? 'quoted_identifier'
          : t.bracketed ? 'bracketed_identifier'
            : SYNTAX_KEYWORDS[t.v.toUpperCase()] ? 'keyword' : 'identifier';
      } else t.kind = 'operator'; // punct
    }
    return tokens;
  }

  function tokenize(src) {
    var tokens = [];
    var errors = [];
    var parenStack = [];
    var i = 0;
    var n = src.length;

    // Cap an unterminated token's highlight span at end of line so one bad
    // quote doesn't paint the rest of a long script red.
    function errEnd(from) {
      var eol = src.indexOf('\n', from);
      return eol < 0 ? n : eol;
    }

    while (i < n) {
      var c = src[i];

      // whitespace
      if (/\s/.test(c)) {
        var j = i;
        while (j < n && /\s/.test(src[j])) j++;
        tokens.push({ t: 'ws', v: src.slice(i, j), s: i, e: j });
        i = j;
        continue;
      }

      // line comment
      if (c === '-' && src[i + 1] === '-') {
        var j2 = i;
        while (j2 < n && src[j2] !== '\n') j2++;
        tokens.push({ t: 'comment', v: src.slice(i, j2), s: i, e: j2 });
        i = j2;
        continue;
      }

      // block comment
      if (c === '/' && src[i + 1] === '*') {
        var ce = src.indexOf('*/', i + 2);
        if (ce < 0) errors.push({ s: i, e: errEnd(i), msg: 'Unterminated block comment' });
        var end = (ce < 0) ? n : ce + 2;
        tokens.push({ t: 'comment', v: src.slice(i, end), s: i, e: end });
        i = end;
        continue;
      }

      // N'...' unicode string, '...' string, "..." quoted identifier
      if (c === 'N' && src[i + 1] === "'") {
        var k = i + 2, kClosed = false;
        while (k < n) {
          if (src[k] === "'") {
            if (src[k + 1] === "'") { k += 2; continue; }
            k++; kClosed = true; break;
          }
          k++;
        }
        if (!kClosed) errors.push({ s: i, e: errEnd(i), msg: 'Unterminated string literal' });
        tokens.push({ t: 'string', v: src.slice(i, k), s: i, e: k });
        i = k;
        continue;
      }
      if (c === "'") {
        var k2 = i + 1, k2Closed = false;
        while (k2 < n) {
          if (src[k2] === "'") {
            if (src[k2 + 1] === "'") { k2 += 2; continue; }
            k2++; k2Closed = true; break;
          }
          k2++;
        }
        if (!k2Closed) errors.push({ s: i, e: errEnd(i), msg: 'Unterminated string literal' });
        tokens.push({ t: 'string', v: src.slice(i, k2), s: i, e: k2 });
        i = k2;
        continue;
      }
      if (c === '"') {
        var qe = src.indexOf('"', i + 1);
        if (qe < 0) errors.push({ s: i, e: errEnd(i), msg: 'Unterminated quoted identifier' });
        var k3 = (qe < 0) ? n : qe + 1;
        tokens.push({ t: 'word', v: src.slice(i, k3), s: i, e: k3, quoted: true });
        i = k3;
        continue;
      }
      // [bracketed identifier]
      if (c === '[') {
        var be = src.indexOf(']', i + 1);
        if (be < 0) errors.push({ s: i, e: errEnd(i), msg: 'Unterminated [bracketed identifier]' });
        var k4 = (be < 0) ? n : be + 1;
        tokens.push({ t: 'word', v: src.slice(i, k4), s: i, e: k4, bracketed: true });
        i = k4;
        continue;
      }

      // number
      if (isDigit(c) || (c === '.' && isDigit(src[i + 1] || ''))) {
        var m = i;
        while (m < n && /[0-9.a-fA-FxX]/.test(src[m])) m++;
        tokens.push({ t: 'number', v: src.slice(i, m), s: i, e: m });
        i = m;
        continue;
      }

      // word / identifier / keyword
      if (isWordStart(c)) {
        var m2 = i;
        while (m2 < n && isWordChar(src[m2])) m2++;
        tokens.push({ t: 'word', v: src.slice(i, m2), s: i, e: m2 });
        i = m2;
        continue;
      }

      // two-char operators
      var two = src.substr(i, 2);
      if (TWO_CHAR_OPS.indexOf(two) >= 0) {
        tokens.push({ t: 'punct', v: two, s: i, e: i + 2 });
        i += 2;
        continue;
      }

      // single-char punctuation / operators (+ tier-1 paren/bracket balance)
      if (c === '(') parenStack.push(i);
      else if (c === ')') {
        if (parenStack.length) parenStack.pop();
        else errors.push({ s: i, e: i + 1, msg: "Unmatched ')'" });
      } else if (c === ']') {
        errors.push({ s: i, e: i + 1, msg: "Unmatched ']'" });
      }
      tokens.push({ t: 'punct', v: c, s: i, e: i + 1 });
      i++;
    }
    while (parenStack.length) {
      var po = parenStack.pop();
      errors.push({ s: po, e: po + 1, msg: "Unclosed '('" });
    }
    classify(tokens);
    tokens.errors = errors; // attached property; significant() drops it, parser reads it first
    return tokens;
  }

  // significant tokens = everything except whitespace and comments
  function significant(tokens) {
    return tokens.filter(function (t) { return t.t !== 'ws' && t.t !== 'comment'; });
  }

  root.SQVIZ = root.SQVIZ || {};
  root.SQVIZ.tokenize = tokenize;
  root.SQVIZ.significant = significant;
})(typeof globalThis !== 'undefined' ? globalThis : window);