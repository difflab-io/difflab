<!-- Dimension selector controlling chart slicing (`All`, `Workspace`, `Repo`, `Flow`, `Ownership`, `Harness`, `Model`). -->
<script lang="ts">
  import {
    Select,
    SelectContent,
    SelectIndicator,
    SelectItem,
    SelectItemIndicator,
    SelectItemText,
    SelectTrigger,
  } from '@cloudvoyant/helical-svelte'
  import {
    Building2,
    Check,
    ChevronDown,
    Cpu,
    FolderGit2,
    Layers,
    Terminal,
    UserCheck,
    Workflow,
  } from 'lucide-svelte'
  import { metricsStyles } from './styles.js'
  import type { SliceDimension } from './view-models/index.js'

  type SliceOption = {
    readonly value: SliceDimension
    readonly label: string
  }

  type Props = {
    items: readonly SliceOption[]
    value: SliceDimension
    onChange: (next: SliceDimension) => void
  }

  let { items, value, onChange }: Props = $props()

  const activeLabel = $derived(items.find((i) => i.value === value)?.label ?? 'All')
</script>

{#if items.length > 1}
  <Select
    items={[...items]}
    value={[value]}
    size="sm"
    onValueChange={(details) => {
      const next = details.value[0] as SliceDimension | undefined
      if (next && next !== value) onChange(next)
    }}
    class="w-auto min-w-0"
  >
    <SelectTrigger
      aria-label="Slice charts by dimension"
      title="Slice charts"
      class={metricsStyles.selectTrigger}
    >
      {#if value === 'workspace'}
        <Building2 class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else if value === 'repo'}
        <FolderGit2 class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else if value === 'flow'}
        <Workflow class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else if value === 'ownership'}
        <UserCheck class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else if value === 'harness'}
        <Terminal class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else if value === 'model'}
        <Cpu class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else}
        <Layers class="size-3 text-muted-foreground" aria-hidden="true" />
      {/if}
      <span>{activeLabel}</span>
      <SelectIndicator>
        <ChevronDown class="size-3 text-muted-foreground" aria-hidden="true" />
      </SelectIndicator>
    </SelectTrigger>
    <SelectContent class="min-w-36">
      {#each items as item (item.value)}
        <SelectItem {item} class="justify-between gap-2">
          <span class="inline-flex items-center gap-1.5">
            {#if item.value === 'workspace'}
              <Building2 class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if item.value === 'repo'}
              <FolderGit2 class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if item.value === 'flow'}
              <Workflow class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if item.value === 'ownership'}
              <UserCheck class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if item.value === 'harness'}
              <Terminal class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else if item.value === 'model'}
              <Cpu class="size-3 text-muted-foreground" aria-hidden="true" />
            {:else}
              <Layers class="size-3 text-muted-foreground" aria-hidden="true" />
            {/if}
            <SelectItemText>{item.label}</SelectItemText>
          </span>
          <SelectItemIndicator>
            <Check class="size-3" aria-hidden="true" />
          </SelectItemIndicator>
        </SelectItem>
      {/each}
    </SelectContent>
  </Select>
{/if}
