<script lang="ts">
  import { goto } from '$app/navigation'
  import { PeriodPicker, type PeriodSelection } from '@difflab/ui'
  import {
    Select,
    SelectContent,
    SelectIndicator,
    SelectItem,
    SelectItemGroup,
    SelectItemGroupLabel,
    SelectItemIndicator,
    SelectItemText,
    SelectTrigger,
  } from '@cloudvoyant/helical-svelte'
  import { Bot, Check, ChevronDown, Cpu, User, UserCheck, Users } from 'lucide-svelte'
  import { colorForSeriesKey, formatHarnessLabel } from '$lib/metrics/view-models.js'
  import { CatalogBadgeIcon } from './charts/index.js'
  import { metricsStyles } from './styles.js'

  type FilterItem = {
    value: string
    label: string
    kind: 'ownership' | 'harness' | 'model'
    color?: string
  }

  type Props = {
    owner: string
    workspaceKey?: string | null
    repoFilter?: string | null
    tab: 'analytics' | 'data'
    granularity: 'week' | 'month' | 'year'
    from: string
    to: string
    orgCreatedAt?: string | null
    ownerType?: 'user' | 'team' | null
    executorType?: 'human' | 'bot' | null
    mine?: boolean
    harness?: string | null
    model?: string | null
    availableHarnesses?: readonly string[]
    availableModels?: readonly string[]
    slice?: string | null
  }

  let {
    owner,
    workspaceKey = null,
    repoFilter = null,
    tab,
    granularity,
    from,
    to,
    orgCreatedAt = null,
    ownerType = null,
    executorType = null,
    mine = false,
    harness = null,
    model = null,
    availableHarnesses = [],
    availableModels = [],
    slice = null,
  }: Props = $props()

  const basePath = $derived(
    workspaceKey
      ? `/${encodeURIComponent(owner)}/${encodeURIComponent(workspaceKey)}/metrics`
      : `/${encodeURIComponent(owner)}/metrics`,
  )

  const ownershipItems: FilterItem[] = [
    { value: 'all', label: 'All', kind: 'ownership' },
    { value: 'mine', label: 'Mine', kind: 'ownership' },
    { value: 'owner:user', label: 'Individual', kind: 'ownership' },
    { value: 'owner:team', label: 'Team (Auto)', kind: 'ownership' },
  ]

  const harnessItems = $derived.by((): FilterItem[] => {
    const keys = [...availableHarnesses]
    if (harness && !keys.includes(harness)) keys.unshift(harness)
    return keys.map((slug) => ({
      value: `harness:${slug}`,
      label: formatHarnessLabel(slug),
      kind: 'harness',
      color: colorForSeriesKey(slug),
    }))
  })

  const modelItems = $derived.by((): FilterItem[] => {
    const keys = [...availableModels]
    if (model && !keys.includes(model)) keys.unshift(model)
    return keys.map((name) => ({
      value: `model:${name}`,
      label: name,
      kind: 'model',
      color: colorForSeriesKey(name),
    }))
  })

  const allItems = $derived<FilterItem[]>([...ownershipItems, ...harnessItems, ...modelItems])

  const activeFilter = $derived<string>(
    model
      ? `model:${model}`
      : harness
        ? `harness:${harness}`
        : mine
          ? 'mine'
          : ownerType === 'user'
            ? 'owner:user'
            : ownerType === 'team'
              ? 'owner:team'
              : 'all',
  )

  const activeItem = $derived(allItems.find((i) => i.value === activeFilter) ?? ownershipItems[0]!)

  function buildUrl(overrides: Record<string, string | null | undefined>): string {
    const params = new URLSearchParams()
    const merged: Record<string, string | null | undefined> = {
      repoFilter: repoFilter ?? undefined,
      granularity,
      from,
      to,
      ownerType: ownerType ?? undefined,
      executorType: executorType ?? undefined,
      mine: mine ? 'true' : undefined,
      harness: harness ?? undefined,
      model: model ?? undefined,
      tab,
      slice: slice && slice !== 'off' ? slice : undefined,
      ...overrides,
    }
    for (const [k, v] of Object.entries(merged)) {
      if (v) params.set(k, v)
    }
    const qs = params.toString()
    return qs ? `${basePath}?${qs}` : basePath
  }

  function handleFilterChange(next: string | undefined) {
    if (!next || next === 'all') {
      void goto(
        buildUrl({ mine: null, ownerType: null, executorType: null, harness: null, model: null }),
      )
    } else if (next === 'mine') {
      void goto(
        buildUrl({ mine: 'true', ownerType: null, executorType: null, harness: null, model: null }),
      )
    } else if (next === 'owner:user') {
      void goto(
        buildUrl({ mine: null, ownerType: 'user', executorType: null, harness: null, model: null }),
      )
    } else if (next === 'owner:team') {
      void goto(
        buildUrl({ mine: null, ownerType: 'team', executorType: null, harness: null, model: null }),
      )
    } else if (next.startsWith('harness:')) {
      const slug = next.slice('harness:'.length)
      void goto(
        buildUrl({ mine: null, ownerType: null, executorType: null, harness: slug, model: null }),
      )
    } else if (next.startsWith('model:')) {
      const name = next.slice('model:'.length)
      void goto(
        buildUrl({ mine: null, ownerType: null, executorType: null, harness: null, model: name }),
      )
    }
  }

  function handlePeriodSelect(selection: PeriodSelection) {
    let nextGranularity: 'week' | 'month' | 'year' = granularity
    if (selection.kind === 'month' || selection.kind === 'quarter') {
      nextGranularity = 'week'
    } else if (selection.kind === 'year') {
      nextGranularity = 'month'
    } else if (selection.kind === 'all') {
      const startYear = Number(selection.from.slice(0, 4))
      const endYear = Number(selection.to.slice(0, 4))
      nextGranularity = endYear - startYear >= 2 ? 'year' : 'month'
    }
    void goto(
      buildUrl({
        from: selection.from,
        to: selection.to,
        granularity: nextGranularity,
      }),
    )
  }
