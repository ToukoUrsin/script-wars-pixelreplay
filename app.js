// PixelReplay — 16x16 DOM pixel studio with grouped undo/redo and time-lapse replay (vanilla JS)
const SIZE = 16;
const CELLS = SIZE * SIZE;
const STORE = 'pixelreplay.v1';
const PALETTE = ['#16161a', '#ffffff', '#ff5d73', '#ff9f43', '#ffc94a', '#7bd88f', '#2fb67c', '#4ad0e0', '#4a7dff', '#7a5cff', '#c77dff', '#8d6e63'];
const BASE_STEP_MS = 70;        // time per painted cell at 1x
const STROKE_GAP_MS = 180;      // pause between strokes at 1x

const $ = (id) => document.getElementById(id);
const grid = $('grid');

// ---------- state ----------
let pixels = new Array(CELLS).fill(null);   // the artwork: a colour string or null (empty) per cell
let undoStack = [];                          // committed actions, oldest first: { id, kind, tool, color, t, changes: [{ i, from, to }] }
let redoStack = [];
let tool = 'brush';
let color = PALETTE[2];
let nextId = 1;

let stroke = null;      // the action being built while the pointer is down: { ..., byCell: Map(i -> change) }
let replay = null;      // { token, timer, queue, pos, speed } while a replay runs
let speed = 1;
let cursor = 0;         // keyboard cursor cell
let cleared = null;     // the drawing that Clear Board replaced, kept for one Undo (also saved)

// ---------- persistence ----------
function persist() {
  try {
    localStorage.setItem(STORE, JSON.stringify({ pixels, undoStack, redoStack, tool, color, speed, nextId, cleared }));
    storageWarned = false;
  } catch {
    if (!storageWarned) { storageWarned = true; renderUi('Could not save to this browser (storage full or blocked): your art is kept until you close the tab'); }
  }
}
let storageWarned = false;
function restore() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (!s || !Array.isArray(s.pixels) || s.pixels.length !== CELLS) return;
    const okColor = (c) => c === null || (typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c));
    const okAction = (a) => a && Array.isArray(a.changes) && a.changes.every((c) => Number.isInteger(c.i) && c.i >= 0 && c.i < CELLS && okColor(c.from) && okColor(c.to));
    if (!s.pixels.every(okColor)) return;
    pixels = s.pixels;
    undoStack = Array.isArray(s.undoStack) ? s.undoStack.filter(okAction) : [];
    redoStack = Array.isArray(s.redoStack) ? s.redoStack.filter(okAction) : [];
    if (['brush', 'eraser', 'fill'].includes(s.tool)) tool = s.tool;
    if (okColor(s.color) && s.color) color = s.color;
    if ([1, 2, 4].includes(s.speed)) speed = s.speed;
    if (s.cleared && Array.isArray(s.cleared.pixels) && s.cleared.pixels.length === CELLS && s.cleared.pixels.every(okColor) && Array.isArray(s.cleared.undoStack)) {
      cleared = { pixels: s.cleared.pixels, undoStack: s.cleared.undoStack.filter(okAction), redoStack: Array.isArray(s.cleared.redoStack) ? s.cleared.redoStack.filter(okAction) : [] };
    }
    nextId = Math.max(Number(s.nextId) || 1, ...undoStack.map((a) => a.id + 1), ...redoStack.map((a) => a.id + 1), 1);
  } catch { /* corrupted save: start clean */ }
}

// ---------- grid ----------
const cells = [];
function buildGrid() {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < CELLS; i++) {
    const c = document.createElement('div');
    c.className = 'cell';
    c.dataset.i = String(i);
    cells.push(c);
    frag.appendChild(c);
  }
  grid.appendChild(frag);
}
function paintCell(i, c) {
  const el = cells[i];
  if (c) { el.style.background = c; el.classList.add('on'); }
  else { el.style.background = ''; el.classList.remove('on'); }
}
function renderAll(src) { for (let i = 0; i < CELLS; i++) paintCell(i, src[i]); }

