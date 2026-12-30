/**
 * The defects of the 2026-12-30 review in the store, the upload queue, the project file, the
 * share link and the parser, each as the steps that showed it.
 */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockGeometryChunks, mockModelIndex } from '../../src/renderer/dev/mock-adapter'
import { installBoot } from '../../src/renderer/model/boot'
import { federation, type BatchItem } from '../../src/renderer/model/federation-store'
import { snapshotFor } from '../../src/renderer/model/project'
import { disposeUploads, openPaths } from '../../src/renderer/model/upload-pipeline'
import { useShell, type ShellState } from '../../src/renderer/state/shell'
import { fmtV } from '../../src/shared/fmt'
import { visFn } from '../../src/shared/rules'
import { decodeState, encodeState, type SessionPayload } from '../../src/shared/session-codec'
import { buildModelIndex } from '../../src/worker/index-builder'
import { createReadOnlyIfcSource } from '../../src/worker/ifc-source'
import { memoryStorage, resetShell, stubViewer } from './stub-viewer'

const st = (): ShellState => useShell.getState()
const visible = (): number => st().federation.elements.filter(visFn(st())).length
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(20_000)

/** The mock model `key`, loaded from the path `/as`. */
const item = (key: string, as = key): BatchItem =>
  ({
    index: { ...mockModelIndex(key), modelKey: as },
    chunks: mockGeometryChunks(key),
    offset: [0, 0, 0],
    file: { key: as, path: '/' + as, name: as + '.ifc', sha256: as }
  }) as BatchItem

/** A share link to these files, with the view it carries. */
const link = (files: { key: string; sha256: string }[]): SessionPayload =>
  decodeState(
    encodeState({
      files: files.map((f, slot) => ({ ...f, path: '/' + f.key, name: f.key + '.ifc', slot })),
      storeyVis: { L2: false },
      theme: 'light'
    } as unknown as SessionPayload)
  )!

