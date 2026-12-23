/**
 * What the Electron specs share — not a spec itself (`playwright.config.ts` matches
 * `*.spec.ts` only). Every launch here still happens inside `scripts/safe-e2e.cjs` or
 * `scripts/safe-app.cjs`; nothing in this file starts anything on its own.
 */
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

export const ROOT = resolve(__dirname, '../..')
export const MAIN = join(ROOT, 'out/main/index.js')
export const TINY = join(ROOT, 'tests/fixtures/tiny.ifc')
/** 2026-10-01 — the first product web-ifc streams from this one is its highest (`scripts/make-tiny-ifc.py`). */
export const HIGH_FIRST = join(ROOT, 'tests/fixtures/high-first.ifc')

/** `SGVue.dc.html:769` — the drop zone's own copy. */
export const DROP_COPY = 'Drop IFC files here, or click to choose'

/**
 * 2026-11-08 ("Vee Messages") — a stand-in API key for every launch, so the Ask Vee window is
 * ready: without a key its composer is disabled (the not-ready state), and the specs that hold
 * main's turn handlers (`holdTurns`) type into it. **It is not a key**: no turn here reaches the
 * API with it — a spec that sends holds main's handlers first, and a spec about the keyless state
 * passes `ANTHROPIC_API_KEY: ''`. It also keeps a key from the developer's own environment out of
 * every run. Never written to disk: it lives in the launched app's environment only.
 */
export const E2E_KEY = 'e2e-stand-in-not-an-api-key'

/**
 * 2026-11-16 — the specs measure layout in exact CSS pixels (a `1px` border, a 42 px toolbar, a
 * 330 × 420 window), which holds only at a device pixel ratio of 1. A Windows display at 125 %
 * read `0.8px`, 41.6 and 332 × 421, so every launch pins the ratio, as CI's runners already have
 * it. A spec that needs another ratio reads `devicePixelRatio`, which this makes 1.
 */
export const E2E_SCALE_SWITCH = '--force-device-scale-factor=1'

/** 2026-12-23 — what keeps a covered window drawing: the file says why it is one. */
const KEEP_DRAWING = join(__dirname, 'keep-drawing.cjs')

/**
 * Remove a test's temporary directory. On Windows a file in it can stay locked for a moment after
 * the app has exited, and that must not fail a test that passed.
 */
export const removeDir = (dir: string): Promise<void> =>
  rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })

/**
 * The built app (`out/`) on a profile of its own, once its first window has its DOM. If anything
 * after the start fails, the app is closed before the error goes on: no test has it to close.
 */
export async function launch(
  userData: string,
  env: Record<string, string> = {}
): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: [E2E_SCALE_SWITCH, '-r', KEEP_DRAWING, MAIN, `--user-data-dir=${userData}`],
    env: { ...process.env, ANTHROPIC_API_KEY: E2E_KEY, ...env } as Record<string, string>
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    // If a switch ever stops taking, say so here, not as a dozen layout checks a pixel out.
    expect(await page.evaluate(() => window.devicePixelRatio), 'e2e runs at a device pixel ratio of 1').toBe(1)
    expect(
      await app.evaluate(({ app: a }) => a.commandLine.getSwitchValue('disable-features')),
      'a covered window keeps drawing (keep-drawing.cjs)'
    ).toContain('CalculateNativeWinOcclusion')
    return { app, page }
  } catch (error) {
    await app.close().catch(() => undefined)
    throw error
  }
}

/** Click an application menu item by its id: the same handler a person's click runs. */
export const clickMenuItem = (app: ElectronApplication, id: string): Promise<void> =>
  app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId)
    if (!item) throw new Error(`no menu item ${itemId}`)
    item.click()
  }, id)

/** Open Preferences from the real application menu, whichever menu this platform keeps it in. */
export const openPreferences = (app: ElectronApplication): Promise<void> =>
  app.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu()!.items.flatMap((top) => top.submenu?.items ?? [])
    const item = items.find((i) => i.label === 'Preferences…')
    if (!item) throw new Error('no Preferences… in the application menu')
    item.click()
  })

/**
 * What the next native Open dialog answers, in a development build (`src/main/index.ts`): one path,
 * or several joined by `:::`.
 */
