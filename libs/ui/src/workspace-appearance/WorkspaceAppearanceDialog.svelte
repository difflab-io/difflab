<script lang="ts">
  import {
    Button,
    Dialog,
    DialogBackdrop,
    DialogContent,
    DialogDismiss,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Field,
    FieldLabel,
    Input,
    Notice,
    ToggleGroup,
    ToggleGroupItem,
  } from '@cloudvoyant/helical-svelte'
  import {
    WORKSPACE_COLORS,
    WORKSPACE_ICONS,
    resolveWorkspaceColorHex,
    resolveWorkspaceIconId,
  } from './constants.js'
  import WorkspaceIcon from './WorkspaceIcon.svelte'

  let {
    open,
    workspaceKey,
    initialName,
    initialIcon = null,
    initialColor = null,
    onClose,
    onSave,
  }: {
    open: boolean
    workspaceKey: string
    initialName: string
    initialIcon?: string | null
    initialColor?: string | null
    onClose: () => void
    onSave: (patch: { name: string; icon: string | null; color: string | null }) => Promise<void>
  } = $props()

  let name = $state('')
  let icon = $state('box')
  let color = $state('default')
  let submitting = $state(false)
  let error = $state<string | null>(null)

  $effect(() => {
    if (open) {
      name = initialName
      icon = resolveWorkspaceIconId(initialIcon)
      color = initialColor ?? 'default'
      error = null
      submitting = false
    }
  })

  const previewHex = $derived(resolveWorkspaceColorHex(color))

  async function handleSubmit(event: SubmitEvent) {
    event.preventDefault()
    const trimmed = name.trim()
    if (!trimmed) {
      error = 'Workspace name is required'
      return
    }
    submitting = true
    error = null
    try {
      await onSave({
        name: trimmed,
        icon: icon === 'box' ? null : icon,
        color: color === 'default' ? null : color,
      })
      onClose()
    } catch (err) {
      error = err instanceof Error ? err.message : 'Failed to update workspace'
    } finally {
      submitting = false
    }
  }
</script>

{#if open}
  <Dialog
    open={true}
    onOpenChange={({ open: nextOpen }) => {
      if (!nextOpen) onClose()
    }}
  >
    <DialogBackdrop />
    <DialogContent class="max-w-md">
      <DialogHeader>
        <DialogTitle>Edit Workspace ({workspaceKey})</DialogTitle>
      </DialogHeader>
      <form class="flex flex-col gap-3" onsubmit={handleSubmit}>
        <Field>
          <FieldLabel>Name</FieldLabel>
          <Input
            size="sm"
            type="text"
            aria-label="Workspace name"
            value={name}
            oninput={(event) => {
              name = event.currentTarget.value
              error = null
            }}
          />
        </Field>

        <Field>
          <FieldLabel>Color</FieldLabel>
          <ToggleGroup
            value={[color]}
            multiple={false}
            aria-label="Workspace color"
            class="flex flex-wrap items-center gap-1.5"
            onValueChange={({ value: next }) => {
              if (next[0]) color = next[0]
            }}
          >
            {#each WORKSPACE_COLORS as swatch (swatch.value)}
              <ToggleGroupItem
                value={swatch.value}
                variant="outline"
                size="sm"
                aria-label={`Color ${swatch.label}`}
                title={swatch.label}
                class="size-6 rounded-full p-0 {color === swatch.value
                  ? 'ring-2 ring-ring ring-offset-2 ring-offset-background'
                  : ''}"
              >
                <span
                  class="block size-4 rounded-full {!swatch.hex ? 'bg-muted-foreground/70' : ''}"
                  style={swatch.hex ? `background-color: ${swatch.hex}` : undefined}
                ></span>
              </ToggleGroupItem>
            {/each}
          </ToggleGroup>
        </Field>

        <Field>
          <FieldLabel>Icon</FieldLabel>
          <ToggleGroup
            value={[icon]}
            multiple={false}
            aria-label="Workspace icon"
            class="grid grid-cols-8 gap-1"
            onValueChange={({ value: next }) => {
              if (next[0]) icon = next[0]
            }}
          >
            {#each WORKSPACE_ICONS as item (item.id)}
              <ToggleGroupItem
                value={item.id}
                variant="outline"
                size="sm"
                aria-label={`Icon ${item.label}`}
                title={item.label}
                style={icon === item.id && previewHex ? `color: ${previewHex}` : undefined}
                class="size-7 p-0"
              >
                <WorkspaceIcon icon={item.id} color={icon === item.id ? color : null} size={14} />
              </ToggleGroupItem>
            {/each}
          </ToggleGroup>
        </Field>

        {#if error}
          <Notice variant="error" class="text-xs">{error}</Notice>
        {/if}

        <DialogFooter>
          <Button type="button" variant="text" size="sm" disabled={submitting} onclick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="outline" size="sm" disabled={submitting}>Save</Button>
        </DialogFooter>
      </form>
      <DialogDismiss>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="size-4"
          aria-hidden="true"
        >
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      </DialogDismiss>
    </DialogContent>
  </Dialog>
{/if}
