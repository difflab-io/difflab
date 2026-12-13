<script lang="ts">
  import {
    BookOpen,
    Box,
    Code,
    Compass,
    Cpu,
    Database,
    Globe,
    Layers,
    Package,
    Rocket,
    Server,
    Shield,
    Sparkles,
    Terminal,
    Wrench,
    Zap,
  } from 'lucide-svelte'
  import {
    resolveWorkspaceColorHex,
    resolveWorkspaceIconId,
    type WorkspaceIconId,
  } from './constants.js'

  const ICON_COMPONENTS = {
    box: Box,
    package: Package,
    layers: Layers,
    code: Code,
    terminal: Terminal,
    cpu: Cpu,
    database: Database,
    globe: Globe,
    rocket: Rocket,
    server: Server,
    shield: Shield,
    sparkles: Sparkles,
    wrench: Wrench,
    zap: Zap,
    book: BookOpen,
    compass: Compass,
  } satisfies Record<WorkspaceIconId, typeof Box>

  let {
    icon = null,
    color = null,
    size = 14,
    class: className = '',
  }: {
    icon?: string | null
    color?: string | null
    size?: number
    class?: string
  } = $props()

  const iconId = $derived(resolveWorkspaceIconId(icon))
  const colorHex = $derived(resolveWorkspaceColorHex(color))
  const Icon = $derived(ICON_COMPONENTS[iconId])
</script>

<span
  class="inline-flex shrink-0 items-center justify-center {colorHex
    ? ''
    : 'text-muted-foreground'} {className}"
  style:color={colorHex ?? undefined}
  data-workspace-icon={iconId}
  data-workspace-color={color ?? 'default'}
  aria-hidden="true"
>
  <Icon {size} strokeWidth={1.65} />
</span>
