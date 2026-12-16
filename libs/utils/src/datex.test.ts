import { describe, expect, it } from 'bun:test'
import { formatUtcDate, toUtcMonthStart, toUtcWeekStart, toUtcYearStart } from './datex.js'

// Tests -----------------------------------------------------------------------
describe('given UTC date bucket helpers in datex', () => {
  it('when formatting a UTC date, then returns YYYY-MM-DD with zero padding', () => {
    expect(formatUtcDate(new Date('2026-03-05T23:59:59.000Z'))).toBe('2026-03-05')
  })

  it('when converting timestamps to ISO-week Monday, then Sunday rolls back 6 days and Wednesday rolls back 2 days', () => {
    expect(toUtcWeekStart('2026-12-13T18:00:00.000Z')).toBe('2026-12-07')
    expect(toUtcWeekStart('2026-12-09T02:00:00.000Z')).toBe('2026-12-07')
  })

  it('when converting timestamps to month and year starts, then returns first day of UTC period', () => {
    expect(toUtcMonthStart('2026-11-28T14:30:00.000Z')).toBe('2026-11-01')
    expect(toUtcYearStart('2026-11-01')).toBe('2026-01-01')
  })
})
