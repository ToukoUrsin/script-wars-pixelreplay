# PixelReplay — 16×16 pixel art studio with time-lapse replay

**Live:** https://toukoursin.github.io/script-wars-pixelreplay/

![Painting a heart with drag strokes, a fill, undo/redo, then the 4× time-lapse replay.](docs/demo.gif)

*Painting a heart with drag strokes, a fill, undo/redo, then the 4× time-lapse replay. (recorded from the live site.)*

Paint 16×16 pixel art with click or drag, undo and redo whole strokes, and press **Replay** to watch the picture redraw itself from a blank board, stroke by stroke, at 1×, 2× or 4×.

Script Wars 2026, Task 02 (Easy). Pure vanilla HTML, CSS and JavaScript on a DOM grid (no canvas for drawing), no libraries, no build step.

| Studio | Replay running (editing paused) | Paint bucket | Phone |
|---|---|---|---|
| ![studio](docs/studio.png) | ![replay](docs/replay.png) | ![fill](docs/fill.png) | ![phone](docs/mobile.png) |

## How to use
- **Paint:** click a cell or drag across cells. Pick a colour from the palette or the custom colour picker. Tools: **Brush (B)**, **Eraser (E)**, **Fill (F)** (paint bucket).
- **Undo / Redo:** buttons or **Ctrl+Z / Ctrl+Y** (Cmd on Mac, Ctrl+Shift+Z also redoes). A whole drag is one step (with the keyboard, a Shift+arrow line is one step too).
- **Replay:** redraws the artwork from a blank grid. Change speed while it runs; **Stop replay** returns to the artwork. Painting, tools, undo/redo and export are disabled during playback.
- **Clear board:** starts a new drawing: the grid and its history are emptied, so Replay starts fresh too. Ctrl+Z right after clearing brings the old drawing back (also after a reload).
- **Export PNG:** downloads a 512×512 PNG with a transparent background.
- **Keyboard:** focus the grid (Tab), arrow keys move a cursor, Space/Enter paints, Shift+arrow paints while moving.
- Everything (pixels, undo and redo stacks, tool, colour, speed) is auto-saved to `localStorage`; reload and it is all still there.

Run locally: open `index.html` directly, or serve the folder with any static server.

## User stories
- [x] 16×16 grid built with CSS Grid (`repeat(16, 1fr)`); one set of pointer listeners on the grid container (event delegation), not 256.
- [x] Click and click-and-drag painting; the stroke ends cleanly if the button is released outside the grid or the window (`pointerup`/`pointercancel` on `window`, `lostpointercapture`, `blur`).
- [x] 12-colour palette, custom `<input type="color">`, Eraser.
- [x] Undo and Redo buttons plus Ctrl+Z / Ctrl+Y.
- [x] The redo stack is cleared whenever a new edit is recorded after undoing (`recordAction`).
- [x] Every paint action is recorded in order; **Replay** animates the artwork from a blank grid.
- [x] 3 replay speeds (1×, 2×, 4×), switchable mid-replay; editing is blocked while it plays (grid, tools, palette, colour picker, undo/redo, export, Clear Board).
- [x] Artwork and history persist in `localStorage` across reloads (a warning appears if the browser refuses to save); **Clear board** button.
- [x] Optional: Paint Bucket (flood fill) and Export to PNG.
- [x] `index.html` and `style.css` pass the W3C Nu validator with 0 errors and 0 warnings (checked 19.12.2026; reproduce with `curl -s -H "Content-Type: text/html; charset=utf-8" --data-binary @index.html "https://validator.w3.org/nu/?out=json"`, and the same with `text/css` for `style.css`: both return an empty `messages` list).
- [x] Zero console errors (Playwright run: drag strokes, release outside the grid, back-and-forth drag, undo/redo, redo branch cleared, eraser, replay with speed change, input during replay, Clear during replay, reload, fill, export, 390 px width).
- [x] This README: data structures, screenshots, live deploy.

