<script lang="ts">
  import { GitBranch, Github, Gitlab } from 'lucide-svelte'
  import type { GitForgeKind } from 'utils/client/gitx'

  let {
    forge = 'git',
    size = 15,
    class: className = '',
  }: {
    forge?: GitForgeKind
    size?: number
    class?: string
  } = $props()
</script>

<span
  class="inline-flex shrink-0 items-center justify-center text-muted-foreground {className}"
  data-repo-forge={forge}
  aria-hidden="true"
>
  {#if forge === 'github'}
    <Github {size} strokeWidth={1.65} />
  {:else if forge === 'gitlab'}
    <Gitlab {size} strokeWidth={1.65} />
  {:else if forge === 'bitbucket'}
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.65"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <path d="M3 4h18l-2.5 16h-13L3 4Z" />
      <path d="M9 10h6l-.8 5H9.8L9 10Z" />
    </svg>
  {:else if forge === 'codeberg'}
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.65"
      stroke-linecap="round"
      stroke-linejoin="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M12 12 7.5 19.5" />
      <path d="M12 12l4.5 7.5" />
      <path d="M12 12V6" />
    </svg>
  {:else}
    <GitBranch {size} strokeWidth={1.65} />
  {/if}
</span>
