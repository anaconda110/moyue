import { describe, expect, test } from 'vitest';

import { buildCharacterGraph, findShortestPath, layoutGraph } from '@/services/xray/graph';
import type { XRayData, XRayEntity, XRayRelationship } from '@/services/xray/types';

function entity(name: string, type: XRayEntity['type'] = 'character', quotes = 0): XRayEntity {
  return {
    name,
    type,
    aliases: [],
    description: '',
    facts: [],
    quotes: Array.from({ length: quotes }, (_, index) => ({
      text: `quote ${index}`,
      cfi: `/body/${index}`,
    })),
  };
}

function rel(source: string, target: string, type = 'knows', quotes = 0): XRayRelationship {
  return {
    source,
    target,
    type,
    quotes: Array.from({ length: quotes }, (_, index) => ({
      text: `q${index}`,
      cfi: `/body/${index}`,
    })),
  };
}

function xray(entities: XRayEntity[], relationships: XRayRelationship[]): XRayData {
  return { entities, relationships, events: [] };
}

describe('buildCharacterGraph', () => {
  test('keeps only relationships between characters', () => {
    const data = xray(
      [entity('Mira'), entity('Joss'), entity('The Keep', 'location')],
      [rel('Mira', 'Joss'), rel('Mira', 'The Keep'), rel('Joss', 'Ghost')],
    );

    const graph = buildCharacterGraph(data);

    expect(graph.edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual(['Mira->Joss']);
  });

  test('drops characters that end up with no visible relationship', () => {
    const data = xray([entity('Mira'), entity('Joss'), entity('Alone')], [rel('Mira', 'Joss')]);

    // Nodes come out by weight, then name.
    expect(buildCharacterGraph(data).nodes.map((node) => node.id)).toEqual(['Joss', 'Mira']);
  });

  test('uses the number of quotes as the edge weight', () => {
    const data = xray([entity('Mira'), entity('Joss')], [rel('Mira', 'Joss', 'sibling', 3)]);

    expect(buildCharacterGraph(data).edges[0]?.weight).toBe(3);
  });

  test('drops a self relationship', () => {
    const data = xray([entity('Mira')], [rel('Mira', 'Mira')]);

    expect(buildCharacterGraph(data).edges).toEqual([]);
  });

  test('filters by minimum weight', () => {
    const data = xray(
      [entity('Mira'), entity('Joss'), entity('Ren')],
      [rel('Mira', 'Joss', 'ally', 2), rel('Mira', 'Ren', 'rival', 0)],
    );

    const graph = buildCharacterGraph(data, { minWeight: 1 });

    expect(graph.edges.map((edge) => edge.type)).toEqual(['ally']);
  });

  test('filters by hidden relationship type', () => {
    const data = xray(
      [entity('Mira'), entity('Joss'), entity('Ren')],
      [rel('Mira', 'Joss', 'ally'), rel('Mira', 'Ren', 'rival')],
    );

    const graph = buildCharacterGraph(data, { hiddenTypes: ['rival'] });

    expect(graph.edges.map((edge) => edge.type)).toEqual(['ally']);
  });

  test('lists each relationship type once, most common first', () => {
    const data = xray(
      [entity('Mira'), entity('Joss'), entity('Ren'), entity('Tam')],
      [rel('Mira', 'Joss', 'ally'), rel('Mira', 'Ren', 'ally'), rel('Joss', 'Tam', 'rival')],
    );

    expect(buildCharacterGraph(data).types).toEqual(['ally', 'rival']);
  });

  test('returns an empty graph when there are no relationships', () => {
    expect(buildCharacterGraph(xray([entity('Mira')], []))).toEqual({
      nodes: [],
      edges: [],
      types: [],
    });
  });
});

describe('findShortestPath', () => {
  const data = xray(
    [entity('Mira'), entity('Joss'), entity('Ren'), entity('Tam')],
    [rel('Mira', 'Joss'), rel('Joss', 'Ren')],
  );
  const graph = buildCharacterGraph(data);

  test('walks through the people in between', () => {
    expect(findShortestPath(graph, 'Mira', 'Ren')).toEqual(['Mira', 'Joss', 'Ren']);
  });

  test('returns the node itself when both ends match', () => {
    expect(findShortestPath(graph, 'Mira', 'Mira')).toEqual(['Mira']);
  });

  test('returns nothing when they are not connected', () => {
    expect(findShortestPath(graph, 'Mira', 'Tam')).toEqual([]);
  });

  test('returns nothing for a name that is not in the graph', () => {
    expect(findShortestPath(graph, 'Mira', 'Nobody')).toEqual([]);
  });
});

describe('layoutGraph', () => {
  const data = xray(
    [entity('Mira'), entity('Joss'), entity('Ren')],
    [rel('Mira', 'Joss'), rel('Joss', 'Ren')],
  );
  const graph = buildCharacterGraph(data);

  test('places every node inside the box', () => {
    const positions = layoutGraph(graph, 300, 200);

    expect(positions.size).toBe(3);
    for (const point of positions.values()) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(300);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(200);
    }
  });

  test('is deterministic for the same input', () => {
    expect([...layoutGraph(graph, 300, 200)]).toEqual([...layoutGraph(graph, 300, 200)]);
  });

  test('separates connected nodes', () => {
    const positions = layoutGraph(graph, 300, 200);
    const a = positions.get('Mira')!;
    const b = positions.get('Joss')!;

    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(4);
  });

  test('centres a single node', () => {
    const positions = layoutGraph(
      { nodes: [{ id: 'Mira', label: 'Mira', weight: 0 }], edges: [], types: [] },
      300,
      200,
    );

    expect(positions.get('Mira')).toEqual({ x: 150, y: 100 });
  });

  test('handles an empty graph', () => {
    expect(layoutGraph({ nodes: [], edges: [], types: [] }, 300, 200).size).toBe(0);
  });
});
