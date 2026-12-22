// The defects of the 2026-12-22 review in the schedule engine and its export.

import { describe, expect, it } from 'vitest';
import { sheetName } from '../../../src/schedule/export/xlsx';
import { compareCells } from '../../../src/schedule/schedule/compare';
import { firingRule } from '../../../src/schedule/schedule/conditional';
import { emptySchedule, parseScheduleDef, type Column } from '../../../src/schedule/schedule/def';
import { compile, dimensionOf } from '../../../src/schedule/schedule/formula';
import { fieldFromKey, fieldKey } from '../../../src/renderer/schedule-ui/panels/shared';

const run = (src: string, vars: Record<string, number | string> = {}) =>
  compile(src)(new Map(Object.entries(vars)));

describe('formulas', () => {
  it('sqrt() while it is being typed is a mistake to show, never a crash', () => {
    for (const src of ['sqrt()', 'sqrt(-)']) expect(() => dimensionOf(src, new Map())).not.toThrow();
  });

  it('an unknown value stays unknown through if(), a comparison and a logical operator', () => {
    for (const src of ['if(a / b, 1, 2)', 'if(a / b > 1, 1, 2)', 'a / b < 1', 'a / b != 1', 'a / b || 1', '1 && a / b']) {
      expect(run(src, { a: 1, b: 0 }), src).toBeNull();
    }
    expect(run('if(a > b, 1, 2)', { a: 1, b: 0 })).toBe(1);
    // Text in the test part still counts as filled, as it always has.
    expect(run('if(Mark, 1, 2)'.replace('Mark', 'm'), { m: 'D1' })).toBe(1);
  });
});

describe('a schedule file', () => {
  const field = { kind: 'prop', pset: 'P', prop: 'X' };
  const parse = (over: object) =>
    parseScheduleDef({ ...emptySchedule('S'), columns: [{ field }, { field: { kind: 'prop' } }], ...over });

  it('drops a field with no set or name, and values that are no list', () => {
    const d = parse({
      filters: [{ field: { kind: 'prop', pset: 1 }, op: '=' }, { field, op: 'in', values: 'abc' }],
      sort: [{ field: { kind: 'formula' }, dir: 'asc' }, { field, dir: 'asc' }],
    });
    expect(d.columns).toHaveLength(1);
    expect(d.filters).toEqual([{ field, op: 'in' }]);
    expect(d.sort).toEqual([{ field, dir: 'asc' }]);
  });
});

it('a colour rule for 1200 claims the 1,200 on screen, and text is still text', () => {
  const col = (value: string, op: '=' | '!=' = '=') =>
    ({ field: { kind: 'core', key: 'name' }, conditional: [{ op, value }] }) as Column;
  expect(firingRule(col('1200'), '1,200')).toBe(0);
  expect(firingRule(col('1,200'), '1200')).toBe(0);
  expect(firingRule(col('1200', '!='), '1,200')).toBe(-1);
  expect(firingRule(col('12'), '1,2')).toBe(-1);
  expect(firingRule(col('7'), '007')).toBe(-1);
});

it('blanks sort last in both directions', () => {
  for (const dir of ['asc', 'desc'] as const) {
    expect(compareCells(undefined, { v: 1 }, dir)).toBeGreaterThan(0);
    expect(compareCells({ v: 'a' }, { v: '' }, dir)).toBeLessThan(0);
  }
  expect(compareCells({ v: 1 }, { v: 2 }, 'desc')).toBeGreaterThan(0);
});

it('a sheet name Excel would refuse is made one it opens', () => {
  expect(sheetName("'Doors'", new Set())).toBe('Doors');
  expect(sheetName('History', new Set())).toBe('History sheet');
  expect(sheetName("' '", new Set())).toBe('Schedule');
  expect(sheetName('x'.repeat(30) + "'y", new Set())).toBe('x'.repeat(30));
});

it('a property name with a | in it survives the field pickers', () => {
  const field = { kind: 'prop', pset: 'P', prop: 'a|b' } as const;
  expect(fieldFromKey(fieldKey(field))).toEqual(field);
});
