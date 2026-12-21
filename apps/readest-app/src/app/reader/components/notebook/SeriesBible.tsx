'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { DownloadIcon, CheckIcon, LayersIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';
import { groupSeriesBooks, seriesBibleMarkdown, seriesNameOf } from '@/services/ai/series/bible';
import { aiStore } from '@/services/ai/storage/aiStore';
import type { BookDigest } from '@/services/ai/digest/types';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { AppService } from '@/types/system';
import { makeSafeFilename } from '@/utils/misc';

interface SeriesBibleProps {
  bookKey: string;
  bookHash: string;
  appService?: AppService | null;
}

/**
 * The series a book belongs to, with the whole-book digest of each entry.
 *
 * Digests are stored per book, so opening one book shows what every earlier
 * one already generated. Nothing here calls a model.
 */
export const SeriesBible: React.FC<SeriesBibleProps> = ({ bookKey, bookHash, appService }) => {
  const _ = useTranslation();
  const getBookData = useBookDataStore((s) => s.getBookData);
  const library = useLibraryStore((s) => s.library);
  const book = getBookData(bookKey)?.book;
  const series = seriesNameOf(book);

  const [digests, setDigests] = useState<Record<string, BookDigest | null>>({});
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);

  const shelf = useMemo(() => groupSeriesBooks(library, series), [library, series]);

  useEffect(() => {
    if (shelf.length === 0) {
      setDigests({});
      return;
    }
    let alive = true;
    setLoading(true);
    void Promise.all(
      shelf.map(async (entry) => {
        const records = await aiStore.getDigests(entry.hash);
        const digest = records.find((record) => record.kind === 'book');
        return [entry.hash, (digest as BookDigest | undefined) ?? null] as const;
      }),
    )
      .then((pairs) => {
        if (alive) setDigests(Object.fromEntries(pairs));
      })
      .catch(() => {
        if (alive) setDigests({});
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [shelf]);

  const entries = useMemo(
    () => groupSeriesBooks(library, series, digests),
    [library, series, digests],
  );

  const handleSave = useCallback(async () => {
    if (!appService || !series) return;
    const filename = `${makeSafeFilename(series)}-bible.md`;
    const ok = await appService.saveFile(filename, seriesBibleMarkdown(series, entries, _), {
      mimeType: 'text/markdown',
    });
    if (!ok) return;
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }, [_, appService, entries, series]);

  if (!series) {
    return (
      <div className='text-base-content/45 flex flex-col items-center gap-2 px-4 py-8 text-center text-xs'>
        <LayersIcon className='text-base-content/25 size-6' />
        <p>{_('This book is not part of a series.')}</p>
        <p className='text-base-content/35'>
          {_('Set the series name and number in the book details to build one.')}
        </p>
      </div>
    );
  }

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex items-center justify-between gap-2'>
        <h2 className='text-base-content min-w-0 truncate text-sm font-medium'>{series}</h2>
        {appService && entries.length > 0 && (
          <Button
            size='sm'
            variant='outline'
            className='h-8 shrink-0 px-2.5 text-xs'
            onClick={() => void handleSave()}
          >
            {saved ? <CheckIcon className='size-3.5' /> : <DownloadIcon className='size-3.5' />}
            {saved ? _('Saved') : _('Save')}
          </Button>
        )}
      </div>

      {loading && shelf.length > 0 && (
        <p className='text-base-content/45 text-xs'>{_('Reading the series digests...')}</p>
      )}

      {entries.length === 0 ? (
        <p className='text-base-content/45 px-2 py-4 text-center text-xs'>
          {_('No other book in this library belongs to the series yet.')}
        </p>
      ) : (
        <ol className='flex flex-col gap-2'>
          {entries.map((entry) => (
            <li
              key={entry.hash}
              className='border-base-300/70 bg-base-100 rounded-lg border px-2.5 py-2'
              data-series-entry={entry.hash}
            >
              <p className='text-base-content text-xs font-medium'>
                {entry.index !== undefined ? `${entry.index}. ` : ''}
                {entry.title}
                {entry.hash === bookHash && (
                  <span className='text-base-content/40 ms-1'>{_('(this book)')}</span>
                )}
              </p>
              {entry.digest ? (
                <>
                  <p className='text-base-content/70 mt-1 text-xs leading-5'>
                    {entry.digest.logline}
                  </p>
                  {entry.digest.themes.length > 0 && (
                    <p className='text-base-content/45 mt-1 text-[11px]'>
                      {_('Themes')}: {entry.digest.themes.join('; ')}
                    </p>
                  )}
                </>
              ) : (
                <p className='text-base-content/40 mt-1 text-[11px]'>{_('No digest yet.')}</p>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
};