export const answerOpenWith = (app: ElectronApplication, paths: string): Promise<void> =>
  app.evaluate((_electron, p) => {
    process.env.SGVUE_OPEN_PATHS = p
  }, paths)

/** The machine's clipboard, as text. A spec that writes it puts back what was on it (text only). */
export const readClipboard = (app: ElectronApplication): Promise<string> =>
  app.evaluate(({ clipboard }) => clipboard.readText())
export const writeClipboard = (app: ElectronApplication, text: string): Promise<void> =>
  app.evaluate(({ clipboard }, t) => (t ? clipboard.writeText(t) : clipboard.clear()), text)

/**
 * The status bar's text. Since 2026-10-01 the bar is a zone of the bottom row and carries
 * `data-role="statusbar"`; a package built before that (`packaged.spec.ts` runs whatever is in
 * `dist/`) has no role, and there it is still the one positioned box that carries the live fps.
 */
export const statusText = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const bar =
      document.querySelector('[data-role="statusbar"]') ??
      [...document.querySelectorAll('div')]
        .filter((e) => {
          const c = getComputedStyle(e)
          return (c.position === 'absolute' || c.position === 'fixed') && / fps/.test(e.textContent || '')
        })
        .pop()
    return (bar?.textContent || '').replace(/\s+/g, ' ').trim()
  })

/**
 * The action bar's text (2026-10-01): undo, redo and the markup counts, which the design kept in
 * the status bar. `''` while the bar is not drawn.
 */
export const actionText = (page: Page): Promise<string> =>
  page.evaluate(() =>
    (document.querySelector('[data-role="actionbar"]')?.textContent || '').replace(/\s+/g, ' ').trim()
  )

/**
 * A click the way a hand does it: the pointer arrives, then clicks where it is.
 *
 * At the default window the toolbar's last button — Schedules, since 2026-10-01 — has its centre
 * inside the view cube's 148 px canvas, over a corner where the cube draws nothing. The canvas
 * passes a mouse through there, but only once it has seen the pointer arrive (`viewer/cube.ts`);
 * Playwright's own `click()` asks what is under the point before it moves the mouse, and waits
 * for ever on the canvas.
 */
export async function handClick(page: Page, selector: string): Promise<void> {
  const b = (await page.locator(selector).boundingBox())!
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2]
  await page.mouse.move(x - 20, y)
  await page.mouse.move(x, y)
  await page.mouse.click(x, y)
}

/**
 * Click the toolbar's Schedules button and return the window it opens.
 *
 * A hand's click, tried again if no window came. The click reaches the button only while the
 * cube's canvas has stepped aside, which it does when the pointer arrives and undoes on a
 * pointer move anywhere else (`viewer/cube.ts`). Under test the page can be sent such a move by
 * a second pointer — the desktop's own cursor, which Playwright does not drive. One run in
 * sixteen lost this click, straight after a window resize; that it was a stray move is inferred
 * (no window opened, and nothing else gives the canvas its events back), not observed. A person
 * has one pointer, so the app has nothing to retry, and a second click that does arrive only
 * brings the one Schedules window forward.
 */
export async function openSchedulesWindow(app: ElectronApplication, page: Page): Promise<Page> {
  const before = app.windows()
  await expect(async () => {
    await handClick(page, 'button[data-tip="schedules"]')
    await expect.poll(() => app.windows().length, { timeout: 4_000 }).toBeGreaterThan(before.length)
  }).toPass({ timeout: 30_000 })
  return app.windows().find((w) => !before.includes(w))!
}

/**
 * 2026-11-07 — the Ask Vee window: since then the chat panel is a window of its own, a child of
 * the main window (`main/vee-window.ts`). Its page is `vee.html`.
 */
