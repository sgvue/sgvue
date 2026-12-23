/**
 * 2026-11-24 — itemise off, combine by sort value: one row per distinct value of the sort levels,
 * as Revit does with "Itemize every instance" unticked (owner-approved prototype
 * `prototype/revit-rows/`). The built app, the demo building, the real Schedules window.
 *
 * The schedule arrives the way a schedule file does — the library's Import (the native Open
 * dialog stubbed in main, as `schedules.spec.ts` does) and Use — from the compatibility corpus's
 * `current/doors.schedule.json`, which is sorted by Level and itemised. The Rows popover then
 * goes from "Every element" to "Merge identical" and on to "One row per sort value". Every door has
 * its own Mark, so Mark reads <varies>.
 *
 * Run it only through `node scripts/safe-e2e.cjs` (`npm run test:e2e`).
 *
 *   SGVUE_SHOTS=<dir>   also writes `combine-table-<theme>.png` (the table) and
 *                       `combine-rows-<theme>.png` (the Rows popover open), both themes
 */
import { test, expect, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DEMO, launch, openSchedulesWindow, ROOT, act, pop, importAndUse, removeDir } from './helpers'

const FIXTURE = join(ROOT, 'tests/fixtures/compat/current/doors.schedule.json')

let dir = ''

test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sgvue-combine-'))
})

test.afterEach(async () => {
  await removeDir(dir)
})

const rowsChip = (win: Page) => act(win, 'vb-open', '[data-v="rows"]')
const toggleTheme = (page: Page): Promise<void> => page.locator('button[data-tip="Light / dark"]').click()

test('itemise off, by sort value: one row per Level, <varies> where the doors differ, the chip says so', async () => {
  test.setTimeout(120_000)
  const written = JSON.parse(await readFile(FIXTURE, 'utf8')) as { name: string; sort: unknown[]; itemize: boolean }
  expect(written.itemize).toBe(true)
  expect(written.sort).toHaveLength(1)
  const shots = process.env.SGVUE_SHOTS ? resolve(ROOT, process.env.SGVUE_SHOTS) : ''
  if (shots) await mkdir(shots, { recursive: true })

  const { app, page } = await launch(dir)
  try {
    await page.getByRole('button', { name: DEMO }).click()
    await expect(page.locator('[data-role="landing"]')).toHaveCount(0, { timeout: 60_000 })
    const sched = await openSchedulesWindow(app, page)
    await sched.waitForLoadState('domcontentloaded')
    await sched.setViewportSize({ width: 1180, height: 760 })
    await expect(sched.locator('.rail-item[data-act="category"]').first()).toBeVisible()

    const file = join(dir, 'doors.schedule.json')
    await writeFile(file, JSON.stringify(written))
    await importAndUse(app, sched, file, written.name)
    await expect(sched.locator('tr.data').first()).toBeVisible()
    const itemised = await sched.locator('tr.data').count()
    await expect(rowsChip(sched)).toHaveAttribute('aria-label', 'Rows: every element')
    await expect(sched.locator('td.varies')).toHaveCount(0)

    // 1 — the Rows chip opens one choice of three (since 2026-11-25): Every element | Merge
    // identical | One row per sort value. "Merge identical" first.
    await rowsChip(sched).click()
    await expect(pop(sched).locator('[data-act="rows-mode"][data-v="every"]')).toHaveAttribute('aria-pressed', 'true')
    await pop(sched).locator('[data-act="rows-mode"][data-v="merge"]').click()
    await expect(pop(sched).locator('[data-act="rows-mode"][data-v="merge"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(rowsChip(sched)).toHaveAttribute('aria-label', 'Rows: identical rows merged')

    // 2 — One row per sort value: one row per Level, the chip and the hint say so.
    await pop(sched).locator('[data-act="rows-mode"][data-v="sort"]').click()
    await expect(pop(sched).locator('[data-act="rows-mode"][data-v="sort"]')).toHaveAttribute('aria-pressed', 'true')
    await expect(rowsChip(sched)).toHaveAttribute('aria-label', 'Rows: one row per Level')
    await expect(pop(sched).locator('.rows-hint')).toContainText('One row per Level.')
    const combined = await sched.locator('tr.data').count()
    expect(combined).toBeGreaterThan(0)
    expect(combined).toBeLessThan(itemised)

    // 3 — a <varies> cell is there, drawn muted, with no colour rule's style.
    const varies = sched.locator('table.schedule td.varies')
    await expect(varies.first()).toHaveText('<varies>')
    const look = await varies.first().evaluate((td) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--muted)'
      document.body.append(probe)
      const muted = getComputedStyle(probe).color
      probe.remove()
      return { color: getComputedStyle(td).color, muted, style: td.getAttribute('style') }
    })
    expect(look).toEqual({ color: look.muted, muted: look.muted, style: null })

    // 4 — the status line names the sort field.
    await expect(sched.locator('#status-bar')).toContainText('by Level')

    // 5 — the screenshots, both themes: the table, then the Rows popover open.
    if (shots) {
      await sched.keyboard.press('Escape')
      for (const theme of ['light', 'dark']) {
        const current = await page.evaluate(() => document.documentElement.dataset.theme ?? 'dark')
        if (current !== theme) await toggleTheme(page)
        await expect.poll(() => sched.evaluate(() => document.documentElement.dataset.theme)).toBe(theme)
        await sched.mouse.move(5, 5)
        await sched.waitForTimeout(250)
        await writeFile(join(shots, `combine-table-${theme}.png`), await sched.locator('table.schedule').screenshot())
        await rowsChip(sched).click()
        await expect(pop(sched).locator('[data-act="rows-mode"]').first()).toBeVisible()
        await sched.waitForTimeout(250)
        await writeFile(join(shots, `combine-rows-${theme}.png`), await sched.screenshot())
        await sched.keyboard.press('Escape')
      }
    }

    // 6 — undo takes the combine back to identical rows.
    await act(sched, 'undo').click()
    await expect(rowsChip(sched)).toHaveAttribute('aria-label', 'Rows: identical rows merged')
    await expect(sched.locator('td.varies')).toHaveCount(0)
  } finally {
    await app.close()
  }
})
