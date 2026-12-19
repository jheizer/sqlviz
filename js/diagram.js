/* SQL Viz — diagram model builder + renderer.
 * Builds nodes/edges from a parsed model (one layout section per top-level
 * query), renders HTML boxes over an SVG edge layer, supports dragging with
 * localStorage persistence, and click-to-highlight callbacks.
 */
(function (root) {
  'use strict';

  var S = root.SQVIZ;

  var NODE_W = 264;
  var HEADER_H = 34;
  var ROW_H = 20;
  var MAX_ROWS = 10;
  var PAD = 10;
  var COL_GAP = 120;      // horizontal gap between table boxes in a row
  var PER_ROW = 5;        // tables per row before wrapping
  var CHILD_GAP = 36;     // vertical gap between a driver and its fanned child row
  var FAN_GAP = 48;       // horizontal gap between child boxes fanned out under a driver
  var SECTION_GAP = 90;   // vertical gap between query sections
  var ORPHAN_COLS = 3;    // columns for the orphan-children grid

  var COLLAPSE_THRESHOLD = 20; // diagram renders >= this many table boxes -> header-only

  // schema-object boxes (the ones that can collapse to their title bar);
  // apply/subquery boxes carry expressions, never column rows
  var TABLE_BOX_KINDS = { table: true, view: true, cte: true, tvf: true };
  function isTableBox(node) {
    return !!(node && TABLE_BOX_KINDS[node.kind]);
  }

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function nodeHeight(node) {
    // collapsed (header-only) table boxes: title bar only, no column rows
    if (node.collapsed && isTableBox(node)) return HEADER_H;
    if (node.kind === 'apply' || node.kind === 'subquery') {
      var lines = Math.max(1, Math.ceil((node.expr || '').length / 34));
      lines = Math.min(lines, 5);
      var h = HEADER_H + 14 + lines * 17 + PAD;
      if (node.selectedCols && node.selectedCols.length) h += 17;
      return h;
    }
    var colCount = (node.cols && node.cols.length) ||
                   (node.selectedCols && node.selectedCols.length) || 1;
    var rows = Math.max(1, Math.min(colCount, MAX_ROWS));
    return HEADER_H + 8 + rows * ROW_H + PAD;
  }

  /* ---------------- per-block layout ----------------
   * Runs after the collapse decision so box heights are final: tables go
   * into a grid (PER_ROW per row), apply/subquery children fan out in one
   * row under their driver box, orphans fill a side grid, and a collision
   * net guarantees no overlaps. Returns the y where the next query section
   * starts. */
  function layoutBlock(plan, nodes, sectionY) {
    var blockTables = plan.blockTables;
    var blockChildren = plan.blockChildren;
    var kidsByDriver = plan.kidsByDriver;
    var tableRowCount = Math.ceil(blockTables.length / PER_ROW);
    blockTables.forEach(function (n, idx) {
      n._col = idx % PER_ROW;
      n._row = Math.floor(idx / PER_ROW);
    });
    var rowHeights = [];
    var r;
    for (r = 0; r < tableRowCount; r++) rowHeights[r] = 0;
    blockTables.forEach(function (t) {
      var h = t.h;
      var ks = kidsByDriver[t.id] || [];
      // children fan out in ONE row under the driver, so the row only grows by
      // the gap + the tallest child (not the sum of every child's height)
      if (ks.length) h += CHILD_GAP + Math.max.apply(null, ks.map(function (k) { return k.h; }));
      if (h > rowHeights[t._row]) rowHeights[t._row] = h;
    });
    var rowYs = [];
    var acc = sectionY;
    for (r = 0; r < tableRowCount; r++) {
      rowYs[r] = acc;
      acc += rowHeights[r] + SECTION_GAP;
    }
    blockTables.forEach(function (t) {
      t.x = 48 + t._col * (NODE_W + COL_GAP);
      t.y = rowYs[t._row] != null ? rowYs[t._row] : sectionY;
    });
    var orphans = kidsByDriver['_orphans'] || [];
    var contentBottom = acc;
    if (orphans.length) {
      var orphanTop = Math.max(acc, sectionY);
      var colHeights = [];
      var oc;
      for (oc = 0; oc < ORPHAN_COLS; oc++) colHeights[oc] = 0;
      orphans.forEach(function (k, i) {
        var c = i % ORPHAN_COLS;
        k.x = 48 + c * (NODE_W + 60);
        k.y = orphanTop + colHeights[c];
        colHeights[c] += k.h + CHILD_GAP;
      });
      contentBottom = orphanTop + Math.max.apply(null, colHeights);
    }
    // fan children out horizontally in one row under their driver (orphans are
    // placed first so a driver that is itself an orphan child has final coords)
    Object.keys(kidsByDriver).forEach(function (key) {
      if (key === '_orphans') return;
      var drv = null;
      nodes.forEach(function (n) { if (n.id === key) drv = n; });
      if (!drv) return;
      var kids = kidsByDriver[key];
      var totalW = kids.length * NODE_W + (kids.length - 1) * FAN_GAP;
      // center the fan under the driver, but keep it on-canvas (never left of 48)
      var fanLeft = Math.max(48, drv.x + drv.w / 2 - totalW / 2);
      var y = drv.y + drv.h + CHILD_GAP;
      kids.forEach(function (k, i) {
        k.x = fanLeft + i * (NODE_W + FAN_GAP);
        k.y = y;
      });
      var bottom = y + Math.max.apply(null, kids.map(function (k) { return k.h; }));
      if (bottom > contentBottom) contentBottom = bottom;
    });

    // --- collision-resolution safety net: guarantee no overlaps ---
    var sectionNodes = blockTables.slice();
    blockChildren.forEach(function (ch) { sectionNodes.push(ch.node); });
    for (var iter = 0; iter < 120; iter++) {
      var moved = false;
      for (var i = 0; i < sectionNodes.length; i++) {
        for (var j2 = i + 1; j2 < sectionNodes.length; j2++) {
          var a = sectionNodes[i], b = sectionNodes[j2];
          if (a.x < b.x + b.w && b.x < a.x + a.w &&
              a.y < b.y + b.h && b.y < a.y + a.h) {
            b.y = a.y + a.h + 12;
            moved = true;
          }
        }
      }
      if (!moved) break;
    }

    return contentBottom + SECTION_GAP * 1.5;
  }

  /* ---------------- model -> nodes/edges ---------------- */

  function buildDiagram(model) {
    var nodes = [];
    var edges = [];
    var tableOcc = {};
    var sqCount = 0;

    function lookupCols(fullName) {
      var key = String(fullName).toLowerCase();
      var info = model.columnMap[key];
      if (!info) {
        var last = key.split('.').pop();
        info = model.columnMap[last];
      }
      if (!info) return { cols: [], kind: 'table' };
      return { cols: info.cols || [], kind: info.kind || 'table' };
    }

    function addTableNode(ref, alias, block) {
      var name = ref.full;
      tableOcc[name] = (tableOcc[name] || 0) + 1;
      var info = lookupCols(name);
      var lastPart = String(name).split('.').pop().toLowerCase();
      var isCte = model.cteNames.indexOf(String(name).toLowerCase()) >= 0 ||
                  model.cteNames.indexOf(lastPart) >= 0;
      var node = {
        id: 't:' + String(name).toLowerCase() + ':' + tableOcc[name],
        kind: isCte ? 'cte' : info.kind,
        title: name,
        alias: alias || '',
        cols: info.cols,
        keys: [],
        selectedCols: null,
        x: 0, y: 0, w: NODE_W, h: 0
      };
      if (alias) node.keys.push(alias.toLowerCase());
      node.keys.push(String(name).toLowerCase());
      node.keys.push(lastPart);
      node.highlightable = true;
      if (block && block.selectedCols) {
        var selKey = String(alias || ref.last || name).toLowerCase();
        var sel = block.selectedCols[selKey];
        if (sel && sel.length) node.selectedCols = sel;
      }
      node.h = nodeHeight(node);
      nodes.push(node);
      return node;
    }

    function addExprNode(label, expr, parentId) {
      var id = 'sq:' + (++sqCount);
      var node = {
        id: id,
        kind: (label === 'CROSS APPLY' || label === 'OUTER APPLY') ? 'apply' : 'subquery',
        title: label,
        expr: expr,
        parent: parentId || null,
        x: 0, y: 0, w: NODE_W, h: 0,
        highlightable: true,
        sqlRanges: null
      };
      node.h = nodeHeight(node);
      nodes.push(node);
      return node;
    }

    // one layout section per top-level query block (views are skipped: they
    // only register column info; their own query is not re-drawn)
    var blocks = (model.queries || []).filter(function (b) {
      return !b.isView && (
        (b.fromItems && b.fromItems.length) ||
        (b.joins && b.joins.length) ||
        (b.subqueries && b.subqueries.length) ||
        (b.unions && b.unions.length)
      );
    });

    var blockPlans = []; // per-block layout plans; positioned after the collapse decision

    blocks.forEach(function (main) {
      var firstTableNode = null;
      var lastTableNode = null;
      var blockTables = [];    // table nodes in creation order (row layout)
      var blockChildren = [];  // {node, edgeKind, edgeLabel, driverAliases, fbKind}
      var aliasMap = {};       // lowercase alias/qualifier -> node (this block)
      var nameMap = {};        // lowercase table name / last name part -> node (this block)
      var joinEndpointIds = {};
      var derivedBlocks = [];

      function registerAlias(a, node) {
        if (a) aliasMap[String(a).toLowerCase()] = node;
      }
      // Resolve an ON-clause qualifier (a.id, dbo.a.id, sales.b) to a box node.
      // Explicit aliases win; otherwise fall back to the table's registered full
      // name or last name part so un-aliased joins still connect.
      function resolveQualifier(q) {
        if (!q) return null;
        var parts = String(q).split('.');
        var cands = [parts[0]];
        if (parts.length === 2) cands.push(parts.join('.'));
        if (parts.length > 2) cands.push(parts.slice(0, parts.length - 1).join('.'));
        for (var i = 0; i < cands.length; i++) {
          var c = cands[i].toLowerCase();
          if (aliasMap[c]) return aliasMap[c];
          if (nameMap[c]) return nameMap[c];
        }
        return null;
      }

      function registerNameKeys(node, ref) {
        if (!ref || !ref.full) return;
        var full = String(ref.full).toLowerCase();
        var last = ref.last != null ? String(ref.last).toLowerCase() : full.split('.').pop();
        if (!nameMap[full]) nameMap[full] = node;
        if (!nameMap[last]) nameMap[last] = node;
      }

      main.fromItems.forEach(function (fi) {
        if (fi.kind === 'derived' && fi.ref && fi.ref.block) derivedBlocks.push(fi.ref.block);
      });

      // --- pass 1: plain from items ---
      main.fromItems.forEach(function (fi) {
        if (fi.kind === 'table' && fi.ref) {
          var tn = addTableNode(fi.ref, fi.alias, main);
          registerNameKeys(tn, fi.ref);
          blockTables.push(tn);
          registerAlias(fi.alias, tn);
          if (!firstTableNode) firstTableNode = tn;
          lastTableNode = tn;
        } else if (fi.kind === 'tvf' && fi.ref) {
          var vnode = addTableNode({ full: fi.ref.full, last: fi.ref.last }, fi.alias, main);
          registerNameKeys(vnode, fi.ref);
          vnode.kind = 'tvf';
          blockTables.push(vnode);
          registerAlias(fi.alias, vnode);
          if (!firstTableNode) firstTableNode = vnode;
          lastTableNode = vnode;
        } else if (fi.kind === 'derived' && fi.ref) {
          var dnode = addExprNode('SUBQUERY',
            fi.alias ? 'derived table "' + fi.alias + '"' : 'derived table',
            firstTableNode ? firstTableNode.id : null);
          dnode.block = fi.ref.block;
          dnode.sqlRanges = fi.sqlRange ? [fi.sqlRange]
            : (fi.start != null ? [{ s: fi.start, e: fi.end != null ? fi.end : fi.start }] : null);
          registerAlias(fi.alias, dnode);
          blockChildren.push({
            node: dnode, edgeKind: 'subquery',
            edgeLabel: fi.alias ? 'DERIVED (' + fi.alias + ')' : 'DERIVED TABLE',
            driverAliases: null, fbKind: 'last', isDerived: true
          });
        } else if (fi.kind === 'apply') {
          var exprTxt;
          if (fi.ref && fi.ref.kind === 'tvf') {
            exprTxt = fi.ref.full + (fi.ref.args ? '(' + fi.ref.args + ')' : '()');
          } else if (fi.ref && fi.ref.kind === 'subquery') {
            exprTxt = fi.alias ? 'subquery as ' + fi.alias : 'subquery';
          } else {
            exprTxt = '(expression)';
          }
          var anode = addExprNode(fi.applyType, exprTxt,
            firstTableNode ? firstTableNode.id : null);
          if (fi.ref && fi.ref.kind === 'subquery') anode.block = fi.ref.block;
          anode.sqlRanges = fi.sqlRange ? [fi.sqlRange]
            : (fi.start != null ? [{ s: fi.start, e: fi.end != null ? fi.end : fi.start }] : null);
          anode.alias = fi.alias || '';
          if (main.selectedCols && fi.alias) {
            var selKey = String(fi.alias).toLowerCase();
            if (main.selectedCols[selKey] && main.selectedCols[selKey].length) {
              anode.selectedCols = main.selectedCols[selKey];
            }
          }
          registerAlias(fi.alias, anode);
          blockChildren.push({
            node: anode, edgeKind: 'apply', edgeLabel: fi.applyType,
            driverAliases: fi.correlatedAliases || [], fbKind: 'last'
          });
        }
      });

      // --- pass 2: joins ---
      main.joins.forEach(function (j) {
        if (!j.ref) return;
        var tnode;
        var prevTableNode = lastTableNode; // table joined before this one (fallback driver)
        if (j.ref.kind === 'subquery') {
          tnode = addExprNode('SUBQUERY', 'derived in JOIN',
            firstTableNode ? firstTableNode.id : null);
          tnode.block = j.ref.block;
          tnode.sqlRanges = j.ref.sqlRange ? [j.ref.sqlRange]
            : (j.start != null ? [{ s: j.start, e: j.end }] : null);
          blockChildren.push({
            node: tnode, edgeKind: 'subquery', edgeLabel: 'DERIVED IN JOIN',
            driverAliases: null, fbKind: 'last', isDerived: true
          });
        } else {
          tnode = addTableNode(j.ref, j.alias, main);
          registerNameKeys(tnode, j.ref);
          blockTables.push(tnode);
          lastTableNode = tnode;
        }
        registerAlias(j.alias, tnode);

        var pairs = j.onPairs || [];
        var from = null, to = null;
        if (pairs.length) {
          var leftNode = resolveQualifier(pairs[0].left);
          var rightNode = resolveQualifier(pairs[0].right);
          if (leftNode && rightNode && leftNode !== rightNode) {
            var li = blockTables.indexOf(leftNode);
            var ri = blockTables.indexOf(rightNode);
            if (li >= 0 && ri >= 0 && ri < li) { from = rightNode; to = leftNode; }
            else { from = leftNode; to = rightNode; }
          } else if (leftNode && leftNode !== tnode) { from = leftNode; to = tnode; }
          else if (rightNode && rightNode !== tnode) { from = rightNode; to = tnode; }
        }
        // unresolvable ON clause: chain this table to the one joined before it
        if (!from) from = prevTableNode || firstTableNode;
        if (!to || to === from) to = tnode;
        if (!from || to === from) return; // no self edges
        joinEndpointIds[from.id] = true;
        joinEndpointIds[to.id] = true;
        var keysTxt = '';
        if (pairs.length) {
          keysTxt = pairs.map(function (p) {
            return p.left + ' ' + p.op + ' ' + p.right;
          }).join(' AND ');
        }
        if (!keysTxt && j.usingCols && j.usingCols.length) {
          keysTxt = 'USING (' + j.usingCols.join(', ') + ')';
        }
        // matched column name per endpoint (for column-accurate anchors)
        var fromCol = null, toCol = null;
        pairs.forEach(function (p) {
          var ln = resolveQualifier(p.left), rn = resolveQualifier(p.right);
          if (!fromCol && (ln === from || rn === from)) fromCol = lastPart(ln === from ? p.left : p.right);
          if (!toCol && (ln === to || rn === to)) toCol = lastPart(ln === to ? p.left : p.right);
        });
        if (!fromCol && !toCol && j.usingCols && j.usingCols.length) {
          fromCol = toCol = String(j.usingCols[0]);
        }
        edges.push({ from: from.id, to: to.id, kind: 'join', label: j.joinType, keys: keysTxt,
                     fromCol: fromCol, toCol: toCol });
      });

      // --- pass 3: subqueries (select list / WHERE) + unions ---
      var applyBlocks = [];
      blockChildren.forEach(function (ch) {
        if (ch.edgeKind === 'apply' && ch.node.block) applyBlocks.push(ch.node.block);
      });
      (main.subqueries || []).forEach(function (sb) {
        if (derivedBlocks.indexOf(sb) >= 0) return;
        if (applyBlocks.indexOf(sb) >= 0) return;
        var snippet = '';
        if (sb.start != null && model.src) {
          snippet = model.src.slice(sb.start, Math.min(sb.end, sb.start + 120)).replace(/\s+/g, ' ');
          if (sb.end - sb.start > 120) snippet += ' …';
        }
        var snode = addExprNode('SUBQUERY', snippet || 'subquery',
          firstTableNode ? firstTableNode.id : null);
        snode.block = sb;
        snode.sqlRanges = sb.sqlRange ? [sb.sqlRange]
          : (sb.start != null ? [{ s: sb.start, e: sb.end != null ? sb.end : sb.start }] : null);
        blockChildren.push({
          node: snode, edgeKind: 'subquery', edgeLabel: 'SUBQUERY',
          driverAliases: sb.correlatedAliases || [], fbKind: 'first'
        });
      });
      (main.unions || []).forEach(function (ub) {
        var unode = addExprNode('UNION', 'UNION branch',
          firstTableNode ? firstTableNode.id : null);
        unode.block = ub;
        if (ub.start != null && ub.end != null) unode.sqlRanges = [{ s: ub.start, e: ub.end }];
        blockChildren.push({
          node: unode, edgeKind: 'subquery', edgeLabel: 'UNION',
          driverAliases: null, fbKind: 'first'
        });
      });

      // --- resolve child drivers + edges ---
      var firstExprNode = null;
      blockChildren.forEach(function (ch) {
        if (!firstExprNode) firstExprNode = ch.node;
      });
      blockChildren.forEach(function (ch) {
        var joined = ch.isDerived && joinEndpointIds[ch.node.id];
        var driver = null;
        if (!joined) {
          (ch.driverAliases || []).forEach(function (a) {
            if (!driver) driver = aliasMap[String(a).toLowerCase()] ||
              nameMap[String(a).toLowerCase()] || null;
          });
        }
        if (!driver) {
          var fb = (ch.fbKind === 'last' ? lastTableNode : firstTableNode) || firstTableNode;
          if (!fb) fb = firstExprNode;
          driver = fb;
        }
        ch._driver = (driver && driver !== ch.node) ? driver : null;
        if (ch._driver && !joined) {
          edges.push({ from: ch._driver.id, to: ch.node.id, kind: ch.edgeKind, label: ch.edgeLabel });
        }
      });

      // --- capture the layout plan; positioning runs after the collapse
      //     decision so box heights are final (see layoutBlock) ---
      var kidsByDriver = {};
      blockChildren.forEach(function (ch) {
        var key = ch._driver ? ch._driver.id : '_orphans';
        (kidsByDriver[key] || (kidsByDriver[key] = [])).push(ch.node);
      });
      blockPlans.push({
        blockTables: blockTables,
        blockChildren: blockChildren,
        kidsByDriver: kidsByDriver
      });
    });

    // --- collapse decision: header-only boxes when the diagram is wide ---
    var tableBoxes = nodes.filter(isTableBox);
    var collapsed = tableBoxes.length >= COLLAPSE_THRESHOLD;
    if (collapsed) {
      tableBoxes.forEach(function (n) { n.collapsed = true; });
    }
    nodes.forEach(function (n) { n.h = nodeHeight(n); });

    // --- layout with final (possibly collapsed) box heights ---
    var layoutY = 48;
    blockPlans.forEach(function (plan) {
      layoutY = layoutBlock(plan, nodes, layoutY);
    });

    return {
      nodes: nodes, edges: edges,
      collapsed: collapsed, tableBoxCount: tableBoxes.length
    };
  }

  /* ---------------- rendering ---------------- */

  var POS_KEY = 'sqlviz.pos…s.v1';

  function loadPositions() {
    try {
      return JSON.parse(localStorage.getItem(POS_KEY) || '{}');
    } catch (e) { return {}; }
  }
  function savePositions(store) {
    try { localStorage.setItem(POS_KEY, JSON.stringify(store)); } catch (e) { /* full/blocked */ }
  }
  function clearPositions() {
    try { localStorage.removeItem(POS_KEY); } catch (e) { /* ignore */ }
  }

  /* ---------------- zoom ---------------- */

  var ZOOM_KEY = 'sqlviz.zoom.v1';
  var ZOOM_MIN = 0.25;
  var ZOOM_MAX = 2;

  function clampZoom(z) {
    if (!isFinite(z)) return 1;
    return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
  }

  var zoom = (function () {
    try { return clampZoom(parseFloat(localStorage.getItem(ZOOM_KEY))); }
    catch (e) { return 1; }
  })();

  var liveCanvas = null;   // canvas of the current render (zoom target)
  var livePane = null;     // its scroll container (#diagram-pane)
  var liveDiagram = null;  // diagram model of the current render (for zoom-to-fit)

  function applyZoom() {
    if (!liveCanvas) return;
    liveCanvas.style.transformOrigin = '0 0';
    liveCanvas.style.transform = 'scale(' + zoom + ')';
    var label = document.getElementById('zoom-label');
    if (label) label.textContent = Math.round(zoom * 100) + '%';
  }

  // factor: multiplicative zoom step. anchor: {x, y} in pane-viewport
  // coordinates kept stationary (defaults to the pane's visible center).
  function zoomBy(factor, anchor) {
    if (!liveCanvas) { zoom = clampZoom(zoom * factor); return; }
    var newZoom = clampZoom(zoom * factor);
    if (newZoom === zoom) return;
    var pane = livePane;
    var rect = pane ? pane.getBoundingClientRect() : null;
    var px = (anchor && rect) ? anchor.x : (rect ? rect.width / 2 : 0);
    var py = (anchor && rect) ? anchor.y : (rect ? rect.height / 2 : 0);
    var sl = pane ? pane.scrollLeft : 0;
    var st = pane ? pane.scrollTop : 0;
    var contentX = (sl + px) / zoom;
    var contentY = (st + py) / zoom;
    zoom = newZoom;
    applyZoom();
    if (pane) {
      pane.scrollLeft = Math.max(0, contentX * zoom - px);
      pane.scrollTop = Math.max(0, contentY * zoom - py);
    }
    try { localStorage.setItem(ZOOM_KEY, String(zoom)); } catch (e) { /* ignore */ }
  }

  function setZoom(z) {
    z = clampZoom(z);
    if (liveCanvas && zoom !== 0) zoomBy(z / zoom, null);
    else zoom = z;
  }

  // bounding box of all nodes, in diagram-content coordinates
  function contentBounds(diagram) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    (diagram.nodes || []).forEach(function (n) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x + (n.w || 0));
      maxY = Math.max(maxY, n.y + (n.h || 0));
    });
    if (!isFinite(minX) || !isFinite(maxX)) return null;
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY, w: maxX - minX, h: maxY - minY };
  }

  // fit every box into the visible pane, centered; never scales up past 100%
  function zoomToFit() {
    if (!liveCanvas || !livePane || !liveDiagram) { setZoom(1); return; }
    var b = contentBounds(liveDiagram);
    if (!b) { setZoom(1); return; }
    var rect = livePane.getBoundingClientRect();
    var pad = 48;
    var availW = Math.max(50, rect.width - pad * 2);
    var availH = Math.max(50, rect.height - pad * 2);
    var fit = Math.min(availW / Math.max(b.w, 1), availH / Math.max(b.h, 1));
    zoom = clampZoom(Math.min(fit, 1));
    applyZoom();
    livePane.scrollLeft = Math.max(0, Math.round(b.minX * zoom - (rect.width - b.w * zoom) / 2));
    livePane.scrollTop = Math.max(0, Math.round(b.minY * zoom - (rect.height - b.h * zoom) / 2));
    try { localStorage.setItem(ZOOM_KEY, String(zoom)); } catch (e) { /* ignore */ }
  }

  // keep the canvas large enough for current node extents (dragging can push nodes out)
  function ensureCanvasFits(diagram) {
    if (!liveCanvas) return;
    var b = contentBounds(diagram);
    if (!b) return;
    var needW = Math.max(parseFloat(liveCanvas.style.width) || 0, Math.ceil(b.maxX + 400));
    var needH = Math.max(parseFloat(liveCanvas.style.height) || 0, Math.ceil(b.maxY + 400));
    liveCanvas.style.width = needW + 'px';
    liveCanvas.style.height = needH + 'px';
    var svg = liveCanvas.querySelector('svg');
    if (svg) { svg.setAttribute('width', String(needW)); svg.setAttribute('height', String(needH)); }
  }

  function renderDiagram(container, model, diagram, opts) {
    opts = opts || {};
    var posStore = loadPositions();
    diagram.nodes.forEach(function (n) {
      if (posStore[n.id]) { n.x = posStore[n.id].x; n.y = posStore[n.id].y; }
    });

    container.innerHTML = '';
    var canvas = document.createElement('div');
    canvas.className = 'diagram-canvas';
    var b0 = contentBounds(diagram);
    var cw = Math.max(1200, b0 ? Math.ceil(b0.maxX + 400) : 1200);
    var ch = Math.max(900, b0 ? Math.ceil(b0.maxY + 400) : 900);
    canvas.style.width = cw + 'px';
    canvas.style.height = ch + 'px';

    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'edge-layer');
    svg.setAttribute('width', String(cw));
    svg.setAttribute('height', String(ch));
    canvas.appendChild(svg);

    var nodeEls = {};
    diagram.nodes.forEach(function (n) {
      var el = document.createElement('div');
      el.className = 'dnode kind-' + n.kind + (n.highlightable ? ' highlightable' : '');
      el.style.left = n.x + 'px';
      el.style.top = n.y + 'px';
      el.style.width = n.w + 'px';
      el.style.height = n.h + 'px';
      el.dataset.nodeId = n.id;

      var header = document.createElement('div');
      header.className = 'dnode-header';
      var kindIcon = n.kind === 'view' ? '◧' :
                     (n.kind === 'apply' ? '⇄' :
                     (n.kind === 'subquery' ? '❓' :
                     (n.kind === 'cte' ? '≋' : '▦')));
      header.innerHTML = '<span class="dnode-icon">' + kindIcon + '</span>' +
        '<span class="dnode-title" title="' + esc(n.title) + '">' + esc(n.title) + '</span>' +
        (n.alias ? '<span class="dnode-alias">AS ' + esc(n.alias) + '</span>' : '');
      el.appendChild(header);

      // header-only (collapsed) boxes render no body — title bar only
      if (!n.collapsed) {
      var body = document.createElement('div');
      body.className = 'dnode-body';
      if (n.kind === 'apply' || n.kind === 'subquery') {
        body.innerHTML = '<div class="dnode-expr">' + esc(n.expr || '') + '</div>' +
          (n.selectedCols && n.selectedCols.length
            ? '<div class="dnode-selcols">selected: ' + esc(n.selectedCols.join(', ')) + '</div>'
            : '');
      } else if (n.cols && n.cols.length) {
        var html = '';
        var shown = n.cols.slice(0, MAX_ROWS);
        shown.forEach(function (c) {
          var isSel = false;
          if (n.selectedCols) {
            for (var si = 0; si < n.selectedCols.length; si++) {
              var sc = n.selectedCols[si];
              if (sc === '*' || sc.toLowerCase() === String(c.name).toLowerCase()) { isSel = true; break; }
            }
          }
          html += '<div class="dnode-col' + (isSel ? ' sel' : '') + '"><span class="col-name">' + esc(c.name) + '</span>' +
            (c.type ? '<span class="col-type">' + esc(c.type) + '</span>' : '') + '</div>';
        });
        if (n.cols.length > MAX_ROWS) {
          html += '<div class="dnode-more">… ' + (n.cols.length - MAX_ROWS) + ' more columns</div>';
        }
        body.innerHTML = html;
      } else if (n.selectedCols && n.selectedCols.length) {
        // no schema info for this table: still show the columns the query selects
        var html2 = '';
        n.selectedCols.slice(0, MAX_ROWS).forEach(function (sc) {
          html2 += '<div class="dnode-col sel"><span class="col-name">' + esc(sc) + '</span></div>';
        });
        if (n.selectedCols.length > MAX_ROWS) {
          html2 += '<div class="dnode-more">… ' + (n.selectedCols.length - MAX_ROWS) + ' more selected columns</div>';
        }
        body.innerHTML = html2;
      } else {
        body.innerHTML = '<div class="dnode-empty">no column info</div>';
      }
      el.appendChild(body);
      } // end if (!n.collapsed)

      if (n.highlightable) {
        el.addEventListener('click', function (ev) {
          if (el.dataset.dragged === '1') { el.dataset.dragged = '0'; return; }
          if (opts.onNodeClick) opts.onNodeClick(n);
        });
      }
      makeDraggable(el, n, diagram, posStore);
      canvas.appendChild(el);
      nodeEls[n.id] = el;
    });

    // Two passes: ALL labels first, then ALL paths on top. A label's 4px
    // background halo must never paint over a line — otherwise it cuts a
    // blank section out of it (visible as a gap in the connector). With
    // labels underneath, lines stay continuous whatever the layout.
    diagram.edges.forEach(function (e) {
      var label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      label.setAttribute('class', 'edge-label label-' + e.kind);
      label.textContent = e.label || '';
      svg.appendChild(label);
      e._label = label;
      e._label2 = null;
      if (e.keys) {
        var label2 = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        label2.setAttribute('class', 'edge-label edge-label-keys');
        var ktxt = String(e.keys);
        if (ktxt.length > 64) ktxt = ktxt.slice(0, 61) + '…';
        label2.textContent = ktxt;
        svg.appendChild(label2);
        e._label2 = label2;
      }
    });
    diagram.edges.forEach(function (e) {
      var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', 'edge edge-' + e.kind);
      path.dataset.from = e.from;
      path.dataset.to = e.to;
      var titleEl = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      titleEl.textContent = (e.label || '') + (e.keys ? ' — ' + e.keys : '');
      path.appendChild(titleEl);
      svg.appendChild(path);
      e._path = path;
    });

    liveCanvas = canvas;
    livePane = container.parentElement; // the scroll container (#diagram-pane)
    liveDiagram = diagram;
    container.appendChild(canvas);
    applyZoom();
    redrawEdges(diagram);
    return { canvas: canvas, nodeEls: nodeEls, svg: svg };
  }

  /* ---------------- edge geometry ---------------- */

  function lastPart(q) {
    var s = String(q == null ? '' : q);
    var i = s.lastIndexOf('.');
    return i >= 0 ? s.slice(i + 1) : s;
  }

  // column names as rendered inside a box (cols, else selectedCols), capped at MAX_ROWS
  function renderedColNames(node) {
    if (node.cols && node.cols.length) {
      return node.cols.slice(0, MAX_ROWS).map(function (c) { return c.name; });
    }
    if (node.selectedCols && node.selectedCols.length) {
      return node.selectedCols.slice(0, MAX_ROWS);
    }
    return null;
  }

  var ROW_RENDER_H = 22; // CSS .dnode-col: 12px/20px line-height + 1px padding top/bottom
  var BODY_PAD_TOP = 6;  // CSS .dnode-body padding-top

  // vertical center of a column's rendered row, or null when not displayed
  function rowY(node, colName) {
    var names = renderedColNames(node);
    if (!names || colName == null) return null;
    var lc = String(colName).toLowerCase();
    for (var i = 0; i < names.length; i++) {
      if (String(names[i]).toLowerCase() === lc) {
        return node.y + HEADER_H + BODY_PAD_TOP + i * ROW_RENDER_H + ROW_RENDER_H / 2;
      }
    }
    return null;
  }

  // Anchor a straight edge between two boxes. When the matched column row is
  // known on a side, attach at that row's center (ER-diagram style) instead of
  // the box center; fall back to box centers otherwise.
  function joinAnchor(a, b, aCol, bCol) {
    // header-only (collapsed) boxes render no column rows — anchor at borders
    if (a.collapsed || b.collapsed) return collapsedAnchorPoints(a, b);
    var acx = a.x + a.w / 2, acy = a.y + a.h / 2;
    var bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
    var dx = bcx - acx, dy = bcy - acy;
    if (Math.abs(dx) >= Math.abs(dy)) {
      var ay = rowY(a, aCol), by = rowY(b, bCol);
      if (ay == null) ay = acy;
      if (by == null) by = bcy;
      if (dx >= 0) return [a.x + a.w, ay, b.x, by];
      return [a.x, ay, b.x + b.w, by];
    }
    if (dy >= 0) return [acx, a.y + a.h, bcx, b.y];
    return [acx, a.y, bcx, b.y + b.h];
  }

  // Classic box-border anchors — the pure anchor spec shared with the test
  // suite (computeEdgeAnchors). Live rendering routes apply/subquery edges
  // through edgeRoutes; collapsed boxes anchor through collapsedAnchorPoints.
  function anchorPoints(a, b) {
    var acx = a.x + a.w / 2, acy = a.y + a.h / 2;
    var bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
    var dx = bcx - acx, dy = bcy - acy;
    if (Math.abs(dx) >= Math.abs(dy)) {
      if (dx >= 0) return [a.x + a.w, acy, b.x, bcy];      // right -> left
      return [a.x, acy, b.x + b.w, bcy];                    // left  -> right
    }
    if (dy >= 0) return [acx, a.y + a.h, bcx, b.y];         // bottom -> top
    return [acx, a.y, bcx, b.y + b.h];                      // top -> bottom
  }

  /* Anchors for header-only (collapsed) boxes: no column rows are rendered,
   * so join edges anchor to the box border instead. Boxes in different rows
   * get vertical anchors (bottom -> top / top -> bottom edge midpoints —
   * reads cleanly and never crosses the row above); boxes sharing a row band
   * get facing side edges, same as the full-box case. */
  function collapsedAnchorPoints(a, b) {
    var acx = a.x + a.w / 2, acy = a.y + a.h / 2;
    var bcx = b.x + b.w / 2, bcy = b.y + b.h / 2;
    var sameBand = a.y < b.y + b.h && b.y < a.y + a.h;   // vertical overlap
    if (!sameBand) {
      if (bcy >= acy) return [acx, a.y + a.h, bcx, b.y]; // a above b: bottom -> top
      return [acx, a.y, bcx, b.y + b.h];                 // a below b: top -> bottom
    }
    var dx = bcx - acx;
    if (dx >= 0) return [a.x + a.w, acy, b.x, bcy];      // right -> left
    return [a.x, acy, b.x + b.w, bcy];                    // left  -> right
  }

  /* Pure anchor computation for every edge of a diagram (no DOM): the
   * renderer and the test suite share this, so edge geometry is verifiable.
   * One {from,to,x1,y1,x2,y2} per edge; null when an endpoint box is
   * missing. Collapsed diagrams (or edges touching a collapsed box) use the
   * border-anchor path; everything else keeps the classic box-center path. */
  function computeEdgeAnchors(diagram) {
    var byId = {};
    (diagram.nodes || []).forEach(function (n) { byId[n.id] = n; });
    return (diagram.edges || []).map(function (e) {
      var a = byId[e.from], b = byId[e.to];
      if (!a || !b) return null;
      var pts = (a.collapsed || b.collapsed)
        ? collapsedAnchorPoints(a, b)
        : anchorPoints(a, b);
      return { from: e.from, to: e.to, x1: pts[0], y1: pts[1], x2: pts[2], y2: pts[3] };
    });
  }

  /* Fan routing for apply/subquery edges whose child boxes spread out in a row
   * under their driver: each edge is a straight DIAGONAL from a port on the
   * driver's BOTTOM edge to the child's TOP edge. Ports are spread along the
   * driver bottom in the children's left-to-right order, so the diagonals fan
   * out and never cross. If a diagonal would pierce another box (e.g. after a
   * drag), fall back to an elbow: drop to the mid-gap, across, then down. Pure
   * geometry; exported for tests. */
  var PORT_PAD = 24;   // keep ports this far from the box corners

  function clampPort(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  // Liang-Barsky segment vs AABB: true when segment (x1,y1)-(x2,y2) touches the
  // box (inflated by margin m). Used to decide fan-vs-elbow.
  function segHitsBox(x1, y1, x2, y2, nd, m) {
    m = m || 0;
    var dx = x2 - x1, dy = y2 - y1;
    var t0 = 0, t1 = 1;
    var p = [-dx, dx, -dy, dy];
    var q = [x1 - (nd.x - m), (nd.x + nd.w + m) - x1, y1 - (nd.y - m), (nd.y + nd.h + m) - y1];
    for (var i = 0; i < 4; i++) {
      if (p[i] === 0) { if (q[i] < 0) return false; }
      else {
        var r = q[i] / p[i];
        if (p[i] < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
        else { if (r < t0) return false; if (r < t1) t1 = r; }
      }
    }
    return true;
  }

  function edgeRoutes(nodes, edges) {
    var byId = {};
    nodes.forEach(function (n) { byId[n.id] = n; });
    var groups = {};
    edges.forEach(function (e, i) {
      if (e.kind !== 'apply' && e.kind !== 'subquery') return;
      var a = byId[e.from], b = byId[e.to];
      if (!a || !b) return;
      if (b.y <= a.y + a.h) return; // child not below its driver: keep the join anchor
      (groups[e.from] || (groups[e.from] = [])).push({ i: i, e: e, drv: a, child: b });
    });
    var routes = {};
    Object.keys(groups).forEach(function (key) {
      var list = groups[key];
      // fan order: children left-to-right so the bottom ports never cross
      list.sort(function (p, q) { return (p.child.x + p.child.w / 2) - (q.child.x + q.child.w / 2); });
      var n = list.length;
      list.forEach(function (o, idx) {
        var a = o.drv, b = o.child;
        var aBot = a.y + a.h, bTop = b.y;
        var bcx = b.x + b.w / 2;
        var portX;
        if (n === 1) {
          portX = clampPort(bcx, a.x + PORT_PAD, a.x + a.w - PORT_PAD);
        } else {
          portX = a.x + PORT_PAD + (a.w - 2 * PORT_PAD) * idx / (n - 1);
        }
        var blocked = nodes.some(function (nd) {
          return nd !== a && nd !== b && segHitsBox(portX, aBot, bcx, bTop, nd, 2);
        });
        if (blocked) {
          routes[o.i] = { kind: 'elbow', x1: portX, y1: aBot, midY: (aBot + bTop) / 2,
                          x2: bcx, y2: bTop, drv: a, child: b, edge: o.e };
        } else {
          routes[o.i] = { kind: 'fan', x1: portX, y1: aBot, x2: bcx, y2: bTop,
                          drv: a, child: b, edge: o.e };
        }
      });
    });
    return routes;
  }

  function routeD(rt) {
    if (rt.kind === 'elbow') return 'M ' + rt.x1 + ' ' + rt.y1 + ' V ' + rt.midY + ' H ' + rt.x2 + ' V ' + rt.y2;
    return 'M ' + rt.x1 + ' ' + rt.y1 + ' L ' + rt.x2 + ' ' + rt.y2;
  }

  function redrawEdges(diagram) {
    var byId = {};
    diagram.nodes.forEach(function (n) { byId[n.id] = n; });
    var routes = edgeRoutes(diagram.nodes, diagram.edges);
    diagram.edges.forEach(function (e, i) {
      var a = byId[e.from], b = byId[e.to];
      if (!a || !b || !e._path) return;
      var rt = routes[i];
      if (rt) {
        e._path.setAttribute('d', routeD(rt));
        var mx = (rt.x1 + rt.x2) / 2;
        var my = rt.kind === 'elbow' ? rt.midY : (rt.y1 + rt.y2) / 2;
        e._label.setAttribute('x', mx);
        e._label.setAttribute('y', my - 6);
        e._label.setAttribute('text-anchor', 'middle');
        return; // routed edges carry no key labels
      }
      var pts = joinAnchor(a, b, e.fromCol, e.toCol);
      e._path.setAttribute('d', 'M ' + pts[0] + ' ' + pts[1] + ' L ' + pts[2] + ' ' + pts[3]);
      var mx = (pts[0] + pts[2]) / 2;
      var my = (pts[1] + pts[3]) / 2;
      e._label.setAttribute('x', mx);
      e._label.setAttribute('y', my - 6);
      e._label.setAttribute('text-anchor', 'middle');
      if (e._label2) {
        e._label2.setAttribute('x', mx);
        e._label2.setAttribute('y', my + 13);
        e._label2.setAttribute('text-anchor', 'middle');
      }
    });
  }

  function makeDraggable(el, node, diagram, posStore) {
    var dragging = false;
    var moved = false;
    var startX = 0, startY = 0, origX = 0, origY = 0;

    el.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0) return;
      dragging = true;
      moved = false;
      startX = ev.clientX;
      startY = ev.clientY;
      origX = node.x;
      origY = node.y;
      try { el.setPointerCapture(ev.pointerId); } catch (e) { /* ignore */ }
      el.classList.add('dragging');
      ev.preventDefault();
    });
    el.addEventListener('pointermove', function (ev) {
      if (!dragging) return;
      var dx = (ev.clientX - startX) / zoom;
      var dy = (ev.clientY - startY) / zoom;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
      node.x = Math.max(0, origX + dx);
      node.y = Math.max(0, origY + dy);
      el.style.left = node.x + 'px';
      el.style.top = node.y + 'px';
      redrawEdges(diagram);
    });
    function endDrag() {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('dragging');
      if (moved) {
        el.dataset.dragged = '1';
        posStore[node.id] = { x: node.x, y: node.y };
        savePositions(posStore);
        ensureCanvasFits(diagram);
        setTimeout(function () { el.dataset.dragged = '0'; }, 0);
      }
    }
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  }

  S.buildDiagram = buildDiagram;
  S.renderDiagram = renderDiagram;
  S.clearPositions = clearPositions;
  S.redrawEdges = redrawEdges;
  S.edgeRoutes = edgeRoutes;
  S.segHitsBox = segHitsBox;
  S.rowY = rowY;
  S.joinAnchor = joinAnchor;
  S.anchorPoints = anchorPoints;
  S.collapsedAnchorPoints = collapsedAnchorPoints;
  S.computeEdgeAnchors = computeEdgeAnchors;
  S.isTableBox = isTableBox;
  S.COLLAPSE_THRESHOLD = COLLAPSE_THRESHOLD;
  S.getZoom = function () { return zoom; };
  S.clampZoom = clampZoom;
  S.zoomBy = zoomBy;
  S.setZoom = setZoom;
  S.resetZoom = function () { setZoom(1); };
  S.zoomToFit = zoomToFit;
})(typeof globalThis !== 'undefined' ? globalThis : window);