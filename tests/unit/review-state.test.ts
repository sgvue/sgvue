/**
 * The defects of the 2026-12-22 review in the store, the upload queue, the SQL bridge and the
 * share link, each as the steps that showed it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockGeometryChunks, mockModelIndex } from '../../src/renderer/dev/mock-adapter'
import {
  federation,
  FederationController,
  type BatchItem
} from '../../src/renderer/model/federation-store'
import { applySession, probeFiles } from '../../src/renderer/model/session'
import { SQL_TIMEOUT_MS, SqlBridge } from '../../src/renderer/model/sql-bridge'
import { disposeUploads, dropFiles, openPaths } from '../../src/renderer/model/upload-pipeline'
import { setViewer, useShell } from '../../src/renderer/state/shell'
import { attr } from '../../src/shared/attr'
import { fmtV } from '../../src/shared/fmt'
import { rebasePatch, type PatchBase } from '../../src/shared/undo'
import { decodeState, encodeState, type SessionPayload } from '../../src/shared/session-codec'
import { disposeFederation, memoryStorage, resetShell, stubViewer } from './stub-viewer'

const viewerStub = (): ReturnType<typeof stubViewer> =>
  stubViewer({ addModel: async () => {}, removeModel: () => [], debug: () => ({}), elementIds: () => [] })

/** The mock model `key`, loaded under the name `as`. */
const item = (key: string, as = key): BatchItem =>
  ({
    index: { ...mockModelIndex(key), modelKey: as },
    chunks: mockGeometryChunks(key),
    offset: [0, 0, 0],
    file: { key: as, path: '/' + as, name: as + '.ifc', sha256: as }
  }) as BatchItem

describe('unloading a model', () => {
  let fed: FederationController
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage())
    resetShell()
    const v = viewerStub()
    setViewer(v)
    fed = new FederationController()
    fed.attach(v)
  })
  afterEach(async () => {
    await disposeFederation(fed)
    setViewer(null)
    vi.unstubAllGlobals()
  })

  it('a viewpoint whose active model was unloaded restores with none active', async () => {
    await fed.addBatch([item('ARC'), item('STR')])
    useShell.setState({ active: 'STR' })
    useShell.getState().saveView()
    await fed.removeModel('STR')
    useShell.getState().restoreView(useShell.getState().views[0])
    expect(useShell.getState().active).toBeNull()
  })

  it('undo does not hide elements of a model loaded into the freed slot', async () => {
    await fed.addBatch([item('ARC'), item('STR')])
    const ids = fed.current.elements.filter((e) => e.model === 'STR').map((e) => e.id)
    useShell.getState().hide(ids.slice(0, 3))
    useShell.getState().showAll()
    await fed.removeModel('STR')
    await fed.addBatch([item('STR', 'OTHER')])
    useShell.getState().step(true)
    expect(Object.keys(useShell.getState().hidden)).toEqual([])
  })

  it('a link opened over a model leaves that model its file name', async () => {
    await fed.addBatch([item('ARC'), item('STR')])
    // What the upload queue has recorded of the two files by the time the link is applied.
    useShell.setState({ uploadNames: { ARC: 'Tower A.ifc', STR: 'Frame.ifc' } })
    applySession(decodeState(encodeState({ uploadNames: { STR: 'Frame.ifc' } } as unknown as SessionPayload))!)
    expect(useShell.getState().uploadNames).toEqual({ ARC: 'Tower A.ifc', STR: 'Frame.ifc' })
  })

  it('a rule on a name every object inherits finds no attribute', async () => {
    await fed.addBatch([item('ARC')])
    expect(attr(fed.current.elements[0], 'constructor')).toBeUndefined()
  })

  it.each([
    { stack: 5 },
    { stack: [null] },
    { hidden: 'x' },
    { hidden: null },
    { storeyVis: null },
    { cam: {} },
    { sections: 5 },
    { modelColors: null },
    { theme: 7 }
  ])('a link carrying %j restores without it', async (bad) => {
    await fed.addBatch([item('ARC')])
    const link = decodeState(encodeState(bad as unknown as SessionPayload))!
    expect(() => applySession(link)).not.toThrow()
    expect(() => useShell.getState().showAll()).not.toThrow()
    expect(['dark', 'light']).toContain(useShell.getState().theme)
  })
})

it.each([[[null]], ['abc'], [[{}]], [5]])('a link whose files are %j opens nothing', async (files) => {
  const link = decodeState(encodeState({ files } as unknown as SessionPayload))!
  expect((await probeFiles(link)).ok).toBe(false)
})

