import type { XRayData } from './types';

/**
 * Character relationship graph derived from the X-Ray.
 *
 * The X-Ray stores relationships by entity name and gives each one the quotes
 * that support it, so the name is the node id and the quote count stands in
 * for how strong the relationship is.
 */

export interface CharacterGraphNode {
  id: string;
  label: string;
  /** Quotes the entity carries; sizes the node. */
  weight: number;
}

export interface CharacterGraphEdge {
  id: string;
  source: string;
  target: string;
  type: string;
  /** Quotes that support the relationship. */
  weight: number;
}

export interface CharacterGraphData {
  nodes: CharacterGraphNode[];
  edges: CharacterGraphEdge[];
  /** Relationship types present, most common first. */
  types: string[];
}

export interface CharacterGraphFilter {
  /** Drop relationships with fewer quotes than this. */
  minWeight?: number;
  hiddenTypes?: string[];
}

export function buildCharacterGraph(
  xray: XRayData,
  filter: CharacterGraphFilter = {},
): CharacterGraphData {
  const minWeight = filter.minWeight ?? 0;
  const hidden = new Set(filter.hiddenTypes ?? []);
  const characters = new Set(
    xray.entities.filter((entity) => entity.type === 'character').map((entity) => entity.name),
  );

  const edges: CharacterGraphEdge[] = [];
  const typeCounts = new Map<string, number>();

  xray.relationships.forEach((relationship, index) => {
    const { source, target, type } = relationship;
    if (!characters.has(source) || !characters.has(target)) return;
    if (source === target) return;
    if (hidden.has(type)) return;
    const weight = relationship.quotes.length;
    if (weight < minWeight) return;

    edges.push({
      id: `${source}->${target}:${index}`,
      source,
      target,
      type,
      weight,
    });
    typeCounts.set(type, (typeCounts.get(type) ?? 0) + 1);
  });

  const connected = new Set<string>();
  for (const edge of edges) {
    connected.add(edge.source);
    connected.add(edge.target);
  }

  const nodes = xray.entities
    .filter((entity) => entity.type === 'character' && connected.has(entity.name))
    .map((entity) => ({
      id: entity.name,
      label: entity.name,
      weight: entity.quotes.length,
    }))
    .sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label));

  const visible = new Set(nodes.map((node) => node.id));

  return {
    nodes,
    edges: edges.filter((edge) => visible.has(edge.source) && visible.has(edge.target)),
    types: [...typeCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([type]) => type),
  };
}

/** Undirected BFS shortest path between two graph nodes. */
export function findShortestPath(
  graph: CharacterGraphData,
  startId: string,
  endId: string,
): string[] {
  const nodeIds = new Set(graph.nodes.map((node) => node.id));
  if (!nodeIds.has(startId) || !nodeIds.has(endId)) return [];
  if (startId === endId) return [startId];

  const adjacency = new Map<string, string[]>();
  for (const node of graph.nodes) adjacency.set(node.id, []);
  for (const edge of graph.edges) {
    adjacency.get(edge.source)?.push(edge.target);
    adjacency.get(edge.target)?.push(edge.source);
  }

  const queue = [startId];
  const visited = new Set([startId]);
  const parent = new Map<string, string>();
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const neighbor of adjacency.get(current) ?? []) {
      if (visited.has(neighbor)) continue;
      visited.add(neighbor);
      parent.set(neighbor, current);
      if (neighbor === endId) {
        const path = [endId];
        let cursor: string | undefined = endId;
        while (cursor && cursor !== startId) {
          cursor = parent.get(cursor);
          if (cursor) path.unshift(cursor);
        }
        return path;
      }
      queue.push(neighbor);
    }
  }
  return [];
}

export interface GraphPoint {
  x: number;
  y: number;
}

/**
 * Small deterministic Fruchterman-Reingold layout. The panel is narrow, so a
 * handful of iterations is enough to separate clusters without a dependency.
 */
export function layoutGraph(
  graph: CharacterGraphData,
  width: number,
  height: number,
  iterations = 120,
): Map<string, GraphPoint> {
  const positions = new Map<string, GraphPoint>();
  const count = graph.nodes.length;
  if (count === 0) return positions;

  const centerX = width / 2;
  const centerY = height / 2;
  if (count === 1) {
    positions.set(graph.nodes[0]!.id, { x: centerX, y: centerY });
    return positions;
  }

  const padding = 18;
  const area = Math.max(1, (width - padding * 2) * (height - padding * 2));
  const idealDistance = Math.sqrt(area / count);
  const radius = Math.min(width, height) * 0.34;

  graph.nodes.forEach((node, index) => {
    const angle = (index / count) * Math.PI * 2;
    positions.set(node.id, {
      x: centerX + Math.cos(angle) * radius,
      y: centerY + Math.sin(angle) * radius,
    });
  });

  const ids = graph.nodes.map((node) => node.id);
  const edges = graph.edges.filter(
    (edge) => positions.has(edge.source) && positions.has(edge.target),
  );

  const clampX = (value: number) => Math.max(0, Math.min(width, value));
  const clampY = (value: number) => Math.max(0, Math.min(height, value));

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const displacement = new Map<string, GraphPoint>(ids.map((id) => [id, { x: 0, y: 0 }]));

    for (let left = 0; left < ids.length; left += 1) {
      for (let right = left + 1; right < ids.length; right += 1) {
        const a = positions.get(ids[left]!)!;
        const b = positions.get(ids[right]!)!;
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let distance = Math.hypot(dx, dy);
        if (distance < 0.01) {
          dx = 0.01;
          dy = 0.01;
          distance = 0.014;
        }
        const force = (idealDistance * idealDistance) / distance;
        const fx = (dx / distance) * force;
        const fy = (dy / distance) * force;
        const leftDisplacement = displacement.get(ids[left]!)!;
        const rightDisplacement = displacement.get(ids[right]!)!;
        leftDisplacement.x += fx;
        leftDisplacement.y += fy;
        rightDisplacement.x -= fx;
        rightDisplacement.y -= fy;
      }
    }

    for (const edge of edges) {
      const a = positions.get(edge.source)!;
      const b = positions.get(edge.target)!;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const distance = Math.max(0.01, Math.hypot(dx, dy));
      const force = (distance * distance) / idealDistance;
      const fx = (dx / distance) * force;
      const fy = (dy / distance) * force;
      const sourceDisplacement = displacement.get(edge.source)!;
      const targetDisplacement = displacement.get(edge.target)!;
      sourceDisplacement.x -= fx;
      sourceDisplacement.y -= fy;
      targetDisplacement.x += fx;
      targetDisplacement.y += fy;
    }

    // Cooling: large steps early to unfold, small ones late to settle.
    const temperature = Math.max(0.5, (1 - iteration / iterations) * idealDistance * 0.5);

    for (const id of ids) {
      const point = positions.get(id)!;
      const step = displacement.get(id)!;
      const length = Math.hypot(step.x, step.y) || 1;
      const travel = Math.min(length, temperature);
      point.x = clampX(point.x + (step.x / length) * travel);
      point.y = clampY(point.y + (step.y / length) * travel);
    }
  }

  return positions;
}
