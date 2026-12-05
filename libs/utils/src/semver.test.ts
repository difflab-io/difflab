import { describe, expect, it } from 'bun:test'
import { compareSemver, isSemverCompatible } from './semver.js'

// Tests -----------------------------------------------------------------------
describe('given semver breaking-range compatibility checks', () => {
  it('when comparing pre-1.0 versions, then patch bumps within the same minor match and other minors reject', () => {
    expect(isSemverCompatible('0.18.0', '0.18.0')).toBe(true)
    expect(isSemverCompatible('0.18.4', '0.18.0')).toBe(true)
    expect(isSemverCompatible('0.17.9', '0.18.0')).toBe(false)
    expect(isSemverCompatible('0.19.0', '0.18.0')).toBe(false)
    expect(isSemverCompatible('1.0.0', '0.18.0')).toBe(false)
  })

  it('when comparing post-1.0 versions, then minor and patch bumps within the same major match and other majors reject', () => {
    expect(isSemverCompatible('1.0.0', '1.0.0')).toBe(true)
    expect(isSemverCompatible('1.4.2', '1.0.0')).toBe(true)
    expect(isSemverCompatible('1.1.0', '1.2.0')).toBe(false)
    expect(isSemverCompatible('2.0.0', '1.0.0')).toBe(false)
    expect(isSemverCompatible('0.18.0', '1.0.0')).toBe(false)
  })

  it('when comparing legacy non-semver versions, then exact match is required', () => {
    expect(isSemverCompatible('2026-11-01', '2026-11-01')).toBe(true)
    expect(isSemverCompatible('2026-11-02', '2026-11-01')).toBe(false)
    expect(compareSemver('0.18.1', '0.18.0')).toBeGreaterThan(0)
  })
})
