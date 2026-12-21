'use client';

import React, { useRef } from 'react';
import { useRouter } from 'next/navigation';
import {
  MdCancel,
  MdCheckCircle,
  MdClose,
  MdDeleteSweep,
  MdError,
  MdInfoOutline,
  MdOpenInNew,
  MdPauseCircleOutline,
  MdRefresh,
  MdSchedule,
} from 'react-icons/md';

import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { useTranslation, type TranslationFunc } from '@/hooks/useTranslation';
import { useLibraryAiStore } from '@/store/libraryAiStore';
import { navigateToReader } from '@/utils/nav';
import type { AiBatchJob } from '@/services/ai/libraryAiBatch';

const STATUS_ORDER: Record<AiBatchJob['status'], number> = {
  indexing: 0,
  digesting: 1,
  queued: 2,
  failed: 3,
  interrupted: 4,
  cancelled: 5,
  skipped: 6,
  complete: 7,
};

const isActive = (job: AiBatchJob) =>
  job.status === 'queued' || job.status === 'indexing' || job.status === 'digesting';

const canRetry = (job: AiBatchJob) =>
  job.status === 'failed' ||
  job.status === 'cancelled' ||
  job.status === 'interrupted' ||
  job.status === 'skipped';

function statusLabel(job: AiBatchJob, _: TranslationFunc): string {
  switch (job.status) {
    case 'queued':
      return _('Queued for AI processing');
    case 'indexing':
      return _('Indexing for AI');
    case 'digesting':
      return _('Generating digest');
    case 'complete':
      return _('AI processing complete');
    case 'failed':
      return _('AI processing failed');
    case 'cancelled':
      return _('AI processing cancelled');
    case 'interrupted':
      return _('AI processing was interrupted');
    case 'skipped':
      switch (job.skipReason) {
        case 'unavailable':
          return _('Not downloaded');
        case 'unsupported':
          return _('Audiobooks and feeds are not supported');
        default:
          return _('Book not found');
      }
  }
}

const StatusIcon: React.FC<{ status: AiBatchJob['status'] }> = ({ status }) => {
  switch (status) {
    case 'queued':
      return <MdSchedule className='text-base-content/60' size={18} />;
    case 'indexing':
    case 'digesting':
      return <span className='loading loading-spinner loading-sm' />;
    case 'complete':
      return <MdCheckCircle className='text-success' size={18} />;
    case 'failed':
      return <MdError className='text-error' size={18} />;
    case 'cancelled':
      return <MdCancel className='text-warning' size={18} />;
    case 'interrupted':
      return <MdPauseCircleOutline className='text-warning' size={18} />;
    case 'skipped':
      return <MdInfoOutline className='text-base-content/60' size={18} />;
  }
};

const AiBatchRow: React.FC<{
  job: AiBatchJob;
  onCancel: () => void;
  onRetry: () => void;
  onOpen: () => void;
}> = ({ job, onCancel, onRetry, onOpen }) => {
  const _ = useTranslation();
  const active = isActive(job);
  const percent =
    job.total > 0 ? Math.max(0, Math.min(100, Math.round((job.done / job.total) * 100))) : null;

  return (
    <div
      data-ai-status={job.status}
      className='hover:bg-base-200 flex items-center gap-3 rounded-lg p-3'
    >
      <StatusIcon status={job.status} />
      <div className='min-w-0 flex-1'>
        <div className='truncate font-medium' title={job.bookTitle}>
          {job.bookTitle}
        </div>
        <div className='text-base-content/60 text-xs'>
          {statusLabel(job, _)}
          {active && percent !== null && ` · ${percent}%`}
          {active && job.detail && ` · ${job.detail}`}
        </div>
        {job.error && job.status === 'failed' && (
          <div className='text-error truncate text-xs' title={job.error}>
            {job.error}
          </div>
        )}
        {active && percent !== null && (
          <div
            role='progressbar'
            aria-label={statusLabel(job, _)}
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            className='bg-base-300 mt-1 h-1 w-full overflow-hidden rounded-full'
          >
            <div className='bg-primary h-full rounded-full' style={{ width: `${percent}%` }} />
          </div>
        )}
      </div>
      <button
        onClick={onOpen}
        className='btn btn-ghost btn-sm btn-circle'
        title={_('Open')}
        aria-label={_('Open')}
      >
        <MdOpenInNew size={16} />
      </button>
      {active && (
        <button
          onClick={onCancel}
          className='btn btn-ghost btn-sm btn-circle'
          title={_('Cancel')}
          aria-label={_('Cancel')}
        >
          <MdClose size={16} />
        </button>
      )}
      {canRetry(job) && (
        <button
          onClick={onRetry}
          className='btn btn-ghost btn-sm btn-circle'
          title={_('Retry')}
          aria-label={_('Retry')}
        >
          <MdRefresh size={16} />
        </button>
      )}
    </div>
  );
};

