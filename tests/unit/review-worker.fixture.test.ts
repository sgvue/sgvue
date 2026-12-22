/**
 * Legal and broken IFC the 2026-12-22 review found misread, as edits of `tests/fixtures/tiny.ifc`
 * run through web-ifc and the worker's own functions.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { SpatialNode } from '../../src/shared/model-index.types'
import { storeyRows } from '../../src/renderer/state/selectors/storeys'
import { levelTagHtml } from '../../src/shared/annotate'
import { streamGeometry } from '../../src/worker/geometry-streamer'
import { createReadOnlyIfcSource } from '../../src/worker/ifc-source'
import { buildModelIndex } from '../../src/worker/index-builder'

const TINY = readFileSync(join(__dirname, '..', 'fixtures', 'tiny.ifc'), 'utf8')
const src = await createReadOnlyIfcSource()
const open = (text: string): number => src.openFromBuffer(new TextEncoder().encode(text))
/** `lines` added at the end of the file's data. */
const plus = (...lines: string[]): string => {
  const at = TINY.lastIndexOf('ENDSEC;')
  return TINY.slice(0, at) + lines.join('\n') + '\n' + TINY.slice(at)
}
const indexOf = (text: string): ReturnType<typeof buildModelIndex> =>
  buildModelIndex(src, open(text), { modelKey: 'm', fileName: 'm.ifc', sha256: '' })
const REL = "'9000000000000000000001',$,$,$"

describe('index', () => {
  it('names the classification system, not the parent reference', () => {
    const index = indexOf(
      plus(
        "#900=IFCCLASSIFICATION($,$,$,'Uniclass 2015',$,$,$);",
        "#901=IFCCLASSIFICATIONREFERENCE($,'EF_25','Wall and barrier elements',#900,$,$);",
        "#902=IFCCLASSIFICATIONREFERENCE($,'EF_25_10','Walls',#901,$,$);",
        `#903=IFCRELASSOCIATESCLASSIFICATION(${REL},(#46),#902);`
      )
    )
    const hit = index.elements.find((e) => e.expressId === 46)
    expect(hit?.classifications.map((c) => c.system)).toEqual(['Uniclass 2015'])
  })

  it('reads every property set of an IfcPropertySetDefinitionSet', () => {
    const index = indexOf(
      plus(
        "#910=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('one'),$);",
        "#911=IFCPROPERTYSET('9000000000000000000002',$,'Set_A',$,(#910));",
        "#912=IFCPROPERTYSET('9000000000000000000003',$,'Set_B',$,(#910));",
        `#913=IFCRELDEFINESBYPROPERTIES(${REL},(#46),IFCPROPERTYSETDEFINITIONSET((#911,#912)));`
      )
    )
    const psets = index.elements.find((e) => e.expressId === 46)?.psets ?? {}
    expect(Object.keys(psets)).toEqual(expect.arrayContaining(['Set_A', 'Set_B']))
  })

  it('counts a group assigned by factor', () => {
    const index = indexOf(
      plus(
        "#920=IFCGROUP('9000000000000000000004',$,'Zone 1',$,$);",
        `#921=IFCRELASSIGNSTOGROUPBYFACTOR(${REL},(#46),$,#920,IFCRATIOMEASURE(0.5));`
      )
    )
    expect(index.elements.find((e) => e.expressId === 46)?.systems.map((s) => s.name)).toEqual(['Zone 1'])
  })

  it('measures an IfcLine gridline by its magnitude, not its direction ratios', () => {
    const index = indexOf(
      plus(
        '#930=IFCCARTESIANPOINT((0.,0.));',
        '#931=IFCDIRECTION((3.,4.));',
        '#932=IFCVECTOR(#931,10.);',
        '#933=IFCLINE(#930,#932);',
        "#934=IFCGRIDAXIS('A',#933,.T.);",
        '#935=IFCLINE(#930,#936);',
        '#936=IFCVECTOR(#937,10.);',
        '#937=IFCDIRECTION((1.,0.));',
        "#938=IFCGRIDAXIS('1',#935,.T.);",
        "#939=IFCGRID('9000000000000000000005',$,'Grid',$,$,$,$,(#934),(#938),$,$);"
      )
    )
    const length = (name: string): number => {
      const g = index.grids.find((a) => a.name === name)!
      return Math.hypot(g.end[0] - g.start[0], g.end[1] - g.start[1])
    }
    expect(length('A')).toBeCloseTo(length('1'), 6)
  })

  it('leaves a storey with no Elevation without one, in the order of the placements', () => {
    const stated = indexOf(TINY).storeys
    expect(stated.length).toBeGreaterThan(1)
    expect(stated.some((s) => s.noElevation)).toBe(false)
    const none = indexOf(TINY.replace(/(IFCBUILDINGSTOREY\(.*),[^,]+\);/g, '$1,$);')).storeys
    expect(none.map((s) => s.name)).toEqual(stated.map((s) => s.name))
    expect(none.every((s) => s.noElevation && s.h === undefined)).toBe(true)
    expect(storeyRows({ storeys: none, elements: [], storeyVis: {}, active: null })[0].elev).toBe('—')
    expect(levelTagHtml('L1', null)).toContain('—')
  })

  it('walks the IFC4X3 facilities a bridge is made of', () => {
    const index = indexOf(
      plus(
        "#960=IFCBRIDGE('9000000000000000000006',$,'Bridge',$,$,$,$,$,$,$);",
        "#961=IFCBRIDGEPART('9000000000000000000007',$,'Deck',$,$,$,$,$,$,.LONGITUDINAL.,$);",
        `#962=IFCRELAGGREGATES(${REL},#${indexOf(TINY).site!.expressId},(#960));`,
        "#963=IFCRELAGGREGATES('9000000000000000000008',$,$,$,#960,(#961));"
      ).replace(/FILE_SCHEMA\(\('[^']+'\)\)/, "FILE_SCHEMA(('IFC4X3_ADD2'))")
    )
    const bridge = index.site!.children.find((n) => n.name === 'Bridge')
    expect(bridge?.type).toBe('IfcBridge')
    expect(bridge?.children.map((n) => n.name)).toEqual(['Deck'])
  })

  it('puts each entity in the tree once when a file aggregates in a circle', () => {
    const index = indexOf(plus(`#940=IFCRELAGGREGATES(${REL},#24,(#18));`))
    const seen: number[] = []
    const walk = (n: SpatialNode): void => {
      seen.push(n.expressId)
      n.children.forEach(walk)
    }
    walk(index.spatial!)
    expect(new Set(seen).size).toBe(seen.length)
  })
})

it('one degenerate placement costs its own element, not the federation', () => {
  const text = TINY.replace(
    '#26=IFCAXIS2PLACEMENT3D(#25,$,$);',
    '#26=IFCAXIS2PLACEMENT3D(#25,#950,#950);\n#950=IFCDIRECTION((1.,0.,0.));'
  )
  expect(text).not.toBe(TINY)
  const parts: number[][] = []
  const summary = streamGeometry(src, open(text), {
    modelKey: 'm',
    offset: null,
    onChunk: (c) => parts.push(...c.parts.map((p) => [...p.matrix16, ...p.bbox6]))
  })
  expect(summary.offset.every(Number.isFinite)).toBe(true)
  expect(summary.bbox6?.every(Number.isFinite)).toBe(true)
  expect(parts.length).toBeGreaterThan(0)
  expect(parts.flat().every(Number.isFinite)).toBe(true)
})
