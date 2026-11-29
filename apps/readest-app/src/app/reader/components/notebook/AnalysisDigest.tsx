'use client';

import React, { useCallback, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangleIcon,
  BookOpenIcon,
  CheckCircle2Icon,
  LayersIcon,
  Loader2Icon,
  PlayIcon,
  RotateCwIcon,
  SparklesIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { useTranslation } from '@/hooks/useTranslation';
import type { BookDoc } from '@/libs/document';
import type {
  BookDigest,
  ChapterDigest,
  DigestCoverage,
  DigestFailureReason,
  VolumeDigest,
} from '@/services/ai/digest/types';
import { useAIAnalysisStore, type DigestRunState } from '@/store/aiAnalysisStore';
import { useReaderStore } from '@/store/readerStore';

interface AnalysisDigestProps {
  bookKey: string;
  bookHash: string;
  bookDoc: BookDoc | null;
  aiEnabled: boolean;
  canGenerate: boolean;
  onGenerate: () => void;
}

type Translate = ReturnType<typeof useTranslation>;

/** Assemble the whole-book digest as Markdown so it renders like a report. */
export function bookDigestMarkdown(book: BookDigest, _: Translate): string {
  const sections: string[] = [`> ${book.logline}`];
  if (book.themes.length > 0) {
    sections.push(`## ${_('Themes')}\n${book.themes.map((theme) => `- ${theme}`).join('\n')}`);
  }
  if (book.characterArcs.length > 0) {
    const arcs = book.characterArcs
      .map((arc) => `- **${arc.name}**${arc.change ? ` — ${arc.change}` : ''}`)
      .join('\n');
    sections.push(`## ${_('Character arcs')}\n${arcs}`);
  }
  if (book.structure.length > 0) {
    const structure = book.structure
      .map((part) => `- **${part.part}**${part.summary ? ` — ${part.summary}` : ''}`)
      .join('\n');
    sections.push(`## ${_('Structure')}\n${structure}`);
  }
  if (book.threads.length > 0) {
    sections.push(
      `## ${_('Open threads')}\n${book.threads.map((thread) => `- ${thread}`).join('\n')}`,
    );
  }
  return sections.join('\n\n');
}

/**
 * Whole-book digest panel: generates the layered chapter → volume → book
 * summary through the analysis store and renders whatever is stored.
 */
export const AnalysisDigest: React.FC<AnalysisDigestProps> = ({
  bookKey,
  bookHash,
  bookDoc,
  aiEnabled,
  canGenerate,
  onGenerate,
}) => {
  const _ = useTranslation();
  const getView = useReaderStore((s) => s.getView);
  const run = useAIAnalysisStore((s) => s.digestRuns[bookHash]);
  const loadDigests = useAIAnalysisStore((s) => s.loadDigests);

  useEffect(() => {
    if (bookHash) void loadDigests(bookHash);
  }, [bookHash, loadDigests]);

  const jumpToSection = useCallback(
    (sectionIndex: number) => {
      const cfi = bookDoc?.sections?.[sectionIndex]?.cfi;
      if (!cfi) return;
      getView(bookKey)?.goTo(cfi, { focus: true });
    },
    [bookDoc, bookKey, getView],
  );

  if (!aiEnabled) {
    return (
      <div className='text-base-content/50 flex h-full flex-col items-center justify-center gap-2 px-5 text-center'>
        <SparklesIcon className='text-base-content/30 size-7' />
        <h3 className='text-base-content text-sm font-medium'>{_('Whole-book digest')}</h3>
        <p className='text-xs'>{_('Enable AI in Settings')}</p>
      </div>
    );
  }

  if (run?.status === 'running') return <DigestProgress run={run} />;
  if (run?.status === 'error') {
    return (
      <DigestFailure
        title={_('Digest failed')}
        message={run.error || _('Unknown error')}
        onRetry={onGenerate}
        canRetry={canGenerate}
      />
    );
  }
  if (run?.status === 'cancelled') {
    return (
      <div className='flex flex-col gap-3'>
        <DigestFailure
          title={_('Digest cancelled')}
          message={_('The digest was cancelled. Completed chapters are kept.')}
          onRetry={onGenerate}
          canRetry={canGenerate}
        />
        {run.chapters.length > 0 && (
          <DigestCollections run={run} onJumpToSection={jumpToSection} showVolumes={false} />
        )}
      </div>
    );
  }
  if (run?.status === 'complete' && run.book) {
    return (
      <div className='flex flex-col gap-4'>
        {run.coverage ? (
          <CoverageBanner coverage={run.coverage} />
        ) : (
          run.failedSections.length > 0 && (
            <p className='text-warning text-[11px]'>
              {_('{{count}} chapters failed.', { count: run.failedSections.length })}
            </p>
          )
        )}
        <div className='prose prose-sm dark:prose-invert text-base-content max-w-none break-words'>
          <ReactMarkdown remarkPlugins={[remarkGfm]}>
            {bookDigestMarkdown(run.book, _)}
          </ReactMarkdown>
        </div>
        <DigestCollections run={run} onJumpToSection={jumpToSection} showVolumes />
      </div>
    );
  }

  return (
    <div className='flex h-full flex-col items-center justify-center gap-3 px-4 text-center'>
      <div className='bg-primary/10 rounded-full p-3'>
        <LayersIcon className='text-primary size-6' />
      </div>
      <div>
        <h3 className='text-base-content mb-1 text-sm font-medium'>{_('No digest yet')}</h3>
        <p className='text-base-content/50 text-xs'>
          {_(
            'Generate a layered summary of the whole book: chapter summaries, volume summaries, then one overview.',
          )}
        </p>
        {run && run.chapters.length > 0 && (
          <p className='text-base-content/40 mt-1 text-[11px]'>
            {_('{{count}} chapters already summarized.', { count: run.chapters.length })}
          </p>
        )}
      </div>
      <Button size='sm' className='h-8 text-xs' onClick={onGenerate} disabled={!canGenerate}>
        <PlayIcon className='size-3.5' />
        {_('Generate digest')}
      </Button>
    </div>
  );
};

const REASON_KEYS: Record<DigestFailureReason, string> = {
  'content-policy': '{{count}} sections blocked by content policy',
  'empty-response': '{{count}} sections returned an empty response',
  'parse-error': '{{count}} sections could not be parsed',
  transport: '{{count}} sections failed to call the model',
};

const REASON_LABELS: Record<DigestFailureReason, string> = {
  'content-policy': 'content policy',
  'empty-response': 'empty response',
  'parse-error': 'unparseable',
  transport: 'request failed',
};

function reasonLabel(reason: DigestFailureReason | undefined, _: Translate): string {
  return reason ? _(REASON_LABELS[reason]) : _('failed');
}

/**
 * Says how much of the book the digest actually covers. A digest built from a
 * filtered or broken subset must never look like a whole-book summary.
 */
function CoverageBanner({ coverage }: { coverage: DigestCoverage }) {
  const _ = useTranslation();
  const complete = coverage.failed.length === 0 && coverage.skipped === 0;
  const counts = new Map<DigestFailureReason, number>();
  for (const failure of coverage.failed) {
    counts.set(failure.reason, (counts.get(failure.reason) ?? 0) + 1);
  }

  return (
    <div
      className={
        complete
          ? 'border-success/30 bg-success/5 text-base-content/70 rounded-lg border px-3 py-2 text-xs leading-5'
          : 'border-warning/40 bg-warning/10 text-base-content/75 rounded-lg border px-3 py-2 text-xs leading-5'
      }
      data-digest-coverage={complete ? 'complete' : 'partial'}
      role={complete ? undefined : 'status'}
    >
      <div className='text-base-content flex items-center gap-1.5 font-medium'>
        {complete ? (
          <CheckCircle2Icon className='text-success size-3.5 shrink-0' />
        ) : (
          <AlertTriangleIcon className='text-warning size-3.5 shrink-0' />
        )}
        <span>
          {_('Covered {{completed}} of {{total}} sections', {
            completed: coverage.completed,
            total: coverage.total,
          })}
        </span>
      </div>
      {!complete && (
        <ul className='mt-1 space-y-0.5'>
          {[...counts.entries()].map(([reason, count]) => (
            <li key={reason}>{_(REASON_KEYS[reason], { count })}</li>
          ))}
          {coverage.skipped > 0 && (
            <li>{_('{{count}} sections had no extractable text', { count: coverage.skipped })}</li>
          )}
        </ul>
      )}
    </div>
  );
}

function DigestProgress({ run }: { run: DigestRunState }) {
  const _ = useTranslation();
  const phaseLabel =
    run.phase === 'volume'
      ? _('Merging volumes...')
      : run.phase === 'book'
        ? _('Writing the book digest...')
        : _('Summarizing chapters...');
  const unit = run.phase === 'volume' ? _('volumes') : _('chapters');
  const count = run.phase === 'book' ? null : `${run.done} / ${run.total} ${unit}`;
  const percent = run.total > 0 ? Math.round((run.done / run.total) * 100) : 0;

  return (
    <div className='flex h-full flex-col items-center justify-center gap-3 px-5 text-center'>
      <Loader2Icon className='text-primary size-7 animate-spin' />
      <div className='max-w-full'>
        <h3 className='text-base-content text-sm font-medium'>{phaseLabel}</h3>
        {count && <p className='text-base-content/55 mt-1 text-xs'>{count}</p>}
        {run.detail && (
          <p className='text-base-content/40 mt-1 truncate text-[11px]' title={run.detail}>
            {run.detail}
          </p>
        )}
      </div>
      {count && (
        <div
          className='bg-muted h-1.5 w-40 overflow-hidden rounded-full'
          role='progressbar'
          aria-label={phaseLabel}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div
            className='bg-primary h-full transition-all duration-300'
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
      <p className='text-base-content/35 text-[11px]'>
        {_('You can keep reading; the digest continues in the background.')}
      </p>
    </div>
  );
}

function DigestFailure({
  title,
  message,
  onRetry,
  canRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
  canRetry: boolean;
}) {
  const _ = useTranslation();
  return (
    <div className='flex flex-col items-center gap-2 px-5 py-6 text-center'>
      <div className='bg-warning/10 rounded-full p-3'>
        <AlertTriangleIcon className='text-warning size-6' />
      </div>
      <h3 className='text-base-content text-sm font-medium'>{title}</h3>
      <p className='text-base-content/55 max-h-32 overflow-y-auto text-xs leading-5'>{message}</p>
      {canRetry && (
        <Button size='sm' variant='outline' className='h-8 text-xs' onClick={onRetry}>
          <RotateCwIcon className='size-3.5' />
          {_('Retry')}
        </Button>
      )}
    </div>
  );
}

function DigestCollections({
  run,
  onJumpToSection,
  showVolumes,
}: {
  run: DigestRunState;
  onJumpToSection: (sectionIndex: number) => void;
  showVolumes: boolean;
}) {
  const _ = useTranslation();
  return (
    <div className='flex flex-col gap-3'>
      {showVolumes && run.volumes.length > 0 && (
        <section>
          <h3 className='text-base-content mb-1.5 text-xs font-semibold'>{_('Volumes')}</h3>
          <div className='flex flex-col gap-1.5'>
            {run.volumes.map((volume) => (
              <VolumeEntry key={volume.id} volume={volume} />
            ))}
          </div>
        </section>
      )}
      {run.chapters.length > 0 && (
        <section>
          <h3 className='text-base-content mb-1.5 text-xs font-semibold'>{_('Chapters')}</h3>
          <div className='flex flex-col gap-1.5'>
            {run.chapters.map((chapter) => (
              <ChapterEntry key={chapter.id} chapter={chapter} onJumpToSection={onJumpToSection} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function VolumeEntry({ volume }: { volume: VolumeDigest }) {
  const _ = useTranslation();
  return (
    <details className='border-base-300/70 bg-base-100 rounded-lg border'>
      <summary className='text-base-content cursor-pointer px-2.5 py-2 text-xs font-medium'>
        {_('Chapters {{from}}–{{to}}', { from: volume.from + 1, to: volume.to + 1 })}
      </summary>
      <div className='border-base-300/60 text-base-content/70 space-y-1.5 border-t px-2.5 py-2 text-xs leading-5'>
        <p>{volume.summary}</p>
        {volume.arcs.length > 0 && (
          <p>
            <span className='text-base-content/50'>{_('Arcs')}: </span>
            {volume.arcs.join('; ')}
          </p>
        )}
        {volume.characters.length > 0 && (
          <p>
            <span className='text-base-content/50'>{_('Characters')}: </span>
            {volume.characters.map((c) => `${c.name} — ${c.change}`).join('; ')}
          </p>
        )}
        {volume.threads.length > 0 && (
          <p>
            <span className='text-base-content/50'>{_('Open threads')}: </span>
            {volume.threads.join('; ')}
          </p>
        )}
      </div>
    </details>
  );
}

function ChapterEntry({
  chapter,
  onJumpToSection,
}: {
  chapter: ChapterDigest;
  onJumpToSection: (sectionIndex: number) => void;
}) {
  const _ = useTranslation();
  const failed = chapter.status === 'failed';
  return (
    <details className='border-base-300/70 bg-base-100 rounded-lg border' data-chapter-digest>
      <summary className='text-base-content cursor-pointer px-2.5 py-2 text-xs font-medium'>
        <span className='text-base-content/45 mr-1'>[{chapter.sectionIndex + 1}]</span>
        {chapter.chapterTitle}
        {failed && (
          <span className='text-warning ml-1'>({reasonLabel(chapter.failureReason, _)})</span>
        )}
      </summary>
      <div className='border-base-300/60 text-base-content/70 space-y-2 border-t px-2.5 py-2 text-xs leading-5'>
        {failed ? (
          <div className='text-warning space-y-0.5'>
            <p className='font-medium'>{reasonLabel(chapter.failureReason, _)}</p>
            <p className='text-base-content/60'>{chapter.error || _('Unknown error')}</p>
          </div>
        ) : (
          <>
            <p>{chapter.summary}</p>
            {chapter.events.length > 0 && (
              <div className='flex flex-wrap gap-1'>
                {chapter.events.map((event, index) => (
                  <button
                    key={`${index}-${event.text.slice(0, 12)}`}
                    type='button'
                    onClick={() => onJumpToSection(chapter.sectionIndex)}
                    className='border-base-300 hover:border-primary/40 hover:bg-base-200/60 rounded-md border px-1.5 py-0.5 text-left text-[11px]'
                  >
                    {event.text}
                  </button>
                ))}
              </div>
            )}
            <button
              type='button'
              onClick={() => onJumpToSection(chapter.sectionIndex)}
              className='text-primary inline-flex items-center gap-1 text-[11px] hover:underline'
            >
              <BookOpenIcon className='size-3' />
              {_('Go to chapter')}
            </button>
          </>
        )}
      </div>
    </details>
  );
}
