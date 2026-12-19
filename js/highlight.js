/* SQL Viz — syntax highlighting: token kinds -> overlay paint ranges/spans
 * (browser-global, zero deps). Pure functions over tokenizer output — no
 * DOM — so tools/test.js exercises the exact code paths the app uses;
 * app.js owns the DOM (#hl overlay) and delegates painting here.
 *
 * Colored categories: keywords, string literals, comments (line + block),
 * numbers. Identifiers, punctuation and whitespace stay plain. Red is
 * reserved for tier-1 error marks (cls 'err') and is never emitted here. */
(function (root) {
  'use strict';
  var S = root.SQVIZ || (root.SQVIZ = {});

  // token kind -> overlay span class (only these categories are colored)
  var KIND_CLASS = {
    keyword: 'tk-keyword',
    string: 'tk-string',
    line_comment: 'tk-comment',
    block_comment: 'tk-comment',
    number: 'tk-number'
  };

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // colored paint ranges from classified tokens: {s, e, cls:'tk-*', title}.
  // Tokens come from a single left-to-right scan, so the result is already
  // sorted and non-overlapping.
  function syntaxRanges(tokens) {
    var out = [];
    for (var i = 0; i < tokens.length; i++) {
      var cls = KIND_CLASS[tokens[i].kind];
      if (cls) out.push({ s: tokens[i].s, e: tokens[i].e, cls: cls, title: '' });
    }
    return out;
  }

  // tokenize + classify + ranges in one call (typing / format paths)
  function syntaxRangesOf(src) {
    return syntaxRanges(S.tokenize(src));
  }

  // range priority on overlap: tier-1 errors win, then gold selection,
  // then syntax colors. Gold ranges are legacy {s, e} with no cls — treat
  // missing cls as 'hl' so they outrank syntax.
  function rangeRank(cls) {
    if (cls === 'err') return 3;
    if (cls === 'hl' || cls == null) return 2;
    return 1; // tk-* syntax classes
  }

  // Merge gold highlight ranges, red error ranges and (optionally) syntax
  // ranges into non-overlapping marked segments; on overlap err > hl > tk-*.
  // With only (a, b) supplied the result is identical to the legacy
  // two-arg merge this replaces. Uncovered gaps stay plain text —
  // paintHighlight fills them in.
  //
  // Boundary sweep: every range endpoint is a boundary point, so at point p
  // the ranges covering [p, q) are exactly the started-and-not-ended ones —
  // no per-point scan of the full range list (the legacy indexOf/filter
  // version was O(n^2) and choked on thousands of syntax ranges).
  function mergeRanges(a, b, c) {
    var all = a.concat(b);
    if (c && c.length) all = all.concat(c);
    if (!all.length) return [];
    var pts = [];
    var seen = {};
    all.forEach(function (r) {
      if (!seen[r.s]) { seen[r.s] = 1; pts.push(r.s); }
      if (!seen[r.e]) { seen[r.e] = 1; pts.push(r.e); }
    });
    pts.sort(function (x, y) { return x - y; });
    var sorted = all.slice().sort(function (r1, r2) { return r1.s - r2.s || r1.e - r2.s; });
    var si = 0;
    var active = [];
    var out = [];
    for (var i = 0; i + 1 < pts.length; i++) {
      var p = pts[i], q = pts[i + 1];
      while (si < sorted.length && sorted[si].s <= p) { active.push(sorted[si]); si++; }
      active = active.filter(function (r) { return r.e > p; });
      if (!active.length) continue; // gap between marks -> plain text
      var best = active[0];
      var hasErr = false, errTitle = '', firstTitle = '';
      for (var ci = 0; ci < active.length; ci++) {
        var r = active[ci];
        if (r.cls === 'err') {
          if (!hasErr) { hasErr = true; errTitle = r.title || ''; }
        } else if (!firstTitle && r.title) {
          firstTitle = r.title;
        }
        if (rangeRank(r.cls) > rangeRank(best.cls)) best = r;
      }
      var cls = best.cls || 'hl'; // legacy gold ranges carry no cls
      var title = hasErr ? errTitle : firstTitle;
      var last = out[out.length - 1];
      if (last && last.e === p && last.cls === cls) last.e = q; // merge contiguous
      else out.push({ s: p, e: q, cls: cls, title: title });
    }
    return out;
  }

  // Build the #hl-inner overlay HTML for src: err -> <mark class="err">,
  // gold -> <mark>, tk-* -> <span class="tk-*">, gaps -> plain escaped text.
  // Spans (not marks) keep highlightNode's mark:not(.err) scroll target and
  // the err-badge's mark.err jump target unaffected. Returns the string;
  // callers assign it (+ trailing '\n') to #hl-inner.
  function paintHighlight(src, ranges) {
    var html = '';
    var pos = 0;
    ranges.forEach(function (r) {
      if (r.s > pos) html += esc(src.slice(pos, r.s));
      var seg = esc(src.slice(r.s, r.e));
      if (r.cls === 'err') {
        html += '<mark class="err" title="' + esc(r.title || '') + '">' + seg + '</mark>';
      } else if (r.cls && r.cls.indexOf('tk-') === 0) {
        html += '<span class="' + r.cls + '">' + seg + '</span>';
      } else {
        html += '<mark>' + seg + '</mark>';
      }
      pos = r.e;
    });
    html += esc(src.slice(pos));
    return html;
  }

  S.esc = esc;
  S.syntaxRanges = syntaxRanges;
  S.syntaxRangesOf = syntaxRangesOf;
  S.mergeRanges = mergeRanges;
  S.paintHighlight = paintHighlight;
})(typeof globalThis !== 'undefined' ? globalThis : window);