// ---------- history core ----------
function recordAction(action) {
  cleared = null;                        // painting after a clear makes the clear final
  undoStack.push(action);
  redoStack = [];                        // a new edit after undo kills the redo branch
}
function applyChanges(action, dir) {     // dir 1 = forward (to), -1 = backward (from)
  const list = dir === 1 ? action.changes : action.changes.slice().reverse();
  for (const ch of list) { pixels[ch.i] = dir === 1 ? ch.to : ch.from; paintCell(ch.i, pixels[ch.i]); }
}
function undo() {
  if (replay) return;
  if (stroke) endStroke();          // Ctrl+Z in the middle of a drag: finish the stroke, then undo it
  if (!undoStack.length) { undoClear(); return; }
  const a = undoStack.pop();
  applyChanges(a, -1);
  redoStack.push(a);
  commit('Undid ' + describe(a));
}
function redo() {
  if (stroke) endStroke();
  if (replay || !redoStack.length) return;
  const a = redoStack.pop();
  applyChanges(a, 1);
  undoStack.push(a);
  commit('Redid ' + describe(a));
}
function commit(msg) {
  persist();
  renderUi(msg);
}

// ---------- painting ----------
function targetColor() { return tool === 'eraser' ? null : color; }

function beginStroke() {
  stroke = { id: nextId++, kind: tool === 'eraser' ? 'erase' : 'paint', tool, color: targetColor(), t: Date.now(), changes: [], byCell: new Map() };
}
function touch(i) {
  if (!stroke || i < 0 || i >= CELLS) return;
  const to = stroke.color;
  const seen = stroke.byCell.get(i);
  if (seen) { return; }                                   // same cell twice in one drag: keep its first 'from'
  if (pixels[i] === to) return;                           // no visible change, nothing to record
  const ch = { i, from: pixels[i], to };
  stroke.byCell.set(i, ch);
  stroke.changes.push(ch);
  pixels[i] = to;
  paintCell(i, to);
}
function endStroke() {
  if (!stroke) return;
  const s = stroke;
  stroke = null;
  grid.classList.remove('drawing');
  if (s.changes.length) {
    delete s.byCell;
    delete s.lastCell;
    recordAction(s);
    commit(describe(s));
  } else renderUi();
}
function floodFill(start) {
  const from = pixels[start];
  const to = targetColor();
  if (from === to) return;
  const action = { id: nextId++, kind: 'fill', tool: 'fill', color: to, t: Date.now(), changes: [] };
  const seen = new Uint8Array(CELLS);
  const queue = [start];
  seen[start] = 1;
  while (queue.length) {                       // breadth-first: the replay spreads out from the click
    const i = queue.shift();
    action.changes.push({ i, from: pixels[i], to });
    const x = i % SIZE, y = (i / SIZE) | 0;
    const near = [];
    if (x > 0) near.push(i - 1);
    if (x < SIZE - 1) near.push(i + 1);
    if (y > 0) near.push(i - SIZE);
    if (y < SIZE - 1) near.push(i + SIZE);
    for (const n of near) if (!seen[n] && pixels[n] === from) { seen[n] = 1; queue.push(n); }
  }
  applyChanges(action, 1);
  recordAction(action);
  commit(describe(action));
}

function cellFromPoint(x, y) {
  const el = document.elementFromPoint(x, y);
  return el && el.classList && el.classList.contains('cell') && el.parentElement === grid ? Number(el.dataset.i) : -1;
}

