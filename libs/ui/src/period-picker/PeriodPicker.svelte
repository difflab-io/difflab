<script lang="ts">
  import {
    Popover,
    PopoverContent,
    PopoverTrigger,
    Tabs,
    TabsContent,
    TabsList,
    TabsTrigger,
  } from '@cloudvoyant/helical-svelte'
  import { Calendar, Check, ChevronDown } from 'lucide-svelte'
  import { buildPeriodOptions, detectPeriodSelection } from './periods.js'
  import { periodPickerStyles } from './styles.js'
  import type { PeriodKind, PeriodOption, PeriodPickerProps } from './types.js'

  let {
    from,
    to,
    minDate = null,
    maxDate = null,
    defaultKind = 'year',
    onSelect,
    class: className = '',
    triggerClass = '',
    ariaLabel = 'Select reporting period',
  }: PeriodPickerProps = $props()

  const PERIOD_TABS: ReadonlyArray<{ value: PeriodKind; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'year', label: 'Year' },
    { value: 'quarter', label: 'Quarter' },
    { value: 'month', label: 'Month' },
  ]

  let open = $state(false)
  let activeTab = $state<PeriodKind>('year')

  const todayIso = $derived(maxDate?.slice(0, 10) || new Date().toISOString().slice(0, 10))
  const effectiveMinDate = $derived(minDate?.slice(0, 10) || `${todayIso.slice(0, 4)}-01-01`)

  const currentSelection = $derived(
    detectPeriodSelection(from, to, effectiveMinDate, todayIso, defaultKind),
  )

  const optionsByKind = $derived<Record<PeriodKind, PeriodOption[]>>({
    all: buildPeriodOptions('all', effectiveMinDate, todayIso),
    year: buildPeriodOptions('year', effectiveMinDate, todayIso),
    quarter: buildPeriodOptions('quarter', effectiveMinDate, todayIso),
    month: buildPeriodOptions('month', effectiveMinDate, todayIso),
  })

  $effect(() => {
    if (open) {
      activeTab = currentSelection.kind
    }
  })

  function handlePick(option: PeriodOption) {
    open = false
    onSelect(option)
  }
</script>

<div class={className}>
  <Popover
    {open}
    onOpenChange={(details) => {
      open = details.open
    }}
    positioning={{ placement: 'bottom-end', gutter: 4 }}
  >
    <PopoverTrigger
      aria-label={ariaLabel}
      title="Select period (All time, Year, Quarter, or Month)"
      class={triggerClass
        ? `${periodPickerStyles.trigger} ${triggerClass}`
        : periodPickerStyles.trigger}
    >
      <Calendar class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span class="whitespace-nowrap">{currentSelection.label}</span>
      <ChevronDown class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
    </PopoverTrigger>

    <PopoverContent class={periodPickerStyles.popover}>
      <Tabs
        value={activeTab}
        onValueChange={(details) => {
          const next = details.value as PeriodKind
          if (next === 'all' || next === 'year' || next === 'quarter' || next === 'month') {
            activeTab = next
          }
        }}
        class="gap-0"
        lazyMount={false}
        unmountOnExit={false}
      >
        <div class={periodPickerStyles.tabsHeader}>
          <div class={periodPickerStyles.tabsTrack}>
            <TabsList class={periodPickerStyles.tabsList}>
              {#each PERIOD_TABS as tab (tab.value)}
                <TabsTrigger value={tab.value} class={periodPickerStyles.tabTrigger}>
                  {tab.label}
                </TabsTrigger>
              {/each}
            </TabsList>
          </div>
        </div>

        {#each PERIOD_TABS as tab (tab.value)}
          <TabsContent value={tab.value} class={periodPickerStyles.listWrap}>
            {#each optionsByKind[tab.value] as opt (opt.id)}
              {@const isSelected = currentSelection.id === opt.id}
              <button
                type="button"
                class={isSelected ? periodPickerStyles.optionActive : periodPickerStyles.option}
                onclick={() => handlePick(opt)}
              >
                <span class="flex min-w-0 flex-col">
                  <span class="truncate">{opt.label}</span>
                  <span class={periodPickerStyles.optionHint}>{opt.hint}</span>
                </span>
                {#if isSelected}
                  <Check class="size-3 shrink-0 text-foreground" aria-hidden="true" />
                {/if}
              </button>
            {/each}
          </TabsContent>
        {/each}
      </Tabs>
    </PopoverContent>
  </Popover>
</div>
