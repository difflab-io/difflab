<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity'
  import { explorerRowVariants } from './styles.js'
  import type { FileExplorerNode, FileExplorerWidgetProps } from './types.js'

  let {
    paths,
    activePath,
    rootLabel = null,
    emptyMessage = 'No files in this folder.',
    onSelect,
  }: FileExplorerWidgetProps = $props()

  let expandedDirs = new SvelteSet<string>()

  const tree = $derived.by(() => buildFileTree(paths))

  function toggleDir(path: string) {
    if (expandedDirs.has(path)) {
      expandedDirs.delete(path)
    } else {
      expandedDirs.add(path)
    }
  }

  function buildFileTree(filePaths: ReadonlyArray<string>): FileExplorerNode[] {
    interface MutableDir {
      name: string
      path: string
      dirs: Map<string, MutableDir>
      files: FileExplorerNode[]
    }

    const root: MutableDir = { name: '', path: '', dirs: new Map(), files: [] }

    for (const rawPath of filePaths) {
      const normalized = rawPath.replace(/^\/+/, '')
      if (!normalized) continue
      const segments = normalized.split('/').filter(Boolean)
      let cursor = root
      for (let i = 0; i < segments.length; i += 1) {
        const segment = segments[i]!
        const currentPath = segments.slice(0, i + 1).join('/')
        if (i === segments.length - 1) {
          cursor.files.push({ name: segment, path: currentPath, kind: 'file' })
        } else {
          let nextDir = cursor.dirs.get(segment)
          if (!nextDir) {
            nextDir = { name: segment, path: currentPath, dirs: new Map(), files: [] }
            cursor.dirs.set(segment, nextDir)
          }
          cursor = nextDir
        }
      }
    }

    function toNodes(dir: MutableDir): FileExplorerNode[] {
      const dirNodes: FileExplorerNode[] = Array.from(dir.dirs.values())
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((child) => ({
          name: child.name,
          path: child.path,
          kind: 'dir',
          children: toNodes(child),
        }))
      const fileNodes = [...dir.files].sort((a, b) => a.name.localeCompare(b.name))
      return [...dirNodes, ...fileNodes]
    }

    return toNodes(root)
  }
</script>

{#snippet renderNodes(nodes: ReadonlyArray<FileExplorerNode>, depth: number)}
  {#each nodes as node (node.path)}
    {#if node.kind === 'dir'}
      {@const isExpanded = expandedDirs.has(node.path)}
      <div>
        <button
          type="button"
          class={explorerRowVariants({ selected: false })}
          style="padding-left: {10 + depth * 14}px"
          aria-expanded={isExpanded}
          onclick={() => toggleDir(node.path)}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-3 shrink-0 text-muted-foreground transition-transform {isExpanded
              ? 'rotate-90'
              : ''}"
            aria-hidden="true"
          >
            <path d="m9 18 6-6-6-6" />
          </svg>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.75"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          >
            {#if isExpanded}
              <path
                d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"
              />
            {:else}
              <path
                d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
              />
            {/if}
          </svg>
          <span class="truncate">{node.name}</span>
          {#if node.children && node.children.length > 0}
            <span class="ml-auto font-mono text-[10px] text-muted-foreground">
              {node.children.length}
            </span>
          {/if}
        </button>
        {#if isExpanded && node.children && node.children.length > 0}
          <div class="relative">
            {@render renderNodes(node.children, depth + 1)}
          </div>
        {/if}
      </div>
    {:else}
      <button
        type="button"
        class={explorerRowVariants({ selected: activePath === node.path })}
        style="padding-left: {24 + depth * 14}px"
        title={node.path}
        aria-current={activePath === node.path ? 'true' : undefined}
        onclick={() => onSelect(node.path)}
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="size-3.5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        >
          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
          <path d="M14 2v4a2 2 0 0 0 2 2h4" />
        </svg>
        <span class="truncate">{node.name}</span>
      </button>
    {/if}
  {/each}
{/snippet}

<div class="flex min-h-0 flex-1 flex-col py-1.5" role="tree" aria-label="Files">
  {#if rootLabel}
    <div
      class="px-3 pb-1.5 font-mono text-[10px] font-medium tracking-wide text-muted-foreground truncate"
      title={rootLabel}
    >
      {rootLabel}
    </div>
  {/if}

  {#if tree.length === 0}
    <p class="px-3 py-2 text-xs text-muted-foreground">{emptyMessage}</p>
  {:else}
    {@render renderNodes(tree, 0)}
  {/if}
</div>
