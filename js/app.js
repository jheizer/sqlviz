/* SQL Viz — app wiring: toolbar, panes, samples, highlight overlay,
 * tier-1 syntax-error marks (red) + issue badge. */
(function (root) {
  'use strict';

  var S = root.SQVIZ;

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

  function esc(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function $(id) { return document.getElementById(id); }

  /* ------- highlight + error overlay (ranges: parser.js / tokenizer.js) ------- */

  /* Merge gold highlight ranges and red error ranges into non-overlapping
   * marked segments (on overlap the error wins). Uncovered gaps stay plain
   * text — paintHighlight fills them in. */
  function mergeRanges(a, b) {
    var all = a.concat(b);
    if (!all.length) return [];
    var pts = [];
    all.forEach(function (r) {
      if (pts.indexOf(r.s) < 0) pts.push(r.s);
      if (pts.indexOf(r.e) < 0) pts.push(r.e);
    });
    pts.sort(function (x, y) { return x - y; });
    var out = [];
    for (var i = 0; i + 1 < pts.length; i++) {
      var p = pts[i], q = pts[i + 1];
      var covering = all.filter(function (r) { return r.s <= p && r.e >= q; });
      if (!covering.length) continue; // gap between marks -> plain text
      var cls = 'hl', title = '';
      for (var ci = 0; ci < covering.length; ci++) {
        if (covering[ci].cls === 'err') { cls = 'err'; title = covering[ci].title || ''; break; }
        if (!title && covering[ci].title) title = covering[ci].title;
      }
      var last = out[out.length - 1];
      if (last && last.e === p && last.cls === cls) last.e = q; // merge contiguous
      else out.push({ s: p, e: q, cls: cls, title: title });
    }
    return out;
  }

  function paintHighlight(src, ranges) {
    var html = '';
    var pos = 0;
    ranges.forEach(function (r) {
      if (r.s > pos) html += esc(src.slice(pos, r.s));
      var seg = esc(src.slice(r.s, r.e));
      if (r.cls === 'err') {
        html += '<mark class="err" title="' + esc(r.title || '') + '">' + seg + '</mark>';
      } else {
        html += '<mark>' + seg + '</mark>';
      }
      pos = r.e;
    });
    html += esc(src.slice(pos));
    el.hlInner.innerHTML = html + '\n';
  }

  function currentGoldRanges() {
    if (!state.model || !state.selectedNodeId || !state.diagram) return [];
    var node = null;
    state.diagram.nodes.forEach(function (n) { if (n.id === state.selectedNodeId) node = n; });
    return node ? S.highlightRanges(state.model, node) : [];
  }

  function repaint() {
    if (!state.model) { el.hlInner.innerHTML = ''; return; }
    paintHighlight(state.model.src, mergeRanges(currentGoldRanges(), errorRanges));
  }

  function clearHighlight() {
    if (el.sql.value) paintHighlight(el.sql.value, []);
    else el.hlInner.innerHTML = '';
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
    } catch (err) {
      errorRanges = [];
      updateErrBadge();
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
      paintHighlight(el.sql.value, mergeRanges([], errorRanges));
      syncScroll();
      el.status.textContent = 'SQL formatted (keywords uppercased, indented). Press Parse / Render to refresh the diagram.';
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