# End-to-end test of this app in headless Chromium (Python Playwright). Development only: the page itself
# loads no library and never loads this file.
# Run:  pip install playwright && playwright install chromium
#       python3 tests/e2e.py . /tmp/out            (serves this folder on localhost)
#       python3 tests/e2e.py . /tmp/out https://toukoursin.github.io/script-wars-pixelreplay/   (tests the live site)
# Prints a JSON report; "errors" lists every console error/warning and page error seen.
import sys, json, subprocess, time, os
from playwright.sync_api import sync_playwright
root, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)
url = sys.argv[3] if len(sys.argv) > 3 else None
srv = None
if not url:
    srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8702', '-d', root], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    time.sleep(1); url = 'http://127.0.0.1:8702/'
errs = []; res = {}
HEART = [
 "................",
 "................",
 "...RRR....RRR...",
 "..RRRRR..RRRRR..",
 ".RRWWRRRRRRRRRR.",
 ".RRWRRRRRRRRRRR.",
 ".RRRRRRRRRRRRRR.",
 ".RRRRRRRRRRRRRR.",
 "..RRRRRRRRRRRR..",
 "...RRRRRRRRRR...",
 "....RRRRRRRR....",
 ".....RRRRRR.....",
 "......RRRR......",
 ".......RR.......",
 "................",
 "................"]
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900})
    pg.on('console', lambda m: errs.append(m.type + ': ' + m.text) if m.type in ('error', 'warning') else None)
    pg.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    pg.goto(url); pg.wait_for_timeout(400)
    box = pg.locator('#grid').bounding_box()
    cw = box['width'] / 16
    def cxy(i):
        return box['x'] + (i % 16 + .5) * cw, box['y'] + (i // 16 + .5) * cw
    def drag(cells, release_outside=False):
        x, y = cxy(cells[0]); pg.mouse.move(x, y); pg.mouse.down()
        for c in cells[1:]:
            x, y = cxy(c); pg.mouse.move(x, y, steps=3)
        if release_outside:
            pg.mouse.move(box['x'] + box['width'] + 200, y, steps=5)
        pg.mouse.up()
    # paint heart row by row with red drags
    pg.click('.swatch[data-color="#ff5d73"]')
    for r, row in enumerate(HEART):
        idx = [r * 16 + c for c, ch in enumerate(row) if ch == 'R']
        if idx:
            drag(idx, release_outside=(r == 6))
    res['after_heart_actions'] = pg.evaluate("PixelReplay.undoStack.length")
    res['row6_released_outside_painted'] = pg.evaluate("PixelReplay.pixels.slice(96,112).filter(Boolean).length")
    # move outside after release must not paint
    pg.mouse.move(*cxy(0)); pg.wait_for_timeout(50)
    res['cell0_after_hover'] = pg.evaluate("PixelReplay.pixels[0]")
    # white highlight via single clicks
    pg.click('.swatch[data-color="#ffffff"]')
    for i in [4*16+3, 4*16+4, 5*16+3]:
        x, y = cxy(i); pg.mouse.click(x, y)
    # drag back and forth over same cells
    pg.click('.swatch[data-color="#4a7dff"]')
    drag([14*16+2, 14*16+3, 14*16+4, 14*16+3, 14*16+2, 14*16+5])
    last = pg.evaluate("PixelReplay.undoStack[PixelReplay.undoStack.length-1]")
    res['backforth_changes'] = [(c['i'], c['from'], c['to']) for c in last['changes']]
    n_before = pg.evaluate("PixelReplay.undoStack.length")
    pg.keyboard.press('Control+z')
    res['after_undo'] = [pg.evaluate("PixelReplay.undoStack.length"), pg.evaluate("PixelReplay.redoStack.length"), pg.evaluate("PixelReplay.pixels[14*16+2]")]
    pg.keyboard.press('Control+y')
    res['after_redo'] = [pg.evaluate("PixelReplay.undoStack.length"), pg.evaluate("PixelReplay.redoStack.length")]
    pg.keyboard.press('Control+z')
    x, y = cxy(15*16); pg.mouse.click(x, y)
    res['redo_cleared_after_new_edit'] = pg.evaluate("PixelReplay.redoStack.length")
    pg.keyboard.press('Control+z')
    # eraser
    pg.click('[data-tool="eraser"]')
    drag([13*16+7, 13*16+8]); 
    res['erased'] = pg.evaluate("[PixelReplay.pixels[13*16+7], PixelReplay.pixels[13*16+8]]")
    pg.keyboard.press('Control+z')
    pg.click('[data-tool="brush"]')
    pg.screenshot(path=out + '/p1-art.png')
    art = pg.evaluate("PixelReplay.pixels.slice()")
    # replay at 4x, change speed mid-run, try to paint during replay
    pg.click('.speed [data-speed="4"]')
    pg.click('#replayBtn'); pg.wait_for_timeout(1200)
    res['replaying'] = pg.evaluate("PixelReplay.replaying")
    pg.screenshot(path=out + '/p2-replay.png')
    x, y = cxy(0); pg.mouse.click(x, y)
    pg.keyboard.press('Control+z')
    res['edit_blocked_during_replay'] = pg.evaluate("PixelReplay.pixels[0] === null && PixelReplay.undoStack.length") 
    pg.click('.speed [data-speed="1"]'); pg.wait_for_timeout(300)
    pg.click('.speed [data-speed="4"]')
    for _ in range(80):
        if not pg.evaluate("PixelReplay.replaying"): break
        pg.wait_for_timeout(250)
    res['replay_done'] = not pg.evaluate("PixelReplay.replaying")
    res['art_same_after_replay'] = pg.evaluate("PixelReplay.pixels.slice()") == art
    res['dom_matches'] = pg.evaluate("[...document.querySelectorAll('.cell')].every((c,i)=> (PixelReplay.pixels[i]===null) === !c.classList.contains('on'))")
    # clear during replay
    pg.click('#replayBtn'); pg.wait_for_timeout(500)
    res['clear_disabled_during_replay'] = pg.is_disabled('#clearBtn')
    pg.wait_for_timeout(400); pg.click('#replayBtn'); pg.wait_for_timeout(200)
    pg.click('#clearBtn'); pg.wait_for_timeout(300)
    res['clear_during_replay'] = [pg.evaluate("PixelReplay.replaying"), pg.evaluate("PixelReplay.pixels.filter(Boolean).length"), pg.evaluate("PixelReplay.undoStack.length")]
    pg.keyboard.press('Control+z')
    res['undo_clear_restores'] = pg.evaluate("PixelReplay.pixels.slice()") == art
    pg.reload(); pg.wait_for_timeout(400)
    res['persist_after_reload'] = pg.evaluate("PixelReplay.pixels.slice()") == art and pg.evaluate("PixelReplay.undoStack.length") > 5
    # fill tool
    pg.click('[data-tool="fill"]'); pg.click('.swatch[data-color="#ffc94a"]')
    x, y = cxy(0); pg.mouse.click(x, y)
    res['fill_px'] = len(pg.evaluate("PixelReplay.undoStack[PixelReplay.undoStack.length-1].changes"))
    t0 = time.time(); pg.click('.speed [data-speed="1"]'); pg.click('#replayBtn'); pg.wait_for_timeout(200)
    for _ in range(200):
        if not pg.evaluate("PixelReplay.replaying"): break
        pg.wait_for_timeout(100)
    res['replay_1x_with_fill_s'] = round(time.time() - t0, 1)
    pg.screenshot(path=out + '/p3-fill.png')
    pg.keyboard.press('Control+z')
    # fast drag: only 2 pointer samples across a whole row
    pg.click('[data-tool="brush"]'); pg.click('.swatch[data-color="#2fb67c"]')
    x0, y0 = cxy(15*16); x1, y1 = cxy(15*16 + 15)
    pg.mouse.move(x0, y0); pg.mouse.down(); pg.mouse.move(x1, y1, steps=1); pg.mouse.up()
    res['fast_drag_cells'] = pg.evaluate("PixelReplay.pixels.slice(240,256).filter(c => c === '#2fb67c').length")
    pg.keyboard.press('Control+z')
    # clear, reload, undo restores
    before = pg.evaluate("PixelReplay.pixels.filter(Boolean).length")
    pg.click('#clearBtn'); pg.wait_for_timeout(200); pg.reload(); pg.wait_for_timeout(400)
    pg.keyboard.press('Control+z'); pg.wait_for_timeout(100)
    res['undo_clear_after_reload'] = [before, pg.evaluate("PixelReplay.pixels.filter(Boolean).length")]
    with pg.expect_download() as d:
        pg.click('#exportBtn')
    res['export'] = d.value.suggested_filename
    m = b.new_page(viewport={'width': 390, 'height': 844})
    m.on('console', lambda x: errs.append('m ' + x.type + ': ' + x.text) if x.type in ('error', 'warning') else None)
    m.goto(url); m.wait_for_timeout(500)
    res['mobile_overflow'] = m.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
    m.screenshot(path=out + '/p4-mobile.png', full_page=True)
    b.close()
if srv: srv.terminate()
res['errors'] = errs
json.dump(res, open(out + '/result.json', 'w'), indent=1)
print(json.dumps(res, indent=1))