export const isVee = (w: Page): boolean => /\/vee\.html(?:[?#]|$)/.test(w.url())

/** The Ask Vee window, once it is open and its panel is drawn. */
export async function veeWindow(app: ElectronApplication): Promise<Page> {
  await expect.poll(() => app.windows().some(isVee), { timeout: 15_000 }).toBe(true)
  const vee = app.windows().find(isVee)!
  await vee.waitForLoadState('domcontentloaded')
  await expect(vee.locator('[data-role="chatlog"]')).toBeVisible()
  return vee
}

/** Click the Ask Vee pill in the main window and return the window it opens. */
export async function openVee(app: ElectronApplication, page: Page): Promise<Page> {
  await page.locator('button[data-tip^="Ask the assistant"]').click()
  return veeWindow(app)
}

/** Whether the Ask Vee window is open. */
export const veeIsOpen = (app: ElectronApplication): boolean => app.windows().some(isVee)

/**
 * Press Esc in the Ask Vee window, and wait until Esc has closed it. The key is sent by main,
 * as the OS sends one (`webContents.sendInputEvent`), and nothing waits on the page that the key
 * closes: Playwright's own `keyboard.press` is still waiting on that page for the key-up when the
 * window goes, and throws "Target page closed". The window must close; `veeIsOpen` says it did.
 */
export async function escapeClosesVee(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => /\/vee\.html(#|$)/.test(x.webContents.getURL()))
    if (!w) throw new Error('no Ask Vee window to press Esc in')
    w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  })
  await expect.poll(() => veeIsOpen(app)).toBe(false)
}

/** The landing page's demo button (2026-09-24): the design's own four-model mock federation. */
export const DEMO = 'try the demo building →'

/**
 * 2026-11-08 ("Vee Messages") — the demo building open in the main window, the Ask Vee window
 * open on it, and main's turn handlers held (`holdTurns`). `main` is the main window — the model,
 * the property card, the toolbar — and `vee` the Ask Vee window, where every chat control and the
 * trace are. With `media`, both windows ask for it: each asks for reduced motion on its own, and
 * the trace is drawn in the Vee window.
 */
export async function demoWithVee(
  userData: string,
  media?: { reducedMotion: 'reduce' }
): Promise<{ app: ElectronApplication; main: Page; vee: Page }> {
  const { app, page: main } = await launch(userData)
  if (media) await main.emulateMedia(media)
  await main.getByRole('button', { name: DEMO }).click()
  await expect(main.locator('[data-role="landing"]')).toHaveCount(0, { timeout: 60_000 })
  const vee = await openVee(app, main)
  if (media) await vee.emulateMedia(media)
  await holdTurns(app)
  return { app, main, vee }
}

/** Type a question into the Ask Vee window's composer and press Enter, as a hand does. */
export async function askVee(vee: Page, text: string): Promise<void> {
  await vee.locator('[data-role="chatinput"]').fill(text)
  await vee.locator('[data-role="chatinput"]').press('Enter')
}

/** The session `main/sessions.ts` wrote into this profile. */
export const readSession = async (userData: string): Promise<{ payload: Record<string, unknown> }> =>
  JSON.parse(await readFile(join(userData, 'sessions', 'last.json'), 'utf8'))

/** The model keys of that session, for a poll: `null` until it is written. */
export const sessionModels = (userData: string) => async (): Promise<unknown> => {
  try {
    return (await readSession(userData)).payload.models
  } catch {
    return null
  }
}

/** The viewport, clear of the toolbar, the view cube and the status bar's live fps. */
export async function viewportClip(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const vp = (await page.locator('[data-role="viewport"]').boundingBox())!
  return { x: vp.x + 20, y: vp.y + 90, width: vp.width - 220, height: vp.height - 180 }
}

/**
 * A capture taken once two in a row agree: the pointer is moved off the canvas and off every
 * tooltip first, so the boot ease-in, a camera move and any fade are all over by then.
 *
 * 2026-09-25 (phase 4 review item): **both captures of the agreeing pair are taken at least
 * `minDelayMs` after the call** — the action it follows. Two captures 250 ms apart used to agree
 * *before* the change had reached a frame (the viewer draws on demand, and a toggle's first
 * frame can land later than the first capture), so "Original materials off" compared the old
 * picture with itself and failed now and then. 500 ms is past every fade and ease in the scene
 * (220 ms crossfade, the camera's ease) with room to spare.
 *
 * A picture still moving after 30 looks is an error, not an answer (2026-12-23): it used to be
 * returned, and whatever it was compared with then failed, or passed, for no reason anyone could see.
 */
export async function settledShot(
  page: Page,
  minDelayMs = 500,
  region?: { x: number; y: number; width: number; height: number }
): Promise<Buffer> {
  const start = Date.now()
  const clip = region ?? (await viewportClip(page))
  await page.mouse.move(5, clip.y + clip.height + 60)
  await page.waitForTimeout(Math.max(0, minDelayMs - (Date.now() - start)))
  let last = await page.screenshot({ clip })
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(250)
    const next = await page.screenshot({ clip })
    if (next.equals(last)) return next
    last = next
  }
  throw new Error('the view never settled: no two captures in a row agreed in 30 tries')
}

