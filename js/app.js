/* SQL Viz — app wiring: toolbar, panes, samples, highlight overlay,
 * tier-1 syntax-error marks (red) + issue badge, syntax coloring. */
(function (root) {
  'use strict';

  var S = root.SQVIZ;

  // overlay painting + range merging live in js/highlight.js (pure + testable)
  var esc = S.esc;
  var mergeRanges = S.mergeRanges;
  var paintHighlight = S.paintHighlight;

  var state = {
    model: null,
    diagram: null,
    rendered: null,
    selectedNodeId: null
  };

  var el = {};

  var liveTimer = null;

  // tier-1 lexer errors as paint ranges: {s, e, cls:'err', title}
  var errorRanges = [];

  function $(id) { return document.getElementById(id); }

  /* ------- highlight + error overlay (ranges: parser.js / tokenizer.js /
   * highlight.js — mergeRanges + paintHighlight are imported above) ------- */

  /* syntax coloring ranges for the parsed model (keywords / strings /
   * comments / numbers); empty until a successful render. */
  function currentSyntaxRanges() {
    return state.model && state.model.tokens ? S.syntaxRanges(state.model.tokens) : [];
  }

  function currentGoldRanges() {
    if (!state.model || !state.selectedNodeId || !state.diagram) return [];
    var node = null;
    state.diagram.nodes.forEach(function (n) { if (n.id === state.selectedNodeId) node = n; });
    return node ? S.highlightRanges(state.model, node) : [];
  }

  function repaint() {
    if (!state.model) { el.hlInner.innerHTML = ''; return; }
    el.hlInner.innerHTML =
      paintHighlight(state.model.src, mergeRanges(currentGoldRanges(), errorRanges, currentSyntaxRanges())) + '\n';
  }

  // typing path: color the typed/pasted text immediately. Measured: ~36ms
  // full pass at 1000 lines (77KB) — fine pasted, laggy per keystroke, so
  // beyond ~1000 lines paint plain instantly and color when typing pauses.
  var LARGE_SYNTAX_CHARS = 60000; // ~1000 lines
  var syntaxTimer = null;

  function clearHighlight() {
    var text = el.sql.value;
    if (!text) { el.hlInner.innerHTML = ''; return; }
    if (text.length > LARGE_SYNTAX_CHARS) {
      el.hlInner.innerHTML = paintHighlight(text, []) + '\n';
      if (syntaxTimer) clearTimeout(syntaxTimer);
      syntaxTimer = setTimeout(function () {
        syntaxTimer = null;
        if (el.sql.value === text) {
          el.hlInner.innerHTML = paintHighlight(text, S.syntaxRangesOf(text)) + '\n';
        }
      }, 100);
    } else {
      el.hlInner.innerHTML = paintHighlight(text, S.syntaxRangesOf(text)) + '\n';
    }
  }

  // map lexer {s,e,msg} to paint ranges with line-numbered tooltips
  function errorRangesFrom(src, rawErrors) {
    return (rawErrors || []).map(function (er) {
      var line = src.slice(0, er.s).split('\n').length;
      return { s: er.s, e: er.e, cls: 'err', title: 'line ' + line + ': ' + er.msg };
    });
  }

  function updateErrBadge() {
    var badge = $('err-badge');
    if (!badge) return;
    if (!errorRanges.length) { badge.hidden = true; return; }
    badge.hidden = false;
    badge.textContent = '\u26A0 ' + errorRanges.length;
    var sorted = errorRanges.slice().sort(function (a, b) { return a.s - b.s; });
    var lines = sorted.slice(0, 8).map(function (r) { return '\u2022 ' + r.title; });
    if (sorted.length > 8) lines.push('\u2022 and ' + (sorted.length - 8) + ' more');
    badge.title = sorted.length + ' syntax issue' + (sorted.length === 1 ? '' : 's') +
      ' (click to jump to the first):\n' + lines.join('\n');
  }

  function highlightNode(node, noScroll) {
    if (!state.model) return;
    state.selectedNodeId = node.id;
    var ranges = S.highlightRanges(state.model, node);
    repaint(); // gold + red error marks together
    // visually mark selected box
    if (state.rendered && state.rendered.nodeEls) {
      Object.keys(state.rendered.nodeEls).forEach(function (id) {
        state.rendered.nodeEls[id].classList.toggle('selected', id === node.id);
      });
    }
    var status = ranges.length
      ? 'Highlighted ' + ranges.length + ' region' + (ranges.length === 1 ? '' : 's') +
        ' for ' + node.title + (node.alias ? ' (' + node.alias + ')' : '')
      : 'No SQL regions found for ' + node.title + (node.alias ? ' (' + node.alias + ')' : '');
    el.status.textContent = status;
    // scroll SQL pane to first gold highlight (skipped for live re-renders)
    if (!noScroll) {
      var mark = el.hlInner.querySelector('mark:not(.err)');
      if (mark) {
        var top = mark.offsetTop - 70;
        el.sql.scrollTop = Math.max(0, top);
        syncScroll();
      }
    }
  }

  /* ------- cursor → box reverse highlight -------
   * Caret on a table/view/CTE name or alias in the SQL pane lights the
   * matching diagram box with the same gold "lit" visual box-click uses
   * (CSS: .dnode.cursor-lit mirrors .dnode.selected). Resolution is pure
   * (js/cursor.js); the class is independent of box selection state, so
   * the box → SQL direction, gold ranges and the #hl overlay stay
   * untouched, and lighting a box never feeds back into the caret logic. */
  var cursorTimer = null;
  var cursorLitId = null;

  function clearCursorLit() {
    if (cursorLitId && state.rendered && state.rendered.nodeEls) {
      var prev = state.rendered.nodeEls[cursorLitId];
      if (prev) prev.classList.remove('cursor-lit');
    }
    cursorLitId = null;
  }

  function updateCursorHighlight() {
    if (cursorTimer) { clearTimeout(cursorTimer); cursorTimer = null; }
    clearCursorLit();
    if (!state.diagram || !state.rendered || !state.rendered.nodeEls) return;
    var resolved;
    try {
      // reuse the already-parsed model when it matches the pane text (free)
      resolved = S.tableAtCursor(el.sql.value, el.sql.selectionStart,
        state.model && state.model.src === el.sql.value ? state.model : null);
    } catch (e) { return; } // the resolver must never break the app
    if (!resolved) return;
    var node = S.nodeForTable(state.diagram, resolved);
    if (!node || !state.rendered.nodeEls[node.id]) return;
    cursorLitId = node.id;
    state.rendered.nodeEls[node.id].classList.add('cursor-lit');
  }

  function scheduleCursorHighlight() {
    if (cursorTimer) clearTimeout(cursorTimer);
    cursorTimer = setTimeout(updateCursorHighlight, 100);
  }

  /* ---------------- render pipeline ---------------- */

  function doRender(live) {
    var text = el.sql.value;
    try {
      state.model = S.parseScript(text);
      errorRanges = errorRangesFrom(text, state.model.errors);
      updateErrBadge();
      state.diagram = S.buildDiagram(state.model);
      state.rendered = S.renderDiagram(el.diagram, state.model, state.diagram, {
        onNodeClick: highlightNode
      });
      var nTables = state.diagram.nodes.filter(function (n) {
        return n.kind === 'table' || n.kind === 'view' || n.kind === 'cte' || n.kind === 'tvf';
      }).length;
      var nExpr = state.diagram.nodes.length - nTables;
      var msg = '';
      if (!state.diagram.nodes.length) {
        msg = 'No tables/queries found — paste a SELECT or CREATE TABLE script, then Parse / Render.';
      } else {
        msg = nTables + ' table/view box' + (nTables === 1 ? '' : 'es') + ', ' +
          nExpr + ' apply/subquery box' + (nExpr === 1 ? '' : 'es') + ', ' +
          state.diagram.edges.length + ' edge' + (state.diagram.edges.length === 1 ? '' : 's') + '.';
      }
      el.status.textContent = msg + (live ? ' · live' : '');
      var keepId = state.selectedNodeId;
      repaint();
      if (keepId) {
        var keepNode = null;
        state.diagram.nodes.forEach(function (n) { if (n.id === keepId) keepNode = n; });
        if (keepNode) {
          highlightNode(keepNode, true);
          if (live) el.status.textContent += ' · live';
        } else {
          state.selectedNodeId = null;
        }
      }
      // renderDiagram rebuilt the box elements — re-apply the cursor-lit box
      updateCursorHighlight();
    } catch (err) {
      errorRanges = [];
      updateErrBadge();
      clearCursorLit();
      el.status.textContent = 'Parse error: ' + err.message;
      el.diagram.innerHTML = '<div class="diagram-error">Could not parse this script: ' + esc(err.message) + '</div>';
    }
  }

  function doFormat() {
    try {
      el.sql.value = S.formatSQL(el.sql.value);
      // lexer errors are offset-based only: refresh against the new text;
      // gold highlights stay cleared (their ranges belong to the old text)
      errorRanges = errorRangesFrom(el.sql.value, S.tokenize(el.sql.value).errors);
      updateErrBadge();
      el.hlInner.innerHTML =
        paintHighlight(el.sql.value, mergeRanges([], errorRanges, S.syntaxRangesOf(el.sql.value))) + '\n';
      syncScroll();
      el.status.textContent = 'SQL formatted (keywords uppercased, indented). Press Parse / Render to refresh the diagram.';
      scheduleCursorHighlight(); // caret offset now points into the new text
    } catch (err) {
      el.status.textContent = 'Format error: ' + err.message;
    }
  }

  /* ---------------- overlay scroll sync ---------------- */

  function syncScroll() {
    el.hl.scrollTop = el.sql.scrollTop;
    el.hl.scrollLeft = el.sql.scrollLeft;
  }

  /* ---------------- init ---------------- */

  function init() {
    el.sql = $('sql');
    el.hl = $('hl');
    el.hlInner = $('hl-inner');
    el.diagram = $('diagram');
    el.status = $('status');
    $('btn-render').addEventListener('click', function () { doRender(); });
    $('btn-format').addEventListener('click', doFormat);
    $('btn-reset').addEventListener('click', function () {
      S.clearPositions();
      if (state.model) {
        state.diagram = S.buildDiagram(state.model);
        state.rendered = S.renderDiagram(el.diagram, state.model, state.diagram, { onNodeClick: highlightNode });
      }
      el.status.textContent = 'Layout reset.';
      scheduleCursorHighlight(); // boxes were rebuilt — re-apply the lit one
    });
    $('err-badge').addEventListener('click', function () {
      var mark = el.hlInner.querySelector('mark.err');
      if (mark) {
        el.sql.scrollTop = Math.max(0, mark.offsetTop - 70);
        syncScroll();
      }
    });

    // diagram zoom: toolbar buttons + Ctrl/Cmd+wheel anchored at the cursor
    var pane = el.diagram.parentElement; // #diagram-pane is the scroll container
    $('zoom-in').addEventListener('click', function () { S.zoomBy(1.2); });
    $('zoom-out').addEventListener('click', function () { S.zoomBy(1 / 1.2); });
    $('zoom-fit').addEventListener('click', function () { S.zoomToFit(); });
    pane.addEventListener('wheel', function (ev) {
      if (!(ev.ctrlKey || ev.metaKey)) return; // plain wheel scrolls normally
      ev.preventDefault();
      var r = pane.getBoundingClientRect();
      S.zoomBy(ev.deltaY < 0 ? 1.1 : 1 / 1.1,
        { x: ev.clientX - r.left, y: ev.clientY - r.top });
    }, { passive: false });

    // embedded sample text (no dropdown UI — removed per review); works from
    // file:// with no fetch. The first embedded sample is the page default.
    var samples = S.SAMPLES || {};

    el.sql.addEventListener('input', function () {
      clearHighlight(); // offsets are stale after edits; fresh errors land with the debounced re-render
      if (liveTimer) clearTimeout(liveTimer);
      liveTimer = setTimeout(function () {
        liveTimer = null;
        doRender(true);
      }, 350);
    });
    // cursor → box reverse highlight: caret movement re-resolves the table
    // under the caret (debounced) and lights its diagram box
    ['keyup', 'click', 'select', 'input'].forEach(function (evt) {
      el.sql.addEventListener(evt, scheduleCursorHighlight);
    });
    el.sql.addEventListener('scroll', syncScroll);
    el.sql.addEventListener('keydown', function (ev) {
      if (ev.key === 'Tab') {
        ev.preventDefault();
        var s = el.sql.selectionStart, e = el.sql.selectionEnd;
        el.sql.value = el.sql.value.slice(0, s) + '    ' + el.sql.value.slice(e);
        el.sql.selectionStart = el.sql.selectionEnd = s + 4;
        clearHighlight();
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
        ev.preventDefault();
        doRender();
      }
    });

    // pane splitter
    var splitter = $('splitter');
    var sqlPane = $('sql-pane');
    var draggingSplit = false;
    splitter.addEventListener('pointerdown', function (ev) {
      draggingSplit = true;
      splitter.setPointerCapture(ev.pointerId);
      ev.preventDefault();
    });
    splitter.addEventListener('pointermove', function (ev) {
      if (!draggingSplit) return;
      var h = window.innerHeight - ev.clientY;
      h = Math.max(120, Math.min(window.innerHeight - 200, h));
      sqlPane.style.height = h + 'px';
      syncScroll();
    });
    splitter.addEventListener('pointerup', function () { draggingSplit = false; });

    // default text: the first embedded sample loads when the page opens
    var sampleNames = Object.keys(samples);
    if (sampleNames.length) {
      el.sql.value = samples[sampleNames[0]];
    }
    clearHighlight();
    doRender();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);