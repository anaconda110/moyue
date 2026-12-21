// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { XRayGraph } from '@/app/reader/components/notebook/XRayGraph';
import type { XRay } from '@/services/xray/snapshot';
import type { XRayEntity, XRayRelationship } from '@/services/xray/types';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) =>
    options
      ? key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name] ?? ''))
      : key,
}));

function entity(name: string, quotes = 0): XRayEntity {
  return {
    name,
    type: 'character',
    aliases: [],
    description: '',
    facts: [],
    quotes: Array.from({ length: quotes }, (_, index) => ({
      text: `quote ${index}`,
      cfi: `/body/${index}`,
    })),
  };
}

function rel(source: string, target: string, type = 'ally'): XRayRelationship {
  return { source, target, type, quotes: [] };
}

function xrayOf(entities: XRayEntity[], relationships: XRayRelationship[]): XRay {
  return { entities, relationships, events: [] } as unknown as XRay;
}

const cast = [entity('Mira'), entity('Joss'), entity('Ren'), entity('The Keep')];

afterEach(cleanup);

describe('XRayGraph', () => {
  test('draws a node for each connected character', () => {
    render(<XRayGraph xray={xrayOf(cast, [rel('Mira', 'Joss'), rel('Joss', 'Ren')])} />);

    expect(screen.getByRole('button', { name: 'Mira' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Joss' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ren' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'The Keep' })).toBeNull();
  });

  test('offers the relationship types as filters', () => {
    render(<XRayGraph xray={xrayOf(cast, [rel('Mira', 'Joss', 'sibling'), rel('Joss', 'Ren')])} />);

    expect(screen.getByRole('button', { name: 'sibling' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'ally' })).toBeTruthy();
  });

  test('hides the characters of a filtered-out type', () => {
    render(<XRayGraph xray={xrayOf(cast, [rel('Mira', 'Joss', 'sibling')])} />);

    fireEvent.click(screen.getByRole('button', { name: 'sibling' }));

    expect(screen.queryByRole('button', { name: 'Mira' })).toBeNull();
    expect(screen.getByText('No character relationships yet.')).toBeTruthy();
  });

  test('shows how two characters are connected', () => {
    render(<XRayGraph xray={xrayOf(cast, [rel('Mira', 'Joss'), rel('Joss', 'Ren')])} />);

    expect(
      screen.getByText('Pick a character, then a second one, to see how they are connected.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mira' }));
    expect(screen.getByText('Pick a second character.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ren' }));

    expect(screen.getByText('Mira → Joss → Ren')).toBeTruthy();
  });

  test('says when two characters are not connected', () => {
    render(
      <XRayGraph
        xray={xrayOf(
          [entity('Mira'), entity('Joss'), entity('Ren'), entity('Tam')],
          [rel('Mira', 'Joss'), rel('Ren', 'Tam')],
        )}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Mira' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tam' }));

    expect(screen.getByText('No path between them.')).toBeTruthy();
  });

  test('restarts the path when a third character is picked', () => {
    render(<XRayGraph xray={xrayOf(cast, [rel('Mira', 'Joss'), rel('Joss', 'Ren')])} />);

    fireEvent.click(screen.getByRole('button', { name: 'Mira' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ren' }));
    fireEvent.click(screen.getByRole('button', { name: 'Joss' }));

    expect(screen.getByText('Pick a second character.')).toBeTruthy();
  });

  test('explains an X-Ray with no relationships', () => {
    render(<XRayGraph xray={xrayOf(cast, [])} />);

    expect(screen.getByText('No character relationships yet.')).toBeTruthy();
  });
});
