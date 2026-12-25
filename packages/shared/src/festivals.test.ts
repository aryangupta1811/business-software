import { describe, expect, it } from 'vitest';
import { isCalendarDate, weekdayOf } from './attendance.js';
import { FESTIVAL_DATES, FESTIVALS } from './festivals.js';

describe('festival dates (`09` #1)', () => {
  it('has every festival once a year from 2024 to 2028, oldest first', () => {
    const years = ['2024', '2025', '2026', '2027', '2028'];
    for (const festival of FESTIVALS) {
      const own = FESTIVAL_DATES.filter((row) => row.festival === festival);
      expect(own.map((row) => row.date.slice(0, 4))).toEqual(years);
    }
    const dates = FESTIVAL_DATES.map((row) => row.date);
    expect(dates.every(isCalendarDate)).toBe(true);
    expect(dates).toEqual(dates.toSorted());
  });

  it('puts Dussehra 18 to 20 days before Diwali, as the calendar does', () => {
    const date = (festival: string, year: string) =>
      Date.parse(
        FESTIVAL_DATES.find((row) => row.festival === festival && row.date.startsWith(year))
          ?.date ?? '',
      );
    for (const year of ['2024', '2025', '2026', '2027', '2028']) {
      const days = (date('diwali', year) - date('dussehra', year)) / 86_400_000;
      expect(days).toBeGreaterThanOrEqual(18);
      expect(days).toBeLessThanOrEqual(20);
    }
  });

  it("matches the weekdays the sources print: Diwali 2026, the demo shop's, is a Sunday", () => {
    expect(FESTIVAL_DATES).toContainEqual({ festival: 'diwali', date: '2026-11-08' });
    expect(weekdayOf('2026-11-08')).toBe(0);
  });
});
