# SQL Viz — browser-only T-SQL diagram editor

A single-page, fully client-side replacement for the SSMS "Database Diagrams"
visual editor, built for pasting arbitrary T-SQL scripts and seeing their
structure — including the things SSMS diagrams never show: **CROSS/OUTER APPLY**
and **subqueries**.

![SQL Viz — dark-mode diagram with table boxes, INNER JOIN / CROSS / OUTER APPLY and subquery boxes beside the SQL pane](docs/screenshot.png)

**[Live demo →](https://jheizer.github.io/sqlviz/)** — hosted on GitHub Pages, runs entirely in your browser; nothing you paste is sent to a server.

## Run it

Open `index.html` directly (works from `file://`, fully offline) or serve the
folder with any static server:

```
python3 -m http.server 8080
# then open http://localhost:8080/
```

No build step, no dependencies, no network calls. Nothing you type or paste
ever leaves the page; box positions persist in `localStorage` only.

## Features

- **Diagram pane** — one box per table/view (header = name, body = columns with
  parsed types where the script has `CREATE TABLE`/`CREATE VIEW`). Boxes are
  drag-and-drop; positions persist in `localStorage` (`Reset layout` clears them).
- **Zoom** — toolbar `+` / `−` buttons (or Ctrl/Cmd+scroll over the diagram)
  scale the canvas 25%–200%, anchored on the cursor; `Fit` zooms so every box
  is visible (never enlarging past 100%). Dragging stays 1:1 with
  the cursor. Zoom persists in `localStorage`.
- **SQL pane** — paste T-SQL and the diagram **re-parses live as you type**
  (debounced); `Parse / Render` (or Ctrl+Enter) forces a redraw, and
  `Format SQL` reformats in place (keyword uppercasing, clause indentation,
  one select item / column per line, comments preserved).
- **CROSS / OUTER APPLY** — rendered as their own boxes connected to the driving
  table with **dotted gold** edges labeled `CROSS APPLY` / `OUTER APPLY`.
- **Subqueries** — each subquery (including derived tables) is its own box with
  a **dotted purple** edge to the element containing it.
- **Join keys on edges** — every join line labels the ON-key columns from each
  side (e.g. `o.CustomerId = c.CustomerId`).
- **Selected columns** — in each table box, columns that appear in the SELECT
  list are shown in the accent color.
- **Dark theme** throughout.
- **Source link** — GitHub mark at the top-right of the toolbar links to the
  project repository (opens in a new tab).
- **Click-to-highlight** — clicking ANY box (table, view, APPLY, subquery)
  highlights its SQL text (SELECT list entries, WHERE predicates, JOIN/ON
  clauses; for APPLY/subquery boxes, the whole clause or subquery) with a
  subtle gold overlay and scrolls the pane to the first match. Clicking a box
  keeps its highlight across live re-renders while you keep typing.

## Default script

The app ships exactly one script, hardcoded in `js/samples.js` (joins +
CROSS APPLY + OUTER APPLY + subqueries + a registered `CREATE VIEW`). There
is no samples folder and no sample dropdown; it is simply the default text
loaded into the pane when the page opens, embedded with no fetch, so the app
works from `file://`. Paste any other T-SQL into the pane to diagram it. The
parser's regression fixtures live in `tools/fixtures/` (test-only).

## Dev / tests

```
node tools/test.js        # 106 assertions: tokenizer, parser, diagram builder, highlighter, formatter, robustness, review-fix regressions, zoom helpers, github header link, dropdown removal, hardcoded-sample checks
```

## Layout

```
index.html          app shell (classic <script> tags — no modules, file:// safe)
css/style.css       dark theme, node/edge/highlight styling
js/tokenizer.js     T-SQL tokenizer with absolute char offsets
js/parser.js        pragmatic never-throw T-SQL subset parser + highlight-range logic
js/formatter.js     self-contained T-SQL formatter
js/diagram.js       diagram model builder + SVG/HTML renderer, drag + zoom + localStorage
js/app.js           toolbar/pane wiring, highlight overlay
js/samples.js       the one hardcoded sample (embedded, page default)
tools/fixtures/     test-only parser fixtures (used by tools/test.js)
tools/              test harness (tools/test.js)
```

## Parser scope (pragmatic subset)

Understands: `CREATE TABLE` / `CREATE VIEW` column info, `SELECT` blocks with
joins (`INNER`/`LEFT`/`RIGHT`/`FULL` + `ON`/`USING`), `CROSS`/`OUTER APPLY`
(TVF calls and subquery sources), scalar/`IN`/`EXISTS` subqueries, derived
tables, `WHERE` AND/OR segments, `GROUP BY`/`ORDER BY`/`HAVING`, `UNION`,
CTEs, `GO` batch separators. Anything it does not recognize is skipped, never
crashes — paste real-world scripts and it does its best.

## License

MIT — see [LICENSE](LICENSE).