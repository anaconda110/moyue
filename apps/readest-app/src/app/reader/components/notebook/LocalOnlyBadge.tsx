'use client';

import React from 'react';
import { HardDriveIcon } from 'lucide-react';

import { useTranslation } from '@/hooks/useTranslation';
import { hasBookDataDestination } from '@/services/sync/bookData/destinationsFor';

interface LocalOnlyBadgeProps {
  bookHash: string;
}

/**
 * Marks AI-derived data — digests, analysis reports and chat history — that
 * only this device holds. It syncs with the book through Book Data once that
 * has somewhere to go, so there is nothing to mark then; with no destination
 * it stays here, and a backup is how to move it.
 */
export const LocalOnlyBadge: React.FC<LocalOnlyBadgeProps> = ({ bookHash }) => {
  const _ = useTranslation();
  if (hasBookDataDestination(bookHash)) return null;
  return (
    <span
      className='text-base-content/45 inline-flex shrink-0 items-center gap-1 text-[11px]'
      title={_(
        'AI summaries, reports and chat history stay on this device. Export a backup to move them.',
      )}
    >
      <HardDriveIcon aria-hidden='true' className='size-3' />
      {_('This device')}
    </span>
  );
};
