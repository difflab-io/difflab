import { describe, expect, it } from 'bun:test'
import { renderSafeMarkdown, renderSafeMarkdownBlocks } from './markdown.js'

// Tests -----------------------------------------------------------------------
describe('web Markdown renderer', () => {
  describe('given a Markdown artifact with leading YAML frontmatter', () => {
    const markdown = [
      '---',
      'status: in progress',
      'branch: feature/diff-386',
      'issue: DIFF-386',
      '---',
      '',
      '# Frontmatter Plan',
      '',
      'Summary paragraph.',
      '',
      '```mermaid',
      'flowchart LR',
      '  A --> B',
      '```',
    ].join('\n')

    it('when rendered via renderSafeMarkdown, then frontmatter is excluded and body HTML renders cleanly', () => {
      // Act
      const html = renderSafeMarkdown(markdown)

      // Assert
      expect(html).toContain('<h1>Frontmatter Plan</h1>')
      expect(html).toContain('<p>Summary paragraph.</p>')
      expect(html).not.toContain('status: in progress')
      expect(html).not.toContain('branch: feature/diff-386')
    })

    it('when rendered via renderSafeMarkdownBlocks, then frontmatter is excluded while prose and Mermaid blocks remain intact', () => {
      // Act
      const blocks = renderSafeMarkdownBlocks(markdown)

      // Assert
      expect(blocks).toHaveLength(2)
      expect(blocks[0]?.kind).toBe('html')
      if (blocks[0]?.kind === 'html') {
        expect(blocks[0].html).toContain('<h1>Frontmatter Plan</h1>')
        expect(blocks[0].html).not.toContain('status: in progress')
      }
      expect(blocks[1]).toEqual({
        kind: 'mermaid',
        code: 'flowchart LR\n  A --> B',
      })
    })
  })
})