// Event delegation: one set of pointer listeners on the grid container, not 256.
grid.addEventListener('pointerdown', (e) => {
  if (replay || e.button > 0) return;
  const i = cellFromPoint(e.clientX, e.clientY);
  if (i < 0) return;
  e.preventDefault();
  if (stroke) endStroke();
  cursor = i;
  if (tool === 'fill') { floodFill(i); return; }
  beginStroke();
  grid.classList.add('drawing');
  try { grid.setPointerCapture(e.pointerId); } catch { /* not capturable: window listeners still end the stroke */ }
  touch(i);
  stroke.lastCell = i;
});
// Fill every cell on the straight line between two cells (Bresenham), so a fast drag never leaves gaps
// even when the browser delivers only a few pointer samples.
function touchLine(from, to) {
  let x0 = from % SIZE, y0 = (from / SIZE) | 0;
  const x1 = to % SIZE, y1 = (to / SIZE) | 0;
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    touch(y0 * SIZE + x0);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}
function cellFromPointClamped(x, y) {
  const r = grid.getBoundingClientRect();
  if (x < r.left || x >= r.right || y < r.top || y >= r.bottom) return -1;
  const cx = Math.min(SIZE - 1, Math.floor(((x - r.left) / r.width) * SIZE));
  const cy = Math.min(SIZE - 1, Math.floor(((y - r.top) / r.height) * SIZE));
  return cy * SIZE + cx;
}
grid.addEventListener('pointermove', (e) => {
  if (!stroke) return;
  const pts = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
  for (const p of (pts.length ? pts : [e])) {
    const i = cellFromPointClamped(p.clientX, p.clientY);
    if (i < 0) { stroke.lastCell = -1; continue; }            // left the grid: do not draw a line back in from the edge
    if (stroke.lastCell >= 0 && stroke.lastCell !== i) touchLine(stroke.lastCell, i); else touch(i);
    stroke.lastCell = i;
  }
});
// End the stroke wherever the button is released, even outside the grid or the window.
['pointerup', 'pointercancel'].forEach((t) => window.addEventListener(t, endStroke));
grid.addEventListener('lostpointercapture', endStroke);
window.addEventListener('blur', endStroke);
grid.addEventListener('contextmenu', (e) => e.preventDefault());

// Keyboard painting for people without a pointer.
grid.addEventListener('keydown', (e) => {
  const moves = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -SIZE, ArrowDown: SIZE };
  if (moves[e.key] !== undefined) {
    e.preventDefault();
    const x = cursor % SIZE;
    if ((e.key === 'ArrowLeft' && x === 0) || (e.key === 'ArrowRight' && x === SIZE - 1)) return;
    const n = cursor + moves[e.key];
    if (n < 0 || n >= CELLS) return;
    cursor = n;
    if (e.shiftKey && !replay && tool !== 'fill') {
      if (!stroke) { beginStroke(); touch(n - moves[e.key]); }   // the stroke starts on the cell you left
      touch(cursor);                                             // and stays one undo step until Shift is released
    }
    showCursor();
  } else if ((e.key === ' ' || e.key === 'Enter') && !replay) {
    e.preventDefault();
    if (tool === 'fill') floodFill(cursor); else { beginStroke(); touch(cursor); endStroke(); }
  }
});
grid.addEventListener('keyup', (e) => { if (e.key === 'Shift') endStroke(); });
grid.addEventListener('focus', showCursor);
grid.addEventListener('blur', () => { endStroke(); cells.forEach((c) => c.classList.remove('cursor')); });
function showCursor() {
  cells.forEach((c) => c.classList.remove('cursor'));
  if (document.activeElement === grid) cells[cursor].classList.add('cursor');
}

// ---------- tools & palette ----------
const toolBtns = [...document.querySelectorAll('.tool')];
function setTool(t) {
  tool = t;
  toolBtns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.tool === t)));
  grid.dataset.tool = t;
  persist();
}
toolBtns.forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));

const palette = $('palette');
PALETTE.forEach((c) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'swatch';
  b.style.background = c;
  b.dataset.color = c;
  b.setAttribute('role', 'radio');
  b.setAttribute('aria-label', 'Colour ' + c);
  b.addEventListener('click', () => setColor(c));
  palette.appendChild(b);
});
const picker = $('picker');
picker.addEventListener('input', () => setColor(picker.value));
function setColor(c, fromUser = true) {
  color = c.toLowerCase();
  picker.value = color;
  $('hex').textContent = color;
  palette.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-checked', String(s.dataset.color === color)));
  document.documentElement.style.setProperty('--current', color);
  if (fromUser && tool === 'eraser') setTool('brush');
  persist();
}

