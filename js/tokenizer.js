/* SQL Viz — T-SQL tokenizer (browser-global, no deps).
 * Emits tokens with absolute character offsets so the parser and the
 * highlighter can map back into the original text.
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

  function tokenize(src) {
    var tokens = [];
    var i = 0;
    var n = src.length;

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
        var end = src.indexOf('*/', i + 2);
        end = (end < 0) ? n : end + 2;
        tokens.push({ t: 'comment', v: src.slice(i, end), s: i, e: end });
        i = end;
        continue;
      }

      // N'...' unicode string, '...' string, "..." quoted identifier
      if (c === 'N' && src[i + 1] === "'") {
        var k = i + 2;
        while (k < n) {
          if (src[k] === "'") {
            if (src[k + 1] === "'") { k += 2; continue; }
            k++; break;
          }
          k++;
        }
        tokens.push({ t: 'string', v: src.slice(i, k), s: i, e: k });
        i = k;
        continue;
      }
      if (c === "'") {
        var k2 = i + 1;
        while (k2 < n) {
          if (src[k2] === "'") {
            if (src[k2 + 1] === "'") { k2 += 2; continue; }
            k2++; break;
          }
          k2++;
        }
        tokens.push({ t: 'string', v: src.slice(i, k2), s: i, e: k2 });
        i = k2;
        continue;
      }
      if (c === '"') {
        var k3 = i + 1;
        while (k3 < n && src[k3] !== '"') k3++;
        k3 = Math.min(k3 + 1, n);
        tokens.push({ t: 'word', v: src.slice(i, k3), s: i, e: k3, quoted: true });
        i = k3;
        continue;
      }
      // [bracketed identifier]
      if (c === '[') {
        var k4 = src.indexOf(']', i + 1);
        k4 = (k4 < 0) ? n : k4 + 1;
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

      // single-char punctuation / operators
      tokens.push({ t: 'punct', v: c, s: i, e: i + 1 });
      i++;
    }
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