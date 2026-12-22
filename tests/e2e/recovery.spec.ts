/**
 * 2026-12-22 — what the window does when something under it fails: a cut-off file, a lost
 * graphics context, a crashed page. Only ever through `npm run test:e2e`.
 */
import { test, expect } from '@playwright/test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DROP_COPY, TINY, launch, statusText } from './helpers'

test('a cut-off file says so; a lost graphics context and a crashed page can both be reloaded', async () => {
  test.setTimeout(120_000)
  const dir = await mkdtemp(join(tmpdir(), 'sgvue-e2e-recovery-'))
  // Whole lines, less the last one: what a copy that stopped early can leave.
  const cut = join(dir, 'cut.ifc')
  await writeFile(cut, (await readFile(TINY, 'utf8')).replace(/END-ISO-10303-21;\s*$/, ''))
  const { app, page } = await launch(join(dir, 'profile'), { SGVUE_OPEN_PATHS: cut })
  try {
    await page.getByText(DROP_COPY).click()
    await expect.poll(() => statusText(page), { timeout: 60_000 }).toMatch(/\/\s*[1-9]/)
    await expect(page.getByText('the file ends early — parts of the model may be missing')).toBeVisible()

    await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-role="stage"] canvas')!
      canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext()
    })
    await expect(page.getByText('the graphics driver was reset')).toBeVisible()
    await page.reload()
    await expect(page.getByText(DROP_COPY)).toBeVisible()

    // The native question is answered here with its default, Reload. Playwright cannot read a page
    // that has crashed, reloaded or not, so main says that it loaded again.
    await app.evaluate(({ dialog, BrowserWindow }) => {
      const seen = globalThis as unknown as { seen: string[] }
      seen.seen = []
      dialog.showMessageBox = ((_win: unknown, o: { message: string }) => {
        seen.seen.push(o.message)
        return Promise.resolve({ response: 0, checkboxChecked: false })
      }) as unknown as typeof dialog.showMessageBox
      const page = BrowserWindow.getAllWindows()[0].webContents
      page.on('did-finish-load', () => seen.seen.push('loaded'))
      page.forcefullyCrashRenderer()
    })
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { seen: string[] }).seen), { timeout: 30_000 })
      .toEqual(['SGVue ran into a problem and has to reload.', 'loaded'])
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})