/**
 * Background AI queue for the shelf: indexing and the whole-book digest run
 * one book at a time, so this panel is where a batch is watched, paused and
 * retried. Results themselves are read in the reader's Analysis tab.
 */
const AiBatchQueuePanel: React.FC = () => {
  const _ = useTranslation();
  const router = useRouter();
  const jobs = useLibraryAiStore((state) => state.jobs);
  const setPanelOpen = useLibraryAiStore((state) => state.setPanelOpen);
  const cancel = useLibraryAiStore((state) => state.cancel);
  const retry = useLibraryAiStore((state) => state.retry);
  const cancelAll = useLibraryAiStore((state) => state.cancelAll);
  const clearFinished = useLibraryAiStore((state) => state.clearFinished);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = () => setPanelOpen(false);
  useKeyDownActions({ onCancel: close, elementRef: panelRef });

  const list = Object.values(jobs).sort(
    (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.updatedAt - a.updatedAt,
  );
  const active = list.filter(isActive).length;
  const completed = list.filter((job) => job.status === 'complete').length;
  const failed = list.filter((job) => job.status === 'failed').length;

  return (
    <div className='fixed inset-0 z-50 flex items-center justify-center'>
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div
        data-capture-blocking-overlay='true'
        className='absolute inset-0 bg-black/50'
        onClick={close}
      />
      <div
        ref={panelRef}
        className='modal-box bg-base-100 relative flex max-h-[85%] min-h-[50%] w-[95%] max-w-lg flex-col overflow-hidden rounded-2xl p-0 shadow-xl'
      >
        <div className='border-base-300 flex items-center justify-between border-b p-4'>
          <h2 className='text-lg font-semibold'>{_('AI Processing')}</h2>
          <button
            onClick={close}
            className='btn btn-ghost btn-sm btn-circle'
            title={_('Close')}
            aria-label={_('Close')}
          >
            <MdClose size={18} />
          </button>
        </div>

        <div className='bg-base-200 flex items-center gap-4 px-4 py-2 text-sm'>
          <span>
            {_('Active')}: {active}
          </span>
          <span>
            {_('Completed')}: {completed}
          </span>
          <span>
            {_('Failed')}: {failed}
          </span>
        </div>

        <div className='flex-1 overflow-y-auto p-2'>
          {list.length === 0 ? (
            <div className='text-base-content/60 py-8 text-center'>
              {_('No AI processing jobs')}
            </div>
          ) : (
            list.map((job) => (
              <AiBatchRow
                key={job.bookHash}
                job={job}
                onCancel={() => cancel(job.bookHash)}
                onRetry={() => retry(job.bookHash)}
                onOpen={() => navigateToReader(router, [job.bookHash])}
              />
            ))
          )}
        </div>

        <div className='border-base-300 flex flex-wrap items-center justify-evenly gap-2 border-t p-4'>
          {active > 0 && (
            <button onClick={cancelAll} className='btn btn-ghost btn-sm gap-1'>
              <MdCancel size={16} />
              {_('Cancel All')}
            </button>
          )}
          {list.length > active && (
            <button onClick={clearFinished} className='btn btn-ghost btn-sm gap-1'>
              <MdDeleteSweep size={16} />
              {_('Clear Finished')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default AiBatchQueuePanel;