// ---------- undo/redo buttons & shortcuts ----------
$('undoBtn').addEventListener('click', undo);
$('redoBtn').addEventListener('click', redo);
document.addEventListener('keydown', (e) => {
  const tag = e.target && e.target.tagName;
  const mod = e.ctrlKey || e.metaKey;
  if ((tag === 'INPUT' && !(e.target.type === 'color' && mod)) || tag === 'TEXTAREA') return;   // the colour picker still gets Ctrl+Z / Ctrl+Y
  if (mod && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) { e.preventDefault(); undo(); }
  else if (mod && (e.key === 'y' || e.key === 'Y' || ((e.key === 'z' || e.key === 'Z') && e.shiftKey))) { e.preventDefault(); redo(); }
  else if (!mod && !e.altKey && !replay && tag !== 'INPUT') {
    if (e.key === 'b' || e.key === 'B') setTool('brush');
    else if (e.key === 'e' || e.key === 'E') setTool('eraser');
    else if (e.key === 'f' || e.key === 'F') setTool('fill');
  }
});

// ---------- clear & export ----------
// Clear Board starts a new drawing: empty grid, empty history (so Replay starts fresh too).
// The old drawing is kept in 'cleared' so an Undo right after clearing brings it back.
$('clearBtn').addEventListener('click', () => {
  if (replay) stopReplay('Replay stopped');
  endStroke();
  if (!undoStack.length && !redoStack.length && pixels.every((c) => c === null)) { renderUi('Board is already empty'); return; }
  cleared = { pixels: pixels.slice(), undoStack, redoStack };
  pixels = new Array(CELLS).fill(null);
  undoStack = [];
  redoStack = [];
  renderAll(pixels);
  commit('Board cleared: new drawing (Ctrl+Z brings the old one back)');
});
function undoClear() {
  if (!cleared) return false;
  pixels = cleared.pixels;
  undoStack = cleared.undoStack;
  redoStack = cleared.redoStack;
  cleared = null;
  renderAll(pixels);
  commit('Drawing restored');
  return true;
}
$('exportBtn').addEventListener('click', () => {
  const scale = 32;
  const cv = document.createElement('canvas');
  cv.width = cv.height = SIZE * scale;
  const ctx = cv.getContext('2d');
  pixels.forEach((c, i) => { if (c) { ctx.fillStyle = c; ctx.fillRect((i % SIZE) * scale, ((i / SIZE) | 0) * scale, scale, scale); } });
  const a = document.createElement('a');
  a.download = 'pixelreplay.png';
  a.href = cv.toDataURL('image/png');
  document.body.appendChild(a);
  a.click();
  a.remove();
  renderUi('Exported pixelreplay.png (512×512, transparent background)');
});

