import { describe, expect, it } from 'bun:test'
import { BatchArtifact } from './batch-artifact.js'

// Tests -----------------------------------------------------------------------
describe('given a multi-wave BATCH.md with frontmatter metadata and tracker linkage', () => {
  it('when Wave 0 and Wave 1 items are partially checked, then frontmatter, wave count, and item progress parse cleanly', () => {
    // Arrange
    const batchMd = [
      '---',
      'title: TUI Arcade',
      'mode: plan',
      'status: in progress',
      'base_branch: main',
      'branch: docs/arc-0-plan',
      'issue: ARC-0',
      'tracker_project: P-ARCADE-1',
      'artifacts_dir: docs/architecture/tui-arcade',
      '---',
      '',
      '# TUI Arcade',
      '',
      '## Waves',
      '',
      '### Wave 0: Strategic Plan and ADRs',
      '',
      '- [x] `plan-and-docs` — Architecture doc and ADR',
      '  - Status: `completed`',
      '',
      '### Wave 1: Shell',
      '',
      '- [x] `tui-shell` — Unified TUI shell',
      '  - Status: `completed`',
      '',
      '### Wave 2: Games',
      '',
      '- [ ] `game-snake` — Snake',
      '- [ ] `game-2048` — 2048',
    ].join('\n')

    // Act
    const parsed = BatchArtifact.parse({ slug: '261229-tui-arcade', batchMd })

    // Assert
    expect(parsed.data.title).toBe('TUI Arcade')
    expect(parsed.data.mode).toBe('plan')
    expect(parsed.data.status).toBe('in progress')
    expect(parsed.data.baseBranch).toBe('main')
    expect(parsed.data.branchName).toBe('docs/arc-0-plan')
    expect(parsed.data.issueRef).toBe('ARC-0')
    expect(parsed.data.trackerProject).toBe('P-ARCADE-1')
    expect(parsed.data.artifactsDir).toBe('docs/architecture/tui-arcade')
    expect(parsed.data.wavesTotal).toBe(3)
    expect(parsed.data.itemsTotal).toBe(4)
    expect(parsed.data.itemsCompleted).toBe(2)
    expect(parsed.completionRatio()).toBe(0.5)
    expect(parsed.isComplete()).toBe(false)
    expect(parsed.hasIssue()).toBe(true)
  })

  it('when status is completed or all items are checked, then isComplete is true', () => {
    // Arrange
    const allCheckedMd = [
      '---',
      'title: Refactor Batch',
      'mode: refactor',
      'status: in progress',
      '---',
      '',
      '## Waves',
      '',
      '### Wave 1: Prep',
      '',
      '- [x] `prep-api` — Add compatibility adapter',
      '- [x] `cleanup` — Remove deprecated path',
    ].join('\n')

    // Act
    const parsed = BatchArtifact.parse({ slug: '261229-refactor', batchMd: allCheckedMd })

    // Assert
    expect(parsed.data.itemsTotal).toBe(2)
    expect(parsed.data.itemsCompleted).toBe(2)
    expect(parsed.completionRatio()).toBe(1)
    expect(parsed.isComplete()).toBe(true)
    expect(parsed.hasIssue()).toBe(false)
  })

  it('when an item line uses unfilled template placeholders, then no phantom items are counted', () => {
    // Arrange
    const placeholderMd = [
      '---',
      'title: Draft Batch',
      'mode: plan',
      'status: draft',
      '---',
      '',
      '## Waves',
      '',
      '### Wave 0: [Strategic plan and ADRs]',
      '',
      '- [ ] [Item title]',
    ].join('\n')

    // Act
    const parsed = BatchArtifact.parse({ slug: '261229-draft', batchMd: placeholderMd })

    // Assert
    expect(parsed.data.wavesTotal).toBe(1)
    expect(parsed.data.itemsTotal).toBe(0)
    expect(parsed.completionRatio()).toBeNull()
    expect(parsed.isComplete()).toBe(false)
  })
})
