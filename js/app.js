/* SQL Viz — app wiring: toolbar, panes, samples, highlight overlay. */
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

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function $(id) { return document.getElementById(id); }

  /* ---------------- highlight (ranges come from parser.js) ---------------- */

  function paintHighlight(src, ranges) {
    var html = '';
    var pos = 0;
    ranges.forEach(function (r) {
      html += esc(src.slice(pos, r.s));
      html += '<mark>' + esc(src.slice(r.s, r.e)) + '</mark>';
      pos = r.e;
    });
    html += esc(src.slice(pos));
    el.hlInner.innerHTML = html + '\n';
  }

  function clearHighlight() {
    if (el.sql.value) paintHighlight(el.sql.value, []);
    else el.hlInner.innerHTML = '';
  }

  function highlightNode(node, noScroll) {
    if (!state.model) return;
    state.selectedNodeId = node.id;
    var ranges = S.highlightRanges(state.model, node);
    paintHighlight(state.model.src, ranges);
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
    // scroll SQL pane to first highlight (skipped for live re-renders)
    if (!noScroll) {
      var mark = el.hlInner.querySelector('mark');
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
      clearHighlight();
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
      saveDraft();
    } catch (err) {
      el.status.textContent = 'Parse error: ' + err.message;
      el.diagram.innerHTML = '<div class="diagram-error">Could not parse this script: ' + esc(err.message) + '</div>';
    }
  }

  function doFormat() {
    try {
      el.sql.value = S.formatSQL(el.sql.value);
      clearHighlight();
      syncScroll();
      saveDraft();
      el.status.textContent = 'SQL formatted (keywords uppercased, indented). Press Parse / Render to refresh the diagram.';
    } catch (err) {
      el.status.textContent = 'Format error: ' + err.message;
    }
  }

  /* ---------------- draft persistence ---------------- */

  var DRAFT_KEY = 'sqlviz.draft.v1';
  function saveDraft() {
    try { localStorage.setItem(DRAFT_KEY, el.sql.value); } catch (e) { /* ignore */ }
  }
  function loadDraft() {
    try { return localStorage.getItem(DRAFT_KEY); } catch (e) { return null; }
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
    el.sampleSelect = $('sample-select');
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

    // samples dropdown (embedded so it works from file:// with no fetch)
    var samples = S.SAMPLES || {};
    Object.keys(samples).forEach(function (name) {
      var opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      el.sampleSelect.appendChild(opt);
    });
    el.sampleSelect.addEventListener('change', function () {
      var name = el.sampleSelect.value;
      if (samples[name]) {
        el.sql.value = samples[name];
        clearHighlight();
        doRender();
        saveDraft();
      }
    });

    el.sql.addEventListener('input', function () {
      clearHighlight(); // offsets are stale after edits
      saveDraft();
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

    // restore draft or first sample
    var draft = loadDraft();
    var sampleNames = Object.keys(samples);
    if (draft && draft.trim()) {
      el.sql.value = draft;
    } else if (sampleNames.length) {
      el.sql.value = samples[sampleNames[0]];
      el.sampleSelect.value = sampleNames[0];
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