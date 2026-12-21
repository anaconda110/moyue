import type { XRayEntity } from './types';

/**
 * The reader's corrections to an X-Ray, kept beside it rather than in it.
 *
 * The X-Ray is synced as a file, so editing it in place would rewrite the
 * synced batches and could not be undone. This overlay only changes what the
 * panel shows: an entity the reader hid, or the name they gave one.
 */

const STORAGE_PREFIX = 'readest-xray-overlay:';

export interface XRayOverlay {
  /** Entities the reader hid, by name. */
  hidden: string[];
  /** Names the reader gave an entity, by its X-Ray name. */
  renamed: Record<string, string>;
}

export const emptyOverlay = (): XRayOverlay => ({ hidden: [], renamed: {} });

export const overlayKey = (bookHash: string): string => `${STORAGE_PREFIX}${bookHash}`;

export function readOverlay(bookHash: string): XRayOverlay {
  try {
    const raw = localStorage.getItem(overlayKey(bookHash));
    if (!raw) return emptyOverlay();
    const parsed = JSON.parse(raw) as Partial<XRayOverlay>;
    return {
      hidden: Array.isArray(parsed.hidden)
        ? parsed.hidden.filter((name): name is string => typeof name === 'string')
        : [],
      renamed:
        parsed.renamed && typeof parsed.renamed === 'object'
          ? Object.fromEntries(
              Object.entries(parsed.renamed).filter(
                (entry): entry is [string, string] => typeof entry[1] === 'string',
              ),
            )
          : {},
    };
  } catch {
    return emptyOverlay();
  }
}

export function writeOverlay(bookHash: string, overlay: XRayOverlay): void {
  try {
    localStorage.setItem(overlayKey(bookHash), JSON.stringify(overlay));
  } catch {
    // A full quota should not break the panel; the X-Ray still shows.
  }
}

export function displayName(entity: XRayEntity, overlay: XRayOverlay): string {
  return overlay.renamed[entity.name] || entity.name;
}

export function visibleEntities(entities: XRayEntity[], overlay: XRayOverlay): XRayEntity[] {
  if (overlay.hidden.length === 0) return entities;
  const hidden = new Set(overlay.hidden);
  return entities.filter((entity) => !hidden.has(entity.name));
}
