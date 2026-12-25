// `09` #1: when the festivals were, so that "this Diwali against last Diwali" has its days.
import { businessDate, FESTIVAL_DATES, FESTIVALS, weekdayOf } from '@business-software/shared';
import { z } from 'zod';
import { say, WEEKDAYS, withNotes } from './common.js';
import type { Lookup } from './lookup.js';

const input = z.strictObject({
  festival: z.enum(FESTIVALS).optional().describe('Leave out for all four'),
  year: z.int().min(2000).max(2100).optional().describe('Leave out for every year in the table'),
});

const NAMES = {
  diwali: 'Diwali (Lakshmi Puja)',
  holi: 'Holi (Rangwali)',
  eid_al_fitr: 'Eid al-Fitr',
  dussehra: 'Dussehra',
};

const YEARS = FESTIVAL_DATES.map(({ date }) => Number(date.slice(0, 4)));
const [FIRST, LAST] = [Math.min(...YEARS), Math.max(...YEARS)];

export function festivalDatesLookup(): Lookup<z.infer<typeof input>> {
  return {
    name: 'festival_dates',
    description: `The dates of Diwali, Holi, Eid al-Fitr and Dussehra in India, ${String(FIRST)} to ${String(LAST)}. Use it before comparing sales around a festival.`,
    input,
    run(_caller, { festival, year }, now) {
      const today = businessDate(now);
      const rows = FESTIVAL_DATES.filter(
        (row) =>
          (festival === undefined || row.festival === festival) &&
          (year === undefined || row.date.startsWith(String(year))),
      ).map((row) => ({ ...row, moon: row.festival === 'eid_al_fitr' && row.date > today }));
      const notes = rows.some((row) => row.moon)
        ? ['An Eid date still to come is the expected one: the moon decides, a day either way.']
        : [];
      if (rows.length === 0) notes.push('That year is not in the table.');
      return Promise.resolve(
        say(festival === undefined ? {} : { by: festival }, {
          rows: rows.map(({ festival: which, date, moon }) => ({
            festival: NAMES[which],
            date,
            weekday: WEEKDAYS[weekdayOf(date)],
            ...(moon && { expected: true }),
          })),
          ...withNotes(notes),
        }),
      );
    },
  };
}
