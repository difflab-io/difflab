import { describe, expect, it } from 'bun:test'
import { artifactSortKey, formatArtifactDate, parseSlugDateIso } from './date.js'

// Tests -----------------------------------------------------------------------
describe('given artifact slug date parsing and sorting', () => {
  it('when comparing dated slugs synced out of order, then newer YYMMDD prefix sorts ahead of newer updatedAt', () => {
    // Arrange
    const todayPlan = {
      slug: '261206-sync-plan',
      updatedAt: '2026-12-07T01:00:00.000Z',
    }
    const olderPlanSyncedLater = {
      slug: '261115-lgtm-plan',
      updatedAt: '2026-12-07T02:30:00.000Z',
    }

    // Act
    const sorted = [olderPlanSyncedLater, todayPlan].sort((a, b) =>
      artifactSortKey(b.slug, b.updatedAt).localeCompare(artifactSortKey(a.slug, a.updatedAt)),
    )

    // Assert
    expect(sorted.map((item) => item.slug)).toEqual(['261206-sync-plan', '261115-lgtm-plan'])
    expect(parseSlugDateIso('261206-sync-plan')).toBe('2026-12-06')
    expect(formatArtifactDate('261206-sync-plan', todayPlan.updatedAt)).toBe('Dec 6, 2026')
  })

  it('when slug has no YYMMDD prefix, then sorting and display date fall back to updatedAt', () => {
    // Arrange
    const undated = { slug: 'misc-notes', updatedAt: '2026-12-05T12:00:00.000Z' }

    // Act / Assert
    expect(parseSlugDateIso(undated.slug)).toBeNull()
    expect(parseSlugDateIso('261399-invalid-date')).toBeNull()
    expect(formatArtifactDate(undated.slug, undated.updatedAt)).toBe('Dec 5, 2026')
    expect(artifactSortKey(undated.slug, undated.updatedAt)).toBe(
      '2026-12-05|2026-12-05T12:00:00.000Z|misc-notes',
    )
  })
})
