// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest';

import {
  displayName,
  emptyOverlay,
  readOverlay,
  visibleEntities,
  writeOverlay,
} from '@/services/xray/overlay';
import type { XRayEntity } from '@/services/xray/types';

function entity(name: string): XRayEntity {
  return {
    name,
    type: 'character',
    aliases: [],
    description: '',
    facts: [],
    quotes: [],
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe('readOverlay', () => {
  test('is empty for a book with no overlay', () => {
    expect(readOverlay('bookhash')).toEqual(emptyOverlay());
  });

  test('reads what was written', () => {
    writeOverlay('bookhash', { hidden: ['Ghost'], renamed: { Mira: '米拉' } });

    expect(readOverlay('bookhash')).toEqual({ hidden: ['Ghost'], renamed: { Mira: '米拉' } });
  });

  test('is empty for unreadable JSON', () => {
    localStorage.setItem('readest-xray-overlay:bookhash', 'not json');

    expect(readOverlay('bookhash')).toEqual(emptyOverlay());
  });

  test('drops a hidden list that is not a list of names', () => {
    localStorage.setItem(
      'readest-xray-overlay:bookhash',
      JSON.stringify({ hidden: ['Ghost', 42], renamed: { Mira: '米拉' } }),
    );

    expect(readOverlay('bookhash').hidden).toEqual(['Ghost']);
  });

  test('keeps books apart', () => {
    writeOverlay('one', { hidden: ['Ghost'], renamed: {} });

    expect(readOverlay('two')).toEqual(emptyOverlay());
  });
});

describe('displayName', () => {
  test('uses the name the reader gave', () => {
    const overlay = { hidden: [], renamed: { Mira: '米拉' } };

    expect(displayName(entity('Mira'), overlay)).toBe('米拉');
  });

  test('falls back to the entity name', () => {
    expect(displayName(entity('Mira'), emptyOverlay())).toBe('Mira');
  });
});

describe('visibleEntities', () => {
  test('drops the entities the reader hid', () => {
    const overlay = { hidden: ['Ghost'], renamed: {} };

    expect(visibleEntities([entity('Mira'), entity('Ghost')], overlay).map((e) => e.name)).toEqual([
      'Mira',
    ]);
  });

  test('keeps everything without an overlay', () => {
    expect(visibleEntities([entity('Mira'), entity('Ghost')], emptyOverlay())).toHaveLength(2);
  });
});