/** Pixels that differ between two captures, decoded by the page itself. */
export const pixelsDiffer = (page: Page, a: Buffer, b: Buffer): Promise<number> =>
  page.evaluate(
    async ([x, y]) => {
      const decode = async (b64: string): Promise<Uint8ClampedArray> => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
        const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
        const c = new OffscreenCanvas(bmp.width, bmp.height)
        const g = c.getContext('2d')!
        g.drawImage(bmp, 0, 0)
        return g.getImageData(0, 0, bmp.width, bmp.height).data
      }
      const [p, q] = await Promise.all([decode(x), decode(y)])
      let n = 0
      for (let i = 0; i < p.length; i += 4) {
        if (p[i] !== q[i] || p[i + 1] !== q[i + 1] || p[i + 2] !== q[i + 2]) n++
      }
      return n
    },
    [a.toString('base64'), b.toString('base64')] as const
  )

/* ────────────────────────────── a held assistant turn ────────────────────────────── */

/*
 * **No API, no key, and no `window.__sgvueDev`** — the suite runs the production bundle. A turn
 * is a conversation between main and the renderer: the renderer asks for one (`ai:turn:start`),
 * main sends events (`ai:event`) and tool calls (`ai:tool:exec`), the renderer answers each call
 * (`ai:tool:result`). A spec replaces **main's two turn handlers** with a pair that only remember
 * the turn, and then sends the events itself over the real channels; everything on the
 * renderer's side — `sendChat`, the real executors on the loaded federation, the panel — is the
 * app's own. (Moved here from `vee-trace.spec.ts` on 2026-10-02, when a second spec needed it;
 * the answers are recorded since then.)
 */

/** A tool call's answer, as the renderer sends it back to main. */
export interface ToolAnswer {
  turnId: string
  callId: string
  ok: boolean
  result?: unknown
  message?: string
}

/** What the stand-in for main keeps of the turn the renderer asked for. */
export interface Held {
  id: string
  wc: { send(channel: string, payload: unknown): void } | null
  aborted: string[]
  calls: number
  /** Every answer to a tool call, in the order they came back — what the model would have read. */
  results: ToolAnswer[]
  /** 2026-10-08 — the question and the quote of the latest turn, as main was handed them. */
  asked?: { userText: string; quote: { who: string; text: string } | null }
}

/** Main's two turn handlers, replaced: remember the turn; answer a stop as main does. */
export async function holdTurns(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const held: Held = { id: '', wc: null, aborted: [], calls: 0, results: [] }
    ;(globalThis as unknown as { __turn: Held }).__turn = held
    ipcMain.removeHandler('ai:turn:start')
    ipcMain.removeHandler('ai:turn:abort')
    ipcMain.handle(
      'ai:turn:start',
      (event, raw: { turnId: string; userText: string; quote?: { who: string; text: string } | null }) => {
        held.id = raw.turnId
        held.wc = event.sender
        held.asked = { userText: raw.userText, quote: raw.quote ?? null }
      }
    )
    ipcMain.handle('ai:turn:abort', (event, raw: { turnId: string }) => {
      held.aborted.push(raw.turnId)
      event.sender.send('ai:event', { type: 'aborted', turnId: raw.turnId })
    })
    // Beside main's own listener, which finds no call of its own waiting and does nothing.
    ipcMain.on('ai:tool:result', (_event, raw: ToolAnswer) => {
      held.results.push(raw)
    })
  })
}

/** What the stand-in for main holds now. */
export const held = (app: ElectronApplication): Promise<Held> =>
  app.evaluate(() => (globalThis as unknown as { __turn: Held }).__turn)

/**
 * Until main holds a turn. A question reaches main from the main window's renderer, which the
 * Vee window hands it over their port and which builds the turn's view state and schema first
 * (2026-11-07), so on the first turn it can still be on its way when the test's next line runs.
 * (On a later turn the one before it is still held: `heldTurn` waits for the new one's id.)
 */