describe('a batch with a bad file', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetShell()
    vi.stubGlobal('window', {
      sgvue: { pathForFile: () => '', admitPaths: async () => [], addRecent: async () => [], confirmReplace: async () => true }
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    federation.attach(viewerStub())
  })
  afterEach(() => {
    disposeUploads()
    federation.resetUnshown()
    federation.attach(null)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each([
    ['first', 100],
    ['last', 15_000]
  ])('opens the good one when the bad one fails %s', async (_when, at) => {
    vi.spyOn(federation, 'prepare').mockImplementation((f) =>
      f.key === 'ARC'
        ? Promise.resolve(item('ARC'))
        : new Promise((_, no) => setTimeout(() => no(new Error('bad file')), at))
    )
    await dropFiles([new File(['x'], 'ARC.ifc'), new File(['x'], 'bad.ifc')])
    await vi.advanceTimersByTimeAsync(120_000)
    expect(useShell.getState().loaded).toEqual(['ARC'])
  })
})

describe('a batch that joined, but not as asked', () => {
  const picked = (...keys: string[]): object => ({
    files: keys.map((k) => ({ path: '/' + k, name: k + '.ifc', size: 1 })),
    refused: []
  })
  beforeEach(() => {
    vi.useFakeTimers()
    resetShell()
    vi.stubGlobal('window', {
      sgvue: {
        admitPaths: async (paths: string[]) => picked(...paths.map((p) => p.slice(1))),
        fileUrl: async () => ({ url: 'x' }),
        addRecent: async () => [],
        confirmReplace: async () => true
      }
    })
    vi.stubGlobal('fetch', async () => ({ ok: true, blob: async () => new Blob(['x']) }))
    federation.attach(viewerStub())
  })
  afterEach(() => {
    disposeUploads()
    federation.resetUnshown()
    federation.attach(null)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })
  const rows = (): string[] => useShell.getState().uploads.filter((u) => u.error).map((u) => u.stage)

  it('a link to a changed file leaves what was open, and says why', async () => {
    vi.spyOn(federation, 'prepare').mockImplementation(async (f) => item(f.key!))
    await openPaths(['/ARC'])
    await vi.advanceTimersByTimeAsync(20_000)
    const link = { files: [{ key: 'STR', path: '/STR', name: 'STR.ifc', sha256: 'older', slot: 1 }] }
    await openPaths(['/STR'], link as unknown as SessionPayload)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(useShell.getState().booted).toBe(true)
    expect(useShell.getState().loaded).toEqual(['ARC'])
    expect(rows()).toEqual([expect.stringContaining('STR.ifc has changed since')])
  })

  it('a file cut short opens, with a row that says so', async () => {
    vi.spyOn(federation, 'prepare').mockImplementation(async (f) => {
      const one = item(f.key!)
      return { ...one, index: { ...one.index, cutOff: true } }
    })
    await openPaths(['/ARC'])
    await vi.advanceTimersByTimeAsync(20_000)
    expect(useShell.getState().loaded).toEqual(['ARC'])
    expect(rows()).toEqual(['the file ends early — parts of the model may be missing'])
  })
})

describe('a held request applied later', () => {
  const step = (id: string, on = true): { id: string; on: boolean } => ({ id, on })
  const base: PatchBase = { hidden: { 1: true }, storeyVis: { L1: false }, modelVis: {}, stack: [step('a'), step('b')] }

  it('keeps what the user hid and showed since', () => {
    const now = { ...base, hidden: { 9: true } }
    expect(rebasePatch({ hidden: { 1: true, 2: true } }, base, now)).toEqual({ hidden: { 9: true, 2: true } })
    // An isolate clears the storey switches it found; one turned off since stays off.
    const storeys = { ...base, storeyVis: { L1: false, L2: false } }
    expect(rebasePatch({ storeyVis: {} }, base, storeys)).toEqual({ storeyVis: { L2: false } })
    // So does one the request only names as shown, as it already was.
    const named = { storeyVis: { L1: true, L2: true, L3: false } }
    expect(rebasePatch(named, base, storeys)).toEqual({ storeyVis: { L1: true, L2: false, L3: false } })
  })

  it('keeps filter steps added since, and applies the ones it changed, removed and added', () => {
    const now = { ...base, stack: [...base.stack, step('user')] }
    const patch = { stack: [step('b', false), step('new')] }
    expect(rebasePatch(patch, base, now).stack).toEqual([step('b', false), step('user'), step('new')])
  })

  it('is what Apply runs', () => {
    resetShell()
    useShell.setState({ hidden: { 9: true } })
    const pending = { label: 'hide 1', patch: { hidden: { 2: true } }, base: { ...base, hidden: {} } }
    useShell.setState({ chatMsgs: [{ id: 'm', role: 'assistant', text: '', pending }] as never })
    const s = useShell.getState()
    s.applyPending(0)
    expect(useShell.getState().hidden).toEqual({ 9: true, 2: true })
  })

  it('is the patch itself when nothing changed', () => {
    const patch = { hidden: { 2: true }, stack: [step('new')] }
    expect(rebasePatch(patch, base, base)).toEqual(patch)
  })
})

it('a small value is not printed as nothing', () => {
  expect([0.0004, -0.00012345, 0, 0.38, 0.1234567, 0.0125].map(fmtV)).toEqual(['0.0004', '-0.000123', '0', '0.38', '0.123', '0.0125'])
})

it('a build queued behind a query that times out is sent to the new worker', async () => {
  interface Sent {
    type: string
    payload?: unknown
  }
  const workers: { sent: Sent[]; onmessage: ((e: { data: unknown }) => void) | null }[] = []
  class FakeWorker {
    sent: Sent[] = []
    onmessage: ((e: { data: unknown }) => void) | null = null
    onerror = null
    constructor() {
      workers.push(this)
    }
    postMessage(r: Sent): void {
      this.sent.push(r)
    }
    terminate(): void {}
  }
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 9; i++) await Promise.resolve()
  }
  vi.useFakeTimers()
  vi.stubGlobal('Worker', FakeWorker)
  try {
    const bridge = new SqlBridge()
    const first = bridge.build({} as never)
    await flush()
    workers[0].onmessage!({ data: { type: 'ready', bytes: new Uint8Array([1]), elements: 10, ms: 1 } })
    await first
    bridge.query('runaway').catch(() => {})
    await flush()
    const next = bridge.build({ models: 'new' } as never)
    await flush()
    await vi.advanceTimersByTimeAsync(SQL_TIMEOUT_MS)
    await flush()
    expect(workers[1].sent.map((r) => r.type)).toEqual(['build'])
    expect(workers[1].sent[0].payload).toEqual({ models: 'new' })
    workers[1].onmessage!({ data: { type: 'ready', bytes: new Uint8Array([2]), elements: 20, ms: 1 } })
    expect(await next).toEqual({ elements: 20, ms: 1 })
  } finally {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