## Data structures
```js
pixels    // Array(256): '#rrggbb' or null (empty)
undoStack // committed actions, oldest first
redoStack // undone actions, most recent last
// one action = one drag stroke, one click or one fill:
{ id: 7, kind: 'paint' | 'erase' | 'fill', tool, color, t: 1766170000000,
  changes: [ { i: 226, from: null, to: '#4a7dff' }, { i: 227, from: null, to: '#4a7dff' }, ... ] }
```
- **Undo** pops an action and writes every `from` back (in reverse order); **redo** writes every `to` again. Because each change stores both colours, undo is exact even when a stroke painted over other colours.
- **Replay** flattens the undo stack into a list of steps (one pixel per step for brush and eraser strokes, a fill in about 10 growing waves) and plays them into a separate display buffer.

## README questions

### Q1. Dragging across 5 cells in one go: what is pushed to undoStack? And if the pointer passes the same cell twice?
- `beginStroke` ([app.js](app.js#L111)) starts one action `{ id, kind, tool, color, t, changes: [], byCell: new Map() }` on `pointerdown`.
- Every `pointermove` (including coalesced events) finds the cell under the pointer and fills the straight line from the previous cell to it (Bresenham, `touchLine`), so even a very fast drag that the browser reports as 2 samples paints every cell in between (tested: a whole 16-cell row in one jump). Each cell goes through `touch(i)` ([app.js](app.js#L114)). The first time a cell is touched it pushes `{ i, from: pixels[i], to: color }` and remembers it in `byCell`.
- If the drag comes back to a cell, `byCell.get(i)` already exists and `touch` returns early, so the cell's **original** `from` colour is never overwritten by the stroke's own colour. Cells that already have the target colour are skipped (no empty changes).
- On `pointerup` (anywhere, [app.js](app.js#L215)) `endStroke` ([app.js](app.js#L126)) drops the helper map and calls `recordAction` ([app.js](app.js#L77)): **one** object goes on `undoStack` with 5 entries in `changes`, and `redoStack` is emptied. Checked in the test: dragging 226 → 227 → 228 → 227 → 226 → 229 records exactly `[226, 227, 228, 229]`, each with `from: null`.

### Q2. Does replay read undoStack or a separate log? What happens on a speed change or Clear Board mid-replay?
- It reads **undoStack**: `startReplay` ([app.js](app.js#L353)) copies it into a flat list of steps `{ cells: [{ i, to }], strokeStart }`. The undo stack is exactly the list of actions that produce the current picture (undone actions sit in the redo stack and are not replayed), so the replay always ends on the artwork you see. Steps draw into `replay.display`, a separate buffer; the real `pixels` are not touched.
- Each step is a `setTimeout` whose delay is computed when it is scheduled: `(strokeStart ? 180 : 70) / speed` ([app.js](app.js#L385)). The speed buttons ([app.js](app.js#L347)) only set `speed`, so a change takes effect on the very next pixel, without restarting.
- **Clear Board** is disabled while a replay plays (like every other editing control), so the replay always finishes or is stopped first. Its handler still calls `stopReplay` ([app.js](app.js#L394)) as a guard: that clears the pending timer, sets `replay = null` and redraws the real `pixels`; each step also checks a per-replay `token`, so a timer that fires late from an old replay does nothing. Then the clear starts a new drawing (empty grid, empty undo and redo stacks); the old drawing is kept aside (and saved) so an Undo right after the clear restores it, and the next paint action drops it.

## Tests
`tests/e2e.py` drives the app in headless Chromium and prints a JSON report (every user story above plus the console log). Development only, the page never loads it: `pip install playwright && playwright install chromium`, then `python3 tests/e2e.py . /tmp/out` (or add the live URL as a third argument).

## Limits
- Saved in this browser only. History is unlimited in memory; `localStorage` (about 5 MB) holds thousands of strokes on a 16×16 board.

Built by Touko Ursin with AI agents (Claude).