async function turnHeld(app: ElectronApplication): Promise<void> {
  await expect
    .poll(() => app.evaluate(() => !!(globalThis as unknown as { __turn?: Held }).__turn?.wc), {
      message: 'no turn reached main'
    })
    .toBe(true)
}

/** One event of the turn, as main's gateway sends it. */
export const emit = async (app: ElectronApplication, event: Record<string, unknown>): Promise<void> => {
  await turnHeld(app)
  return app.evaluate((_electron, ev) => {
    const held = (globalThis as unknown as { __turn: Held }).__turn
    held.wc!.send('ai:event', { ...ev, turnId: held.id })
  }, event)
}

/** One tool call: the stream announces it, then main forwards it for the renderer to run. */
export const tool = async (app: ElectronApplication, name: string, input: unknown = {}): Promise<void> => {
  await turnHeld(app)
  return app.evaluate(
    (_electron, call) => {
      const held = (globalThis as unknown as { __turn: Held }).__turn
      held.wc!.send('ai:event', { type: 'tool_start', turnId: held.id, name: call.name })
      held.wc!.send('ai:tool:exec', { turnId: held.id, callId: `c${++held.calls}`, name: call.name, input: call.input })
    },
    { name, input }
  )
}

/** The answers so far. */
export const toolResults = (app: ElectronApplication): Promise<ToolAnswer[]> =>
  app.evaluate(() => (globalThis as unknown as { __turn: Held }).__turn.results)

/**
 * One whole turn over the held channels: the question, each call run by the app's own executor and
 * answered, the reply. Returns the reply's row once it rests — by its own index, so that it is still
 * this reply's row after later turns — and the answers.
 *
 * It waits for main to hold **this** question's turn. The one before is held until then, and a call
 * sent for it is a call for a turn that is over, which the app drops (2026-12-23).
 */
export async function heldTurn(
  app: ElectronApplication,
  vee: Page,
  question: string,
  calls: [string, unknown][],
  reply = 'Done.'
): Promise<{ row: Locator; results: ToolAnswer[] }> {
  const send = vee.locator('button[data-part="send"]')
  const { id, results } = await held(app)
  await askVee(vee, question)
  await expect(send).toHaveAttribute('aria-label', 'Stop')
  await expect.poll(async () => (await held(app)).id, { message: 'the question never reached main' }).not.toBe(id)
  for (const [name, input] of calls) await tool(app, name, input)
  await expect.poll(async () => (await toolResults(app)).length).toBe(results.length + calls.length)
  await emit(app, { type: 'done', text: reply, rounds: 2 })
  await expect(send).toHaveAttribute('aria-label', 'Send (Enter)')
  const last = vee.locator('[data-role="chatlog"] > [data-row]').last()
  await expect(last).not.toHaveAttribute('aria-hidden', 'true')
  const row = vee.locator(`[data-role="chatlog"] > [data-row="${await last.getAttribute('data-row')}"]`)
  return { row, results: (await toolResults(app)).slice(results.length) }
}

/* ────────────────────────────── the Schedules window ────────────────────────────── */

/** A control of the Schedules window, by its `data-act`. */
export const act = (win: Page, name: string, more = ''): Locator => win.locator(`[data-act="${name}"]${more}`)
export const pop = (win: Page): Locator => win.locator('#popover')
export const library = (win: Page): Locator => win.locator('.overlay-card[aria-label="Templates"]')
/** The heading of the definition's column `i`. */
export const heading = (win: Page, i: number): Locator => win.locator(`table.schedule thead th[data-defcol="${i}"]`)

/**
 * Import a schedule file into Mine — the native Open dialog answered in main — and Use it; the
 * window asks to replace only when the schedule on screen was edited.
 */
export async function importAndUse(app: ElectronApplication, sched: Page, path: string, name: string): Promise<void> {
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog
  }, path)
  await act(sched, 'open-library').first().click()
  await library(sched).locator('[data-act="import-schedule"]').click()
  await expect(sched.locator('.toast')).toHaveText(`Imported “${name}” into Mine.`)
  await library(sched).locator('[data-act="library-use"]').click()
  const replace = sched.locator('.dlg').getByRole('button', { name: 'Replace' })
  if (await replace.isVisible()) await replace.click()
  await expect(library(sched)).toHaveCount(0)
  await expect(sched.locator('.schedule-title')).toHaveText(name)
}