describe('with models on screen', () => {
  const admitted: string[] = []
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('localStorage', memoryStorage())
    vi.stubGlobal('__APP_VERSION__', 'test')
    resetShell()
    admitted.length = 0
    const bridge: Record<string, unknown> = {
      admitPaths: async (paths: string[]) => {
        admitted.push(...paths)
        return { files: paths.map((path) => ({ path, name: path.slice(1) + '.ifc', size: 1 })), refused: [] }
      },
      fileUrl: async () => ({ url: 'x' }),
      addRecent: async () => [],
      listRecents: async () => [],
      confirmReplace: async () => true
    }
    vi.stubGlobal('window', {
      addEventListener: () => {},
      removeEventListener: () => {},
      sgvue: new Proxy(bridge, {
        get: (t, k) => t[k as string] ?? (String(k).startsWith('on') ? () => () => {} : async () => undefined)
      })
    })
    vi.stubGlobal('fetch', async () => ({ ok: true, blob: async () => new Blob(['x']) }))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(federation, 'prepare').mockImplementation(async (f) => {
      if (f.key === 'BAD') throw new Error('could not open')
      return f.key === 'NEW' ? item('STR', 'NEW') : item(f.key!)
    })
    federation.attach(stubViewer({ addModel: async () => {}, removeModel: () => [], debug: () => ({}), elementIds: () => [] }))
  })
  afterEach(() => {
    disposeUploads()
    federation.resetUnshown()
    federation.attach(null)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('a project is still saved after the 3D view has stopped', async () => {
    await federation.addBatch([item('ARC')])
    st().hide([federation.current.elements[0].id])
    federation.attach(null)
    useShell.setState({ booted: false, ready: false, initErr: 'The 3D view stopped' })
    const saved = snapshotFor(1)
    expect(saved.reason).toBeNull()
    expect(JSON.parse(saved.text!).format).toBe('sgvue-project')
  })

  it('a load whose 3D view stopped leaves the message up and opens nothing', async () => {
    let reveal = (): void => {}
    const joining = federation.addBatch([item('ARC')], new Promise<void>((r) => (reveal = r)))
    await vi.advanceTimersByTimeAsync(100)
    federation.attach(null)
    reveal()
    expect(await joining).toBe(false)
    expect(st().booted).toBe(false)

    useShell.setState({ initErr: 'The 3D view stopped' })
    await openPaths(['/STR'])
    await settle()
    expect(st().initErr).toBe('The 3D view stopped')
  })

  it('a link none of whose files opens leaves its view behind', async () => {
    await openPaths(['/ARC'])
    await settle()
    useShell.setState({ theme: 'dark', storeyVis: { L1: false } })
    await openPaths(['/BAD'], link([{ key: 'BAD', sha256: 'b' }]))
    await settle()
    await openPaths(['/STR'])
    await settle()
    expect(st().loaded).toEqual(['ARC', 'STR'])
    expect([st().theme, st().storeyVis]).toEqual(['dark', { L1: false }])
  })

  it('a link with one bad file still restores with the good one', async () => {
    await openPaths(['/ARC'])
    await settle()
    useShell.setState({ theme: 'dark' })
    await openPaths(['/BAD', '/STR'], link([{ key: 'BAD', sha256: 'b' }, { key: 'STR', sha256: 'STR' }]))
    await settle()
    expect(st().theme).toBe('light')
  })

  it('a refused link takes out its own files, not one the user added beside them', async () => {
    await openPaths(['/ARC'])
    await settle()
    await openPaths(['/STR'], link([{ key: 'STR', sha256: 'another' }]))
    await openPaths(['/MEP'])
    await settle()
    expect(st().loaded).toEqual(['ARC', 'MEP'])
  })

  describe('a request waiting for Apply', () => {
    /** A held "isolate these", as `chatFinish` leaves it. */
    const hold = (ids: number[]): void => {
      const { hidden, storeyVis, modelVis, stack, federation: f } = st()
      const keep = new Set(ids)
      const patch = { hidden: Object.fromEntries(f.elements.filter((e) => !keep.has(e.id)).map((e) => [e.id, true])) }
      const models = f.models.map((m) => ({ key: m.meta.modelKey, sha256: m.meta.sha256, slot: m.slot }))
      const pending = { label: 'isolate', patch, base: { hidden, storeyVis, modelVis, stack } }
      useShell.setState({ chatMsgs: [{ id: 'm', role: 'assistant', text: '', pending, models }] as never })
    }

    it('is refused in words when it would leave nothing visible', async () => {
      await federation.addBatch([item('ARC')])
      const ids = st().federation.elements.map((e) => e.id)
      hold(ids.slice(0, 3))
      st().hide(ids.slice(0, 3))
      const before = visible()
      st().applyPending(0)
      expect(visible()).toBe(before)
      expect(st().chatMsgs[0].settled?.how).toBe('cancelled')
      expect(st().chatErr).toContain('nothing visible')
    })

    it('is refused once a model it names has gone, and hides nothing of the one in its place', async () => {
      await federation.addBatch([item('ARC'), item('STR')])
      hold(st().federation.elements.filter((e) => e.model === 'ARC').map((e) => e.id))
      await federation.removeModel('STR')
      await federation.addBatch([item('STR', 'NEW')])
      st().applyPending(0)
      expect(st().hidden).toEqual({})
      expect(st().chatErr).toContain('models have changed')
    })

    it('still applies when nothing stands in its way', async () => {
      await federation.addBatch([item('ARC')])
      hold(st().federation.elements.slice(0, 3).map((e) => e.id))
      st().applyPending(0)
      expect(visible()).toBe(3)
      expect(st().chatMsgs[0].settled?.how).not.toBe('cancelled')
    })
  })

  it('the launch link is opened once, not again at every reload', async () => {
    const at = { hash: '#s=' + encodeState(link([{ key: 'ARC', sha256: 'ARC' }])), search: '', pathname: '/index.html' }
    vi.stubGlobal('location', at)
    vi.stubGlobal('history', { replaceState: (_: unknown, __: string, url: string) => (at.hash = /#.*/.exec(url)?.[0] ?? '') })
    for (const opened of [true, false]) {
      admitted.length = 0
      const off = installBoot()
      await settle()
      expect(admitted.includes('/ARC')).toBe(opened)
      off()
    }
  })
})

it('what arithmetic leaves of a zero prints as zero', () => {
  expect([1.42e-14, -3e-12, 0.0004].map(fmtV)).toEqual(['0', '0', '0.0004'])
})

it('a storey with no stated elevation stands where the stated ones are counted from', async () => {
  const src = await createReadOnlyIfcSource()
  try {
    const file = readFileSync(new URL('../fixtures/tiny.ifc', import.meta.url), 'utf8')
      // The site at a height of its own, as a shared-coordinates export puts it.
      .replace('#11=IFCCARTESIANPOINT((0.,0.,0.));', '#11=IFCCARTESIANPOINT((0.,0.,5.05));')
      .replace(/(IFCBUILDINGSTOREY\(.*Level 1.*),[^,]+\);/, '$1,$);')
    const id = src.openFromBuffer(new TextEncoder().encode(file))
    const { storeys } = buildModelIndex(src, id, { modelKey: 'A', fileName: 'A.ifc', sha256: '' })
    expect(file).toContain('5.05')
    expect(storeys.map((s) => [s.name, s.noElevation ?? false])).toEqual([['Level 1', true], ['Level 2', false]])
    expect(storeys[0].elev).toBeCloseTo(0, 6)
  } finally {
    src.dispose()
  }
})
