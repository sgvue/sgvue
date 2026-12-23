/**
 * Dev utility — NOT application code. The pure half of `safe-e2e.cjs` (2026-12-23): how the whole
 * suite is divided, whether a spec was named, and whether `out/` was built for this version.
 * `tests/unit/e2e-parts.test.ts` holds it. It reads nothing and starts nothing.
 */

/**
 * The parts that are named, each meant to finish inside the guard's 600 s on Windows. **Every other spec is in
 * the last part**, `rest`, taken from the directory — so a new spec runs without being listed here.
 */
const NAMED = [
  ['smoke', ['smoke']],
  ['schedules', ['schedules', 'chained-formulas', 'combine-by-sort', 'vee-column-dot']],
  ['vee', ['vee-trace', 'vee-stage2', 'consent-gate', 'assistant-markups']]
]

/** The spec files among `files`, each in exactly one part; a part with none is left out. */
function splitParts(files) {
  const left = new Set(files.filter((f) => f.endsWith('.spec.ts')).sort())
  const parts = NAMED.map(([name, specs]) => ({
    name,
    specs: specs.map((s) => `${s}.spec.ts`).filter((f) => left.delete(f))
  }))
  return [...parts, { name: 'rest', specs: [...left] }].filter((p) => p.specs.length)
}

/**
 * One part after another, never two at once. Failed tests (1) do not stop the parts after them; a
 * tripped guard (2) or a run that was refused or never started (66, 69, 70) does, because the next
 * one would meet the same. `code` is the first that is not 0; a part that was not run has `null`.
 */
async function runParts(parts, run) {
  const results = parts.map((p) => ({ name: p.name, code: null }))
  for (const [i, part] of parts.entries()) {
    results[i].code = await run(part)
    if (results[i].code > 1) return { code: results[i].code, results }
  }
  return { code: results.find((r) => r.code)?.code ?? 0, results }
}

/** Playwright's options that take the next word as their value (`playwright test --help`). */
const TAKES_VALUE = new Set([
  '--add-reporter', '--browser', '-c', '--config', '-g', '--grep', '-G', '--grep-invert',
  '--global-timeout', '-j', '--workers', '--last-failed-file', '--max-failures', '--output',
  '--project', '--repeat-each', '--reporter', '--retries', '--run-agents', '--shard', '--test-list',
  '--test-list-invert', '--timeout', '--trace', '--tsconfig', '--ui-host', '--ui-port',
  '--update-source-method'
])
/** …and those whose value is optional: only one of the option's own words is its value. */
const MAY_TAKE = /^(?:all|changed|missing|none|default)$/

/** Whether Playwright's arguments name a spec (its test filter), rather than only options. */
function hasSpecArg(args) {
  for (let i = 0; i < args.length; i++) {
    if (TAKES_VALUE.has(args[i])) i++
    else if (/^(?:-u|--update-snapshots)$/.test(args[i])) {
      if (MAY_TAKE.test(args[i + 1] ?? '')) i++
    } else if (!args[i].startsWith('-')) return true
  }
  return false
}

/**
 * What to say when `out/main/index.js` was built for another version than `package.json`'s, or
 * `null`. The build writes `__APP_VERSION__` in as a string (`electron.vite.config.ts`); it is read
 * off the update check's call, which main always makes with it (`src/main/index.ts`).
 */
function staleBuild(mainBundle, version) {
  const built = /checkForUpdate\(\s*["']([^"']+)["']/.exec(mainBundle)?.[1]
  if (built === version) return null
  return (
    (built ? `out/ was built as version ${built}` : 'the version out/ was built as cannot be read') +
    ` and package.json says ${version} — run \`npm run build\` first`
  )
}

module.exports = { hasSpecArg, runParts, splitParts, staleBuild }
