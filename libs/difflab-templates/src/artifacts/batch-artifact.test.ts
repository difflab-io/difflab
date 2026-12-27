import { describe, expect, it } from 'bun:test'
import { BatchArtifact } from './batch-artifact.js'

// Tests -----------------------------------------------------------------------
describe('given a multi-wave BATCH.md with satisfied, completed, and blocked dependencies', () => {
  it('when Wave 1 completes, then dependent Wave 2 items become ready while Wave 3 stays held', () => {
    // Arrange
    const batchMd = [
      '---',
      'title: TUI Arcade',
      'mode: plan',
      'status: in progress',
      'base_branch: main',
      '---',
      '',
      '## Waves',
      '',
      '### Wave 1: Shell',
      '',
      '- [x] `tui-shell` — Unified TUI shell',
      '  - Status: `completed`',
      '  - Depends on: `none`',
      '',
      '### Wave 2: Games',
      '',
      '- [ ] `game-snake` — Snake',
      '  - Status: `pending`',
      '  - Depends on: `tui-shell`',
      '- [ ] `game-2048` — 2048',
      '  - Status: `pending`',
      '  - Depends on: `tui-shell`',
      '',
      '### Wave 3: Integration',
      '',
      '- [ ] `arcade-integration` — Cross-game integration',
      '  - Status: `pending`',
      '  - Depends on: `game-snake, game-2048`',
    ].join('\n')

    // Act
    const parsed = BatchArtifact.parse({ slug: '261221-tui-arcade', batchMd })

    // Assert
    expect(parsed.hasCycle()).toBe(false)
    expect(parsed.data.itemsCompleted).toBe(1)
    expect(parsed.data.readyItemIds).toEqual(['game-snake', 'game-2048'])
  })

  it('when a Wave 1 item is blocked, then dependent Wave 2 items stay excluded from readyItemIds', () => {
    // Arrange
    const batchMd = [
      '---',
      'title: Blocked Wave Batch',
      'mode: refactor',
      'status: blocked',
      '---',
      '',
      '## Waves',
      '',
      '### Wave 1: Core',
      '',
      '- [ ] `core-api` — Extract shared interface',
      '  - Status: `blocked`',
      '  - Depends on: `none`',
      '',
      '### Wave 2: Consumers',
      '',
      '- [ ] `consumer-a` — Migrate consumer A',
      '  - Status: `pending`',
      '  - Depends on: `core-api`',
    ].join('\n')

    // Act
    const parsed = BatchArtifact.parse({ slug: '261221-blocked', batchMd })

    // Assert
    expect(parsed.hasCycle()).toBe(false)
    expect(parsed.data.readyItemIds).toEqual([])
  })

  it('when a downstream item declares handoff pr-open and its dependency is in_review with a PR, then the stacked item is ready', () => {
    // Arrange
    const batchMd = [
      '---',
      'title: Stacked Batch',
      'mode: plan',
      'status: in progress',
      '---',
      '',
      '## Waves',
      '',
      '### Wave 1: Base',
      '',
      '- [ ] `tui-shell` — Unified TUI shell',
      '  - Status: `in_review`',
      '  - PR: `https://github.com/difflab-io/tui-arcade/pull/1`',
      '  - Depends on: `none`',
      '',
      '### Wave 2: Stacked Game',
      '',
      '- [ ] `game-pong` — Pong',
      '  - Status: `pending`',
      '  - Handoff: `pr-open`',
      '  - Depends on: `tui-shell`',
    ].join('\n')

    // Act
    const parsed = BatchArtifact.parse({ slug: '261221-stacked', batchMd })

    // Assert
    expect(parsed.data.readyItemIds).toEqual(['game-pong'])
  })

  it('when a downstream item omits handoff and its dependency is in_review with a PR, then it defaults to pr-open and becomes ready', () => {
    // Arrange
    const batchMd = [
      '---',
      'title: Default Stacked Batch',
      'mode: plan',
      'status: in progress',
      '---',
      '',
      '## Waves',
      '',
      '### Wave 1: Base',
      '',
      '- [ ] `tui-shell` — Unified TUI shell',
      '  - Status: `in_review`',
      '  - PR: `https://github.com/difflab-io/tui-arcade/pull/1`',
      '  - Depends on: `none`',
      '',
      '### Wave 2: Default Stacked Game',
      '',
      '- [ ] `game-pong` — Pong',
      '  - Status: `pending`',
      '  - Depends on: `tui-shell`',
    ].join('\n')

    // Act
    const parsed = BatchArtifact.parse({ slug: '261221-default-stacked', batchMd })

    // Assert
    expect(parsed.data.items[1]?.handoff).toBe('pr-open')
    expect(parsed.data.readyItemIds).toEqual(['game-pong'])
  })

  it('when a downstream item explicitly declares handoff merged and its dependency is only in_review, then it stays held until merged', () => {
    // Arrange
    const batchMd = [
      '---',
      'title: Merge Gated Batch',
      'mode: plan',
      'status: in progress',
      '---',
      '',
      '## Waves',
      '',
      '### Wave 1: Base',
      '',
      '- [ ] `tui-shell` — Unified TUI shell',
      '  - Status: `in_review`',
      '  - PR: `https://github.com/difflab-io/tui-arcade/pull/1`',
      '  - Depends on: `none`',
      '',
      '### Wave 2: Merge Gated Release',
      '',
      '- [ ] `platform-cutover` — Cutover',
      '  - Status: `pending`',
      '  - Handoff: `merged`',
      '  - Depends on: `tui-shell`',
    ].join('\n')

    // Act
    const parsed = BatchArtifact.parse({ slug: '261221-merge-gated', batchMd })

    // Assert
    expect(parsed.data.readyItemIds).toEqual([])
  })
})

describe('given a BATCH.md with cyclic item dependencies', () => {
  it('when parsed, then hasCycle is true and cyclic items plus their dependents are never ready', () => {
    // Arrange
    const batchMd = [
      '---',
      'title: Cyclic Batch',
      'mode: refactor',
      'status: draft',
      '---',
      '',
      '## Waves',
      '',
      '### Wave 1: Broken',
      '',
      '- [ ] `item-a` — Item A',
      '  - Status: `pending`',
      '  - Depends on: `item-b`',
      '- [ ] `item-b` — Item B',
      '  - Status: `pending`',
      '  - Depends on: `item-a`',
      '- [ ] `item-c` — Downstream of cycle',
      '  - Status: `pending`',
      '  - Depends on: `item-b`',
      '- [ ] `item-ok` — Independent item',
      '  - Status: `pending`',
      '  - Depends on: `none`',
    ].join('\n')

    // Act
    const parsed = BatchArtifact.parse({ slug: '261221-cyclic', batchMd })

    // Assert
    expect(parsed.hasCycle()).toBe(true)
    expect(parsed.data.cyclePath.length).toBeGreaterThanOrEqual(3)
    expect(parsed.data.readyItemIds).toEqual(['item-ok'])
  })
})