</script>

<div class="flex flex-wrap items-center gap-1.5">
  <Select
    items={allItems}
    value={[activeFilter]}
    size="sm"
    onValueChange={(d) => handleFilterChange(d.value[0])}
    class="w-auto min-w-0"
  >
    <SelectTrigger
      aria-label="Filter by owner, harness, or model"
      title="Filter by ownership (individual vs team), harness, or model"
      class={metricsStyles.selectTrigger}
    >
      {#if activeItem.kind === 'harness'}
        <CatalogBadgeIcon
          kind="harness"
          slug={activeItem.value.slice('harness:'.length)}
          size={14}
        />
      {:else if activeItem.kind === 'model'}
        <Cpu class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else if activeFilter === 'mine'}
        <User class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else if activeFilter === 'owner:user'}
        <UserCheck class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else if activeFilter === 'owner:team'}
        <Bot class="size-3 text-muted-foreground" aria-hidden="true" />
      {:else}
        <Users class="size-3 text-muted-foreground" aria-hidden="true" />
      {/if}
      <span class="max-w-36 truncate">{activeItem.label}</span>
      <SelectIndicator>
        <ChevronDown class="size-3 text-muted-foreground" aria-hidden="true" />
      </SelectIndicator>
    </SelectTrigger>
    <SelectContent class="min-w-44">
      <SelectItemGroup>
        <SelectItemGroupLabel
          class="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground"
        >
          Ownership
        </SelectItemGroupLabel>
        {#each ownershipItems as item (item.value)}
          <SelectItem {item}>
            <span class="inline-flex items-center gap-1.5">
              {#if item.value === 'mine'}
                <User class="size-3 text-muted-foreground" aria-hidden="true" />
              {:else if item.value === 'owner:user'}
                <UserCheck class="size-3 text-muted-foreground" aria-hidden="true" />
              {:else if item.value === 'owner:team'}
                <Bot class="size-3 text-muted-foreground" aria-hidden="true" />
              {:else}
                <Users class="size-3 text-muted-foreground" aria-hidden="true" />
              {/if}
              <SelectItemText>{item.label}</SelectItemText>
            </span>
            <SelectItemIndicator>
              <Check class="size-3" aria-hidden="true" />
            </SelectItemIndicator>
          </SelectItem>
        {/each}
      </SelectItemGroup>

      {#if harnessItems.length > 0}
        <SelectItemGroup class="mt-1 border-t border-border pt-1">
          <SelectItemGroupLabel
            class="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground"
          >
            Harnesses
          </SelectItemGroupLabel>
          {#each harnessItems as item (item.value)}
            <SelectItem {item}>
              <span class="inline-flex items-center gap-1.5">
                <CatalogBadgeIcon
                  kind="harness"
                  slug={item.value.slice('harness:'.length)}
                  size={14}
                />
                <SelectItemText>{item.label}</SelectItemText>
              </span>
              <SelectItemIndicator>
                <Check class="size-3" aria-hidden="true" />
              </SelectItemIndicator>
            </SelectItem>
          {/each}
        </SelectItemGroup>
      {/if}

      {#if modelItems.length > 0}
        <SelectItemGroup class="mt-1 border-t border-border pt-1">
          <SelectItemGroupLabel
            class="px-2 py-1 text-[10px] uppercase tracking-wider text-muted-foreground"
          >
            Models
          </SelectItemGroupLabel>
          {#each modelItems as item (item.value)}
            <SelectItem {item}>
              <span class="inline-flex items-center gap-1.5">
                <span
                  class="inline-block size-2 shrink-0 rounded-full"
                  style={`background: ${item.color}`}
                  aria-hidden="true"
                ></span>
                <Cpu class="size-3 text-muted-foreground" aria-hidden="true" />
                <SelectItemText>{item.label}</SelectItemText>
              </span>
              <SelectItemIndicator>
                <Check class="size-3" aria-hidden="true" />
              </SelectItemIndicator>
            </SelectItem>
          {/each}
        </SelectItemGroup>
      {/if}
    </SelectContent>
  </Select>

  <PeriodPicker
    {from}
    {to}
    minDate={orgCreatedAt?.slice(0, 10) ?? null}
    defaultKind="year"
    triggerClass={metricsStyles.selectTrigger}
    onSelect={handlePeriodSelect}
  />
</div>
