# Workspace Settings

## Overview

`WorkspaceSettingsDialog` lets users edit a workspace's display name, icon, and accent color from workspace views without leaving the active route.

## Design

### Layout

```text
+------------------------------------------+
| Workspace settings                   [x] |
|------------------------------------------|
| Name:  [ Workspace Name Input          ] |
| Icon:  [ 16-icon ToggleGroup grid      ] |
| Color: [ 9-color ToggleGroup swatches  ] |
| [Error Notice (when save fails)]         |
|------------------------------------------|
|                        [Cancel]   [Save] |
+------------------------------------------+
```

### Behavior

- **Default:** Initializes form fields from `initialName`, `initialIcon`, and `initialColor` whenever `open` transitions to `true`.
- **Interaction:** Users edit the workspace name and pick an icon/color from `@difflab/ui`'s `WORKSPACE_ICONS` and `WORKSPACE_COLORS`; submitting invokes `onSave(patch)`.
- **Loading, empty, and error:** Disables submission while `onSave` is pending and displays an inline Helical `Notice` if the promise rejects.
- **Accessibility:** Uses Helical `Dialog`, labeled `Field`/`FieldLabel`, and keyboard-navigable `ToggleGroup` controls with dismiss support.

## Implementation

### Public API

Exported from `src/lib/components/workspace-settings/index.ts`:

| Export | Props |
| :-- | :-- |
| `WorkspaceSettingsDialog` | `{ open: boolean, workspaceKey: string, initialName: string, initialIcon?: string \| null, initialColor?: string \| null, onClose: () => void, onSave: (patch: { name: string; icon: string \| null; color: string \| null }) => Promise<void> }` |

- **View Models:** Consumes `WORKSPACE_ICONS`, `WORKSPACE_COLORS`, `WorkspaceIcon`, `resolveWorkspaceColorHex`, and `resolveWorkspaceIconId` from `@difflab/ui`.

### State and Data Flow

Form state (`name`, `icon`, `color`, `submitting`, `error`) is local to the dialog and resets on open. Persistence is owned by the caller via the injected `onSave` callback (typically calling `PATCH /api/workspaces/:key`).

### Styling and Responsiveness

Composed from Helical UI `Dialog`, `Field`, `Input`, `ToggleGroup`, `Notice`, and `Button` tokens.

### Maintainer Notes

- Keeps API transport out of the dialog component so both local and cloud workspace routes can share one appearance editor.
