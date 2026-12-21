'use client';

import clsx from 'clsx';
import React, { useEffect, useMemo, useRef, useState } from 'react';

import { useTranslation } from '@/hooks/useTranslation';
import {
  buildCharacterGraph,
  findShortestPath,
  layoutGraph,
  type CharacterGraphEdge,
} from '@/services/xray/graph';
import type { XRay } from '@/services/xray/snapshot';

const HEIGHT = 260;
const NODE_MIN = 6;
const NODE_MAX = 15;

interface XRayGraphProps {
  xray: XRay;
}

function edgeKey(edge: Pick<CharacterGraphEdge, 'source' | 'target'>): string {
  return [edge.source, edge.target].sort().join('\u0000');
}

/**
 * Character relationships as a graph.
 *
 * The X-Ray already stores every relationship and the quotes behind it; this
 * draws them so the shape of the cast — who clusters with whom, and how two
 * people are connected — is visible at a glance.
 */
export const XRayGraph: React.FC<XRayGraphProps> = ({ xray }) => {
  const _ = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hiddenTypes, setHiddenTypes] = useState<string[]>([]);
  const [pathStart, setPathStart] = useState<string | null>(null);
  const [pathEnd, setPathEnd] = useState<string | null>(null);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    setWidth(element.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next) setWidth(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Before the first measurement the panel is still laid out at this width.
  const drawWidth = width > 0 ? width : 300;

  const graph = useMemo(() => buildCharacterGraph(xray, { hiddenTypes }), [xray, hiddenTypes]);
  const positions = useMemo(() => layoutGraph(graph, drawWidth, HEIGHT), [graph, drawWidth]);
  const path = useMemo(
    () => (pathStart && pathEnd ? findShortestPath(graph, pathStart, pathEnd) : []),
    [graph, pathStart, pathEnd],
  );
  const pathEdges = useMemo(() => {
    const keys = new Set<string>();
    for (let index = 1; index < path.length; index += 1) {
      keys.add(edgeKey({ source: path[index - 1]!, target: path[index]! }));
    }
    return keys;
  }, [path]);
  const onPath = useMemo(() => new Set(path), [path]);

  const radiusOf = (weight: number) =>
    NODE_MIN + Math.min(1, Math.log1p(weight) / Math.log(12)) * (NODE_MAX - NODE_MIN);

  const pickNode = (id: string) => {
    if (pathStart === null || pathEnd !== null) {
      setPathStart(id);
      setPathEnd(null);
    } else if (id === pathStart) {
      setPathStart(null);
    } else {
      setPathEnd(id);
    }
  };

  const toggleType = (type: string) => {
    setHiddenTypes((current) =>
      current.includes(type) ? current.filter((item) => item !== type) : [...current, type],
    );
  };

  if (graph.nodes.length === 0) {
    return (
      <div className='text-base-content/45 px-3 py-6 text-center text-xs'>
        {_('No character relationships yet.')}
      </div>
    );
  }

  return (
    <div className='flex flex-col gap-2 px-3 pb-3'>
      <div className='flex flex-wrap gap-1' role='group' aria-label={_('Relationship types')}>
        {graph.types.map((type) => {
          const hidden = hiddenTypes.includes(type);
          return (
            <button
              key={type}
              type='button'
              aria-pressed={!hidden}
              onClick={() => toggleType(type)}
              className={clsx(
                'min-h-7 rounded-md px-1.5 text-[11px]',
                hidden
                  ? 'text-base-content/40 line-through'
                  : 'bg-base-200 eink-bordered text-base-content',
              )}
            >
              {type}
            </button>
          );
        })}
      </div>

      <div ref={containerRef} className='eink-bordered rounded-lg border'>
        <svg
          width='100%'
          height={HEIGHT}
          viewBox={`0 0 ${drawWidth} ${HEIGHT}`}
          role='img'
          aria-label={_('Character graph')}
          className='block'
        >
          {graph.edges.map((edge) => {
            const a = positions.get(edge.source);
            const b = positions.get(edge.target);
            if (!a || !b) return null;
            const highlighted = pathEdges.has(edgeKey(edge));
            return (
              <line
                key={edge.id}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                className={clsx(
                  'stroke-base-content/35',
                  highlighted ? 'stroke-primary stroke-2' : 'stroke-1',
                )}
                strokeDasharray={highlighted ? undefined : '3 3'}
              >
                <title>{`${edge.source} · ${edge.type} · ${edge.target}`}</title>
              </line>
            );
          })}

          {graph.nodes.map((node) => {
            const point = positions.get(node.id);
            if (!point) return null;
            const radius = radiusOf(node.weight);
            const selected = node.id === pathStart || node.id === pathEnd;
            const inPath = onPath.has(node.id);
            return (
              <g
                key={node.id}
                role='button'
                tabIndex={0}
                aria-label={node.label}
                aria-pressed={selected}
                onClick={() => pickNode(node.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    pickNode(node.id);
                  }
                }}
                className='cursor-pointer'
              >
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={radius}
                  className={clsx(
                    'stroke-base-100 stroke-2',
                    selected ? 'fill-primary' : inPath ? 'fill-primary/50' : 'fill-base-content/30',
                  )}
                />
                <text
                  x={point.x}
                  y={point.y + radius + 10}
                  textAnchor='middle'
                  className='fill-base-content pointer-events-none text-[9px]'
                >
                  {node.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <p className='text-base-content/45 text-[11px]'>
        {pathStart === null
          ? _('Pick a character, then a second one, to see how they are connected.')
          : pathEnd === null
            ? _('Pick a second character.')
            : path.length > 0
              ? path.join(' → ')
              : _('No path between them.')}
      </p>
    </div>
  );
};
