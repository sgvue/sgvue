/**
 * How `scripts/safe-e2e.cjs` divides the whole suite, and how it knows a stale build
 * (2026-12-23) — the pure half, `scripts/lib/e2e-parts.cjs`. Nothing here starts Electron.
 *
 * `npm run test:e2e` with no spec named cannot finish inside the guard's 600 s on Windows, so it
 * runs as parts. A spec in no part would never run and nobody would know; one in two parts would
 * run twice. And an `out/` built for another version cost four false failures at 1.7.0.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

interface Part {
  name: string
  specs: string[]
}
interface PartResult {
  name: string
  code: number | null
}
const { hasSpecArg, runParts, splitParts, staleBuild } = createRequire(import.meta.url)(
  '../../scripts/lib/e2e-parts.cjs'
) as {
  hasSpecArg(args: readonly string[]): boolean
  runParts(parts: readonly Part[], run: (part: Part) => Promise<number>): Promise<{ code: number; results: PartResult[] }>
  splitParts(files: readonly string[]): Part[]
  staleBuild(mainBundle: string, version: string): string | null
}

const ROOT = join(__dirname, '..', '..')
const E2E = readdirSync(join(ROOT, 'tests/e2e'))
const SPECS = E2E.filter((f) => f.endsWith('.spec.ts')).sort()

describe('the suite in parts', () => {
  it('every spec in tests/e2e is in exactly one part, and nothing else is', () => {
    const parts = splitParts(E2E)
    expect(SPECS.length).toBeGreaterThan(15)
    expect(parts.flatMap((p) => p.specs).sort()).toEqual(SPECS)
    expect(parts.length).toBeGreaterThan(1)
    for (const p of parts) expect([p.name, p.specs.length > 0]).toEqual([p.name, true])
    // A name in the lists that no file carries any more would leave its part short in silence.
    expect(parts.map((p) => p.name)).toEqual(['smoke', 'schedules', 'vee', 'rest'])
    expect(parts[1].specs).toHaveLength(4)
    expect(parts[2].specs).toHaveLength(4)
  })

  it('a new spec, which no list names, is in the last part', () => {
    const parts = splitParts([...E2E, 'brand-new.spec.ts', 'not-a-spec.ts'])
    expect(parts.at(-1)!.specs).toContain('brand-new.spec.ts')
    expect(parts.flatMap((p) => p.specs)).not.toContain('not-a-spec.ts')
  })

  it('a part with no spec left in it is not run', () => {
    expect(splitParts(['smoke.spec.ts', 'feet.spec.ts'])).toEqual([
      { name: 'smoke', specs: ['smoke.spec.ts'] },
      { name: 'rest', specs: ['feet.spec.ts'] }
    ])
  })
})

describe('running the parts', () => {
  const parts: Part[] = ['a', 'b', 'c'].map((name) => ({ name, specs: [`${name}.spec.ts`] }))
  /** Runs them with these exit codes, and says which were started and how many ran at once. */
  const runWith = async (codes: number[]): Promise<{ started: string[]; most: number; code: number; results: PartResult[] }> => {
    const started: string[] = []
    let [now, most] = [0, 0]
    const out = await runParts(parts, async (part) => {
      started.push(part.name)
      most = Math.max(most, ++now)
      await new Promise((r) => setTimeout(r, 1))
      now--
      return codes[started.length - 1]
    })
    return { started, most, ...out }
  }

  it('one after another, and 0 only when every part passed', async () => {
    expect(await runWith([0, 0, 0])).toMatchObject({ started: ['a', 'b', 'c'], most: 1, code: 0 })
  })

  it('a part whose tests failed does not stop the others, and the run has failed', async () => {
    const ran = await runWith([1, 0, 0])
    expect(ran).toMatchObject({ started: ['a', 'b', 'c'], code: 1 })
    expect(ran.results.map((r) => r.code)).toEqual([1, 0, 0])
  })

  it.each([2, 66, 69])('a tripped guard or a refusal (%i) stops: the rest are not run', async (code) => {
    const ran = await runWith([0, code, 0])
    expect(ran).toMatchObject({ started: ['a', 'b'], code })
    expect(ran.results).toEqual([
      { name: 'a', code: 0 },
      { name: 'b', code },
      { name: 'c', code: null }
    ])
  })
})

describe('whether a spec was named', () => {
  it.each([
    [[]],
    [['--grep', 'tests/e2e/smoke.spec.ts']],
    [['-g', 'the share link']],
    [['--grep=share', '-x']],
    [['--repeat-each', '3', '--timeout', '5000', '--list']],
    // An optional value: what follows is the flag's own word, not a file.
    [['-u', 'all', '--quiet']]
  ])('%j names none', (args) => {
    expect(hasSpecArg(args)).toBe(false)
  })

  it.each([
    [['tests/e2e/gpu.spec.ts']],
    [['smoke']],
    [['--grep', 'share', 'tests/e2e/smoke.spec.ts']],
    [['tests/e2e/smoke.spec.ts:42', '--repeat-each', '3']],
    [['--quiet', 'smoke']],
    [['-u', 'smoke']]
  ])('%j names one', (args) => {
    expect(hasSpecArg(args)).toBe(true)
  })
})

describe('a stale build', () => {
  const bundle = (v: string): string =>
    `async function checkForUpdate(running) {}\n    return checkForUpdate(${JSON.stringify(v)});\n`

  it('is one whose version is not package.json’s, and the answer says what to run', () => {
    expect(staleBuild(bundle('1.7.0'), '1.7.0')).toBeNull()
    const said = staleBuild(bundle('1.6.1'), '1.7.0')
    expect(said).toContain('1.6.1')
    expect(said).toContain('1.7.0')
    expect(said).toContain('npm run build')
  })

  it('is also one whose version cannot be read', () => {
    expect(staleBuild('nothing here', '1.7.0')).toContain('npm run build')
  })

  it('reads the call main really makes', () => {
    const main = readFileSync(join(ROOT, 'src/main/index.ts'), 'utf8')
    expect(main).toContain('checkForUpdate(__APP_VERSION__)')
  })
})