// ---------- replay ----------
// Reads a snapshot of undoStack (the actions that make the current artwork, oldest first).
// It draws into a separate display buffer, so the real 'pixels' are never touched during playback.
const replayBtn = $('replayBtn');
let lastReplayClick = 0;
replayBtn.addEventListener('click', () => {
  if (performance.now() - lastReplayClick < 350) return;      // a double-click should not start and stop at once
  lastReplayClick = performance.now();
  if (replay) stopReplay('Replay stopped'); else startReplay();
});
document.querySelectorAll('.speed button').forEach((b) => b.addEventListener('click', () => {
  speed = Number(b.dataset.speed);
  document.querySelectorAll('.speed button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
  persist();                        // a running replay picks the new speed up on its very next step
}));

function startReplay() {
  if (!undoStack.length) { renderUi('Paint something first'); return; }
  endStroke();
  // one step = the pixels drawn in one frame of the time-lapse: 1 pixel for brush/eraser strokes,
  // a batch for a fill (about 10 waves), so a big fill takes about a second instead of 15.
  const steps = [];
  undoStack.forEach((a, k) => {
    const per = a.kind === 'fill' ? Math.max(1, Math.ceil(a.changes.length / 10)) : 1;
    for (let j = 0; j < a.changes.length; j += per) steps.push({ cells: a.changes.slice(j, j + per), strokeStart: j === 0 && k > 0 });
  });
  replay = { token: {}, timer: 0, steps, pos: 0, display: new Array(CELLS).fill(null), strokes: undoStack.length };
  document.body.classList.add('replaying');
  renderAll(replay.display);
  renderUi();
  scheduleStep(replay.token, 400);
}
function scheduleStep(token, delay) {
  replay.timer = setTimeout(() => step(token), delay);
}
function step(token) {
  if (!replay || replay.token !== token) return;          // a stale timer from a stopped replay
  const s = replay.steps[replay.pos++];
  for (const ch of s.cells) {
    replay.display[ch.i] = ch.to;
    paintCell(ch.i, ch.to);
    cells[ch.i].classList.remove('pop');
    void cells[ch.i].offsetWidth;
    cells[ch.i].classList.add('pop');
  }
  updateProgress();
  if (replay.pos >= replay.steps.length) { finishReplay(); return; }
  const next = replay.steps[replay.pos];
  scheduleStep(token, (next.strokeStart ? STROKE_GAP_MS : BASE_STEP_MS) / speed);
}
function finishReplay() {
  clearTimeout(replay.timer);
  replay = null;
  document.body.classList.remove('replaying');
  renderAll(pixels);                                       // identical to the display buffer by construction
  renderUi('Replay finished');
}
function stopReplay(msg) {
  if (!replay) return;
  clearTimeout(replay.timer);
  replay = null;
  document.body.classList.remove('replaying');
  renderAll(pixels);                                       // jump back to the real artwork
  renderUi(msg);
}

// ---------- ui ----------
function describe(a) {
  const n = a.changes.length;
  const px = n + ' px';
  if (a.kind === 'fill') return 'Fill · ' + px;
  if (a.kind === 'erase') return 'Erase · ' + px;
  return 'Stroke · ' + px;
}
function updateProgress() {
  const bar = $('progressBar');
  const txt = $('progressText');
  if (replay) {
    const pct = Math.round((replay.pos / replay.steps.length) * 100);
    bar.style.width = pct + '%';
    txt.textContent = 'Replaying step ' + replay.pos + ' / ' + replay.steps.length + ' · ' + speed + '×';
  } else {
    bar.style.width = '0%';
    txt.textContent = undoStack.length + ' action' + (undoStack.length === 1 ? '' : 's') + ' recorded' + (redoStack.length ? ' · ' + redoStack.length + ' to redo' : '');
  }
}
let statusTimer = 0;
function renderUi(msg) {
  $('undoBtn').disabled = (!undoStack.length && !cleared) || !!replay;
  $('redoBtn').disabled = !redoStack.length || !!replay;
  replayBtn.querySelector('span').textContent = replay ? 'Stop replay' : 'Replay';
  replayBtn.querySelector('path').setAttribute('d', replay ? 'M6 6h12v12H6z' : 'M7 4v16l13-8z');
  replayBtn.classList.toggle('stop', !!replay);
  replayBtn.disabled = !replay && !undoStack.length;
  $('replayBadge').hidden = !replay;
  grid.setAttribute('aria-disabled', String(!!replay));
  toolBtns.forEach((b) => { b.disabled = !!replay; });
  palette.querySelectorAll('.swatch').forEach((s) => { s.disabled = !!replay; });
  picker.disabled = !!replay;
  $('exportBtn').disabled = !!replay;
  $('clearBtn').disabled = !!replay;          // Stop the replay first; nothing on the board can be edited while it plays
  updateProgress();
  const log = $('log');
  log.textContent = '';
  const items = undoStack.map((a) => ({ a, undone: false })).concat(redoStack.slice().reverse().map((a) => ({ a, undone: true })));
  items.reverse().slice(0, 40).forEach(({ a, undone }) => {
    const li = document.createElement('li');
    if (undone) li.className = 'undone';
    const sw = document.createElement('span');
    sw.className = 'sw';
    if (a.color) sw.style.background = a.color; else sw.classList.add('none');
    const t = document.createElement('span');
    t.textContent = describe(a) + (undone ? ' · undone' : '');
    li.append(sw, t);
    log.appendChild(li);
  });
  $('logEmpty').hidden = items.length > 0;
  if (msg) {
    $('status').textContent = msg;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { $('status').textContent = ''; }, 2600);
  }
}

// ---------- boot ----------
buildGrid();
restore();
renderAll(pixels);
setTool(tool);
setColor(color, false);
document.querySelectorAll('.speed button').forEach((x) => x.setAttribute('aria-checked', String(Number(x.dataset.speed) === speed)));
renderUi();
window.PixelReplay = { get undoStack() { return undoStack; }, get redoStack() { return redoStack; }, get pixels() { return pixels; }, get replaying() { return !!replay; } };
