// Festival dates in India for the assistant's "this Diwali vs last Diwali" (`09` #1): a small table
// checked by hand, because the dates follow the moon and can't be worked out here. Checked on
// 2026-12-25 against timeanddate.com and a second source for each (Drik Panchang for New Delhi,
// calendardate.com, officeholidays.com, news reports of the day). Add a year before 2028 ends.

export const FESTIVALS = ['diwali', 'holi', 'eid_al_fitr', 'dussehra'] as const;
export type Festival = (typeof FESTIVALS)[number];

export interface FestivalDate {
  festival: Festival;
  /** `YYYY-MM-DD`: the day of Lakshmi Puja, of Rangwali Holi, of Eid as most of India kept it. */
  date: string;
}

export const FESTIVAL_DATES: readonly FestivalDate[] = [
  { festival: 'holi', date: '2024-03-25' },
  { festival: 'eid_al_fitr', date: '2024-04-11' },
  { festival: 'dussehra', date: '2024-10-12' },
  { festival: 'diwali', date: '2024-10-31' },
  { festival: 'holi', date: '2025-03-14' },
  { festival: 'eid_al_fitr', date: '2025-03-31' },
  { festival: 'dussehra', date: '2025-10-02' },
  { festival: 'diwali', date: '2025-10-20' },
  { festival: 'holi', date: '2026-03-04' },
  { festival: 'eid_al_fitr', date: '2026-03-21' },
  { festival: 'dussehra', date: '2026-10-20' },
  { festival: 'diwali', date: '2026-11-08' },
  { festival: 'eid_al_fitr', date: '2027-03-10' },
  { festival: 'holi', date: '2027-03-22' },
  { festival: 'dussehra', date: '2027-10-09' },
  { festival: 'diwali', date: '2027-10-29' },
  { festival: 'eid_al_fitr', date: '2028-02-27' },
  { festival: 'holi', date: '2028-03-11' },
  { festival: 'dussehra', date: '2028-09-27' },
  { festival: 'diwali', date: '2028-10-17' },
];
