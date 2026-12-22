import clsx from 'clsx';
import React, { useDeferredValue, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { LuChevronDown, LuSearch } from 'react-icons/lu';
import { Virtuoso } from 'react-virtuoso';

import { Toggle } from '@/components/primitives/toggle';
import { useEnv } from '@/context/EnvContext';
import { saveViewSettings } from '@/helpers/settings';
import { useTranslation } from '@/hooks/useTranslation';
import type { XRay } from '@/services/xray/snapshot';
import { displayName, readOverlay, visibleEntities, writeOverlay } from '@/services/xray/overlay';
import { XRAY_ENTITY_TYPES, type XRayEntity, type XRayEntityType } from '@/services/xray/types';
import { useXRaySpoilerFree, useXRayStore } from '@/services/xray/xrayService';
import { useBookXRay } from '../../hooks/useBookXRay';
import XRayStatus, { XRayMentionList, XRayQuotes, XRayUpdateNotes } from '../annotator/XRayStatus';
import { XRayGraph } from './XRayGraph';

type Section = XRayEntityType | 'timeline' | 'graph';

const useSectionLabels = (): Record<Section, string> => {
  const _ = useTranslation();
  return {
    character: _('Characters'),
    location: _('Places'),
    organization: _('Organizations'),
    artifact: _('Objects'),
    term: _('Terms'),
    event: _('Events'),
    concept: _('Concepts'),
    timeline: _('Timeline'),
    graph: _('Graph'),
  };
};

const EntityCard: React.FC<{
  bookKey: string;
  xray: XRay;
  entity: XRayEntity;
  isOpen: boolean;
  /** What the reader calls this entity, when they renamed it. */
  label?: string;
  onToggle: (entity: XRayEntity, open: boolean) => void;
  onSelect: (entity: XRayEntity) => void;
  onHide?: (entity: XRayEntity) => void;
  /** Give an entity another name, or null to go back to the X-Ray's. */
  onRename?: (entity: XRayEntity, name: string | null) => void;
}> = ({ bookKey, xray, entity, isOpen, label, onToggle, onSelect, onHide, onRename }) => {
  const _ = useTranslation();
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');
  return (
    <details
      open={isOpen}
      onToggle={(event) => onToggle(entity, event.currentTarget.open)}
      className='group eink-bordered border-base-content/10 rounded-lg border px-3 py-2'
    >
      <summary className='flex cursor-pointer list-none items-start justify-between gap-2 [&::-webkit-details-marker]:hidden'>
        <span className='min-w-0 [overflow-wrap:anywhere]'>
          <span className='font-semibold'>{label ?? entity.name}</span>
          {entity.description && <span className='mt-0.5 block'>{entity.description}</span>}
        </span>
        <LuChevronDown
          aria-hidden='true'
          className='mt-1 size-4 shrink-0 group-open:rotate-180 motion-safe:transition-transform'
        />
      </summary>
      {isOpen && (
        <div className='mt-2 space-y-2 [overflow-wrap:anywhere]'>
          {entity.aliases.length > 0 && (
            <p>
              {_('Also known as')}: {entity.aliases.join(', ')}
            </p>
          )}
          <ul className='list-disc space-y-1 ps-5'>
            {entity.facts.map(({ key, value }) => (
              <li key={`${key}${value}`}>
                {key}: {value}
              </li>
            ))}
            {xray.linksOf(entity).map(({ relationship: { source, type, target }, other }) => (
              <li key={`${source}${type}${target}`}>
                {other ? (
                  <button
                    type='button'
                    className='text-start underline'
                    onClick={() => onSelect(other)}
                  >
                    {source} · {type} · {target}
                  </button>
                ) : (
                  `${source} · ${type} · ${target}`
                )}
              </li>
            ))}
          </ul>
          <XRayMentionList bookKey={bookKey} names={[entity.name, ...entity.aliases]} />
          <div className='flex flex-wrap items-center gap-3'>
            {onRename &&
              (renaming ? (
                <form
                  className='flex items-center gap-1'
                  onSubmit={(event) => {
                    event.preventDefault();
                    onRename(entity, draft.trim() || null);
                    setRenaming(false);
                  }}
                >
                  <input
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    aria-label={_('Name')}
                    className='input input-sm eink-bordered border-base-content/20 w-32'
                  />
                  <button type='submit' className='text-primary text-[11px] underline'>
                    {_('Save')}
                  </button>
                  <button
                    type='button'
                    onClick={() => setRenaming(false)}
                    className='text-base-content/45 text-[11px] underline'
                  >
                    {_('Cancel')}
                  </button>
                </form>
              ) : (
                <button
                  type='button'
                  onClick={() => {
                    setDraft(label ?? entity.name);
                    setRenaming(true);
                  }}
                  className='text-base-content/45 hover:text-base-content text-[11px] underline'
                >
                  {_('Rename')}
                </button>
              ))}
            {onHide && (
              <button
                type='button'
                onClick={() => onHide(entity)}
                className='text-base-content/45 hover:text-base-content text-[11px] underline'
              >
                {_('Hide this entry')}
              </button>
            )}
          </div>
        </div>
      )}
    </details>
  );
};

/** Per book: the X-Ray of what was read, or of the whole book (#8229). */
const SpoilerFreeSwitch: React.FC<{ bookKey: string }> = ({ bookKey }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const spoilerFree = useXRaySpoilerFree(bookKey);
  return (
    <label
      title={_('X-Ray uses only what you have read.')}
      className='flex cursor-pointer items-center justify-between gap-2 text-sm'
    >
      {_('Spoiler-Free')}
      <Toggle
        className='toggle-sm'
        checked={spoilerFree}
        onChange={() =>
          void saveViewSettings(envConfig, bookKey, 'xraySpoilerFree', !spoilerFree, true, false)
        }
      />
    </label>
  );
};

/**
 * The Notebook's X-Ray tab: who and what the book is about, up to the current
 * page, or in the whole book with Spoiler-Free off.
 */
const XRayView: React.FC<{ bookKey: string }> = ({ bookKey }) => {
  const _ = useTranslation();
  const labels = useSectionLabels();
  const xray = useBookXRay(bookKey);
  const lookup = useXRayStore((s) => s.lookup);
  const [section, setSection] = useState<Section>('character');
  const [query, setQuery] = useState('');
  const [openEntities, setOpenEntities] = useState<ReadonlySet<XRayEntity>>(new Set());
  const filter = useDeferredValue(query.trim().toLocaleLowerCase());

  // The reader's own corrections, kept beside the synced X-Ray.
  const bookHash = bookKey.split('-')[0] || '';
  const [overlay, setOverlay] = useState(() => readOverlay(bookHash));
  const hideEntity = (entity: XRayEntity) => {
    const next = { ...overlay, hidden: [...overlay.hidden, entity.name] };
    setOverlay(next);
    writeOverlay(bookHash, next);
  };
  const renameEntity = (entity: XRayEntity, name: string | null) => {
    const renamed = { ...overlay.renamed };
    if (name) renamed[entity.name] = name;
    else delete renamed[entity.name];
    const next = { ...overlay, renamed };
    setOverlay(next);
    writeOverlay(bookHash, next);
  };

  useEffect(() => {
    useXRayStore.setState({ isDocked: true });
    return () => useXRayStore.setState({ isDocked: false });
  }, []);

  // Filters taking over half the tab, as on a phone in landscape, scroll away
  // with the entries instead of leaving them no room (#8270).
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const [filters, setFilters] = useState<HTMLDivElement | null>(null);
  const [cramped, setCramped] = useState(false);
  // Measured before the first paint too, which would draw the filters over
  // the end of the tab.
  useLayoutEffect(() => {
    if (!scroller || !filters) return;
    const measure = () => setCramped(filters.offsetHeight * 2 > scroller.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    observer.observe(filters);
    return () => {
      observer.disconnect();
      setCramped(false);
    };
  }, [scroller, filters]);

  // Kept here, as a card scrolled out of view is unmounted.
  const toggle = (entity: XRayEntity, open: boolean) =>
    setOpenEntities((entities) => {
      if (entities.has(entity) === open) return entities;
      const next = new Set(entities);
      if (open) next.add(entity);
      else next.delete(entity);
      return next;
    });
  const select = (entity: XRayEntity) => {
    setSection(entity.type);
    setQuery(entity.name);
  };
  // A lookup docked here is the tab's while it is on screen: opened again, the
  // tab starts on its full list (#8228).
  const [docked, setDocked] = useState<typeof lookup>(null);
  useEffect(() => {
    if (!lookup) return;
    setDocked(lookup);
    useXRayStore.setState({ lookup: null });
  }, [lookup]);
  // A lookup docked here shows its entry.
  useEffect(() => {
    const entity = docked && xray?.find(docked.word);
    if (entity) select(entity);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docked, !xray]);

  const byType = useMemo(() => {
    const groups = new Map<XRayEntityType, XRayEntity[]>();
    for (const entity of visibleEntities(xray?.entities ?? [], overlay)) {
      const group = groups.get(entity.type);
      if (group) group.push(entity);
      else groups.set(entity.type, [entity]);
    }
    return groups;
  }, [xray, overlay]);

  if (!xray)
    return (
      <div className='flex min-h-0 flex-1 flex-col'>
        <div className='shrink-0 px-3 py-2'>
          <SpoilerFreeSwitch bookKey={bookKey} />
        </div>
        <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain'>
          <XRayStatus bookKey={bookKey} word={docked?.word} />
        </div>
      </div>
    );

  const sections: Section[] = [
    ...XRAY_ENTITY_TYPES.filter((type) => byType.has(type)),
    'timeline',
    ...(xray.relationships.length > 0 ? (['graph'] as const) : []),
  ];
  // The X-Ray can lose a section, as when Spoiler-Free is switched on.
  const shown = sections.includes(section) ? section : sections[0]!;
  const matches = filter
    ? xray.entities.filter((entity) =>
        [entity.name, ...entity.aliases].some((name) => name.toLocaleLowerCase().includes(filter)),
      )
    : shown === 'timeline' || shown === 'graph'
      ? []
      : (byType.get(shown) ?? []);

  return (
    <div className='flex min-h-0 flex-1 select-text flex-col'>
      <div
        ref={setScroller}
        className={clsx(
          'min-h-0 flex-1',
          cramped ? 'overflow-y-auto overscroll-contain' : 'flex flex-col',
        )}
      >
        <div ref={setFilters} className='shrink-0 space-y-2 px-3 py-2'>
          <SpoilerFreeSwitch bookKey={bookKey} />
          <label className='input input-sm eink-bordered border-base-content/20 flex w-full items-center gap-2'>
            <LuSearch aria-hidden='true' className='size-4 shrink-0' />
            <input
              type='search'
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={_('Search')}
              aria-label={_('Search')}
              className='grow'
            />
          </label>
          {!filter && (
            <div className='flex flex-wrap gap-1' role='group' aria-label={_('X-Ray')}>
              {sections.map((id) => (
                <button
                  key={id}
                  type='button'
                  aria-pressed={shown === id}
                  onClick={() => setSection(id)}
                  className={clsx(
                    'min-h-8 shrink-0 rounded-md px-2 text-xs',
                    shown === id ? 'bg-base-300/85 eink-bordered' : 'not-eink:hover:bg-base-300/50',
                  )}
                >
                  {labels[id]}{' '}
                  <span className='tabular-nums not-eink:opacity-60'>
                    {id === 'timeline'
                      ? xray.events.length
                      : id === 'graph'
                        ? xray.relationships.length
                        : byType.get(id)!.length}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {filter && matches.length === 0 ? (
          <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3'>
            <XRayMentionList bookKey={bookKey} names={[query.trim()]} />
          </div>
        ) : shown === 'graph' ? (
          <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain'>
            <XRayGraph xray={xray} />
          </div>
        ) : (
          <Virtuoso
            // A list of its own: each starts at its top, also when it moves
            // into or out of the tab's scroller.
            key={`${cramped}:${filter || shown}`}
            customScrollParent={(cramped && scroller) || undefined}
            className='min-h-0 flex-1 overscroll-contain'
            totalCount={filter || shown !== 'timeline' ? matches.length : xray.events.length}
            increaseViewportBy={200}
            itemContent={(index) => {
              const entity = matches[index];
              const event = xray.events[index];
              return (
                <div className='px-3 pb-2'>
                  {entity ? (
                    <EntityCard
                      bookKey={bookKey}
                      xray={xray}
                      entity={entity}
                      isOpen={openEntities.has(entity) || (!!filter && matches.length === 1)}
                      label={displayName(entity, overlay)}
                      onToggle={toggle}
                      onSelect={select}
                      onHide={hideEntity}
                      onRename={renameEntity}
                    />
                  ) : event ? (
                    <div className='border-base-content/20 border-s ps-3'>
                      <p className='text-sm'>{event.summary}</p>
                      <XRayQuotes bookKey={bookKey} quotes={event.quotes} />
                    </div>
                  ) : null}
                </div>
              );
            }}
          />
        )}
      </div>

      {/* Update is in the Notebook header's menu; what it has to say stays here. */}
      <div className='flex shrink-0 flex-col items-center gap-2 px-3 has-[p:not(:empty)]:pb-2'>
        <XRayUpdateNotes bookKey={bookKey} />
      </div>
    </div>
  );
};

export default XRayView;
