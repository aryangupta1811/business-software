import type { DashboardRange } from '@business-software/shared';
import { useState } from 'react';

/** The period the sales widgets follow (08 #1), as the person has set it. */
export interface Period {
  range: DashboardRange;
  setRange: (range: DashboardRange) => void;
  from: string;
  setFrom: (date: string) => void;
  to: string;
  setTo: (date: string) => void;
  /** The custom dates are the wrong way round. */
  invalid: boolean;
  /** False until a custom period is two dates in order: the server refuses others. */
  ready: boolean;
}

export function usePeriod(): Period {
  const [range, setRange] = useState<DashboardRange>('today');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const invalid = range === 'custom' && from !== '' && to !== '' && to < from;
  const ready = range !== 'custom' || (from !== '' && to !== '' && !invalid);
  return { range, setRange, from, setFrom, to, setTo, invalid, ready };
}
