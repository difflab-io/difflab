<script lang="ts">
  import { Prose } from '@cloudvoyant/helical-svelte'
  import { CodeBlock } from '@cloudvoyant/helical-svelte/code-block'
  import { Mermaid } from '@cloudvoyant/helical-svelte/mermaid'
  import type { UiArtifactFile } from '../artifacts/types.js'

  let { file }: { file: UiArtifactFile } = $props()

  function inferLanguage(relativePath: string): string {
    const ext = relativePath.split('.').pop()?.toLowerCase()
    if (ext === 'yaml' || ext === 'yml') return 'yaml'
    if (ext === 'json' || ext === 'jsonl') return 'json'
    if (ext === 'ts') return 'ts'
    if (ext === 'js') return 'js'
    if (ext === 'sh') return 'bash'
    if (ext === 'md') return 'markdown'
    return 'text'
  }
</script>

{#if file.blocks && file.blocks.length > 0}
  <div class="flex flex-col gap-4">
    {#each file.blocks as block, idx (`${file.relativePath}:${idx}`)}
      {#if block.kind === 'mermaid'}
        <Mermaid code={block.code} class="my-1" />
      {:else if block.kind === 'code'}
        <CodeBlock code={block.code} language={block.language} />
      {:else}
        <Prose size="sm" class="max-w-none">
          {@html block.html}
        </Prose>
      {/if}
    {/each}
  </div>
{:else if file.html}
  <Prose size="sm" class="max-w-none">
    {@html file.html}
  </Prose>
{:else}
  <CodeBlock
    code={file.rawText}
    filename={file.relativePath}
    language={inferLanguage(file.relativePath)}
  />
{/if}
