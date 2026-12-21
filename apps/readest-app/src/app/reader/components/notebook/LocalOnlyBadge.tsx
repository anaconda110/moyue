'use client';

import React from 'react';
import { HardDriveIcon } from 'lucide-react';

import { useTranslation } from '@/hooks/useTranslation';

/**
 * Marks AI-derived data that lives only in this device's IndexedDB.
 *
 * Digests, analysis reports and chat history are not part of replica sync,
 * so a reader who expects them on another device would be surprised. A
 * backup carries them; sync does not, yet.
 */
export const LocalOnlyBadge: React.FC = () => {
  const _ = useTranslation();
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
