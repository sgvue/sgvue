// The defects of the 2026-12-30 review in the schedule engine, its files and its window.

import { describe, expect, it } from 'vitest';
import { StoreBuilder, type ModelStore } from '../../../src/schedule/ifc/store';
import type { Cell, ElemCore, ModelMeta } from '../../../src/schedule/ifc/types';
import { defaultHeading, emptySchedule, parseScheduleDef, type Column, type SortLevel } from '../../../src/schedule/schedule/def';
import { runSchedule, type DataRow } from '../../../src/schedule/schedule/engine';
import { compile } from '../../../src/schedule/schedule/formula';
import { setRenderer, state } from '../../../src/renderer/schedule-ui/state';
import { wireApp } from '../../../src/renderer/schedule-ui/events';
import { FakeEl, installFakeDom } from './support/fakeDom';

const col = (key: string): Column => ({ field: { kind: 'core', key } } as Column);
const WIDTH: Column = { field: { kind: 'prop', pset: 'P', prop: 'Width' }, format: { display: 'mm', decimals: 0 } };

function build(specs: (Partial<ElemCore> & { width?: number })[]): ModelStore {
  const b = new StoreBuilder();
  b.add(
    specs.map(({ width: _, ...s }, i) => ({
      entity: 'IfcDoor', name: `E${i}`, description: '', mark: '', typeName: '', family: '', objectType: '',
      predefinedType: '', guid: `g${i}`, storey: '', storeyElevation: 0, building: '', site: '', space: '',
      material: '', discipline: 'ARC', ...s,
    }) as ElemCore),
    specs.map((s): Record<string, Cell> => (s.width === undefined ? {} : { 'P.Width': { v: s.width, k: 'length' } })),
  );
  return b.finish({ fileName: 'f.ifc', schema: 'IFC4', projectName: '', authoringTool: '', lengthUnit: 'mm', unitSystem: 'metric', elementCount: 0, parseMs: 0 } as ModelMeta);
}

const firstColumns = (store: ModelStore, columns: Column[], sort: SortLevel[]): string[] =>
  runSchedule(store, { ...emptySchedule('S', ['IfcDoor']), columns, sort }).rows
    .filter((r): r is DataRow => r.kind === 'data').map((r) => r.cells.slice(0, 2).join(' '));

describe('grouped rows', () => {
  const by = (c: Column, header = true) => ({ field: c.field, dir: 'asc', header } as SortLevel);

  it('a level two buildings share takes its place inside each of them', () => {
    const floor = (building: string, storey: string, storeyElevation: number) => ({ building, storey, storeyElevation });
    const store = build([
      floor('Tower', 'Roof', 16), floor('Tower', 'L2', 4), floor('Tower', 'L1', 0), floor('Tower', 'L3', 8),
      floor('Guard house', 'Roof', 3), floor('Guard house', 'L1', 0),
    ]);
    expect(firstColumns(store, [col('building'), col('storey')], [by(col('building')), by(col('storey'))])).toEqual([
      'Guard house L1', 'Guard house Roof', 'Tower L1', 'Tower L2', 'Tower L3', 'Tower Roof',
    ]);
  });

  it('a group of values that read the same is sorted by the next level, not by what they hide', () => {
    const store = build([['D3', 0.95], ['D2', 0.9500000000000001], ['D1', 0.95], ['D4', 0.9500000000000001]]
      .map(([mark, width]) => ({ mark: mark as string, width: width as number })));
    expect(firstColumns(store, [col('mark')], [by(WIDTH), by(col('mark'), false)])).toEqual(['D1', 'D2', 'D3', 'D4']);
  });
});

it('a first part that settles && or || does, whatever the second part is', () => {
  const run = (src: string) => compile(src)(new Map(Object.entries({ area: 10, n: 0 })));
  expect(run('if(n > 0 && area / n > 5, 1, 2)')).toBe(2);
  expect(run('if(n = 0 || area / n > 5, 1, 2)')).toBe(1);
  expect(run('if(area > 0 && area / n > 5, 1, 2)')).toBeNull();
});

it('a filter on a field this build does not have is kept, and named', () => {
  const field = { kind: 'core', key: 'typeMark' };
  const def = parseScheduleDef({ ...emptySchedule('S', ['IfcDoor']), columns: [col('name')], filters: [
    { field, op: '=', value: 'D1' }, { field: { kind: 'core' }, op: '=', value: 'x' }, { field: { kind: 'prop' }, op: '=', value: 'x' },
  ] });
  expect(def.filters.map((f) => f.field)).toEqual([field]);
  expect(defaultHeading(def.filters[0].field)).toBe('typeMark');
  expect(runSchedule(build([{ name: 'A' }]), def).matchedElements).toBe(0);
});

it('deleting a calculated value lets go of every mark kept by position', () => {
  const dom = installFakeDom();
  setRenderer(() => {});
  wireApp(dom.root as never, {} as never);
  state.store = build([{}]);
  state.def = {
    ...emptySchedule('S', ['IfcDoor']),
    calculated: [{ id: 'c1', name: 'Calc', kind: 'formula', formula: '1' }],
    columns: [{ field: { kind: 'formula', id: 'c1' } }, col('name'), col('storey')],
  };
  Object.assign(state, { selectedCols: [1, 2], selectedColumn: 1, removedBy: 1, litBy: { col: 1, rule: 0 } });
  dom.dispatch(new FakeEl('button', { act: 'calc-remove', id: 'c1' }, dom.root) as never, 'click');
  expect(state.def.columns).toHaveLength(2);
  expect([state.selectedCols, state.selectedColumn, state.removedBy, state.litBy]).toEqual([[], null, null, null]);
});
