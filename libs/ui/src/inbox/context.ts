import { getContext, setContext } from 'svelte'

// Constants -------------------------------------------------------------------
const INBOX_CONTEXT_KEY = Symbol('difflab-inbox-context')

// Types -----------------------------------------------------------------------
/** Reactive list-pane state shared from `Inbox` to its nested `InboxDetail` outlet. */
export type InboxContext = {
  readonly listOpen: boolean
  readonly toggleList: () => void
}

// API -------------------------------------------------------------------------
/** Provides `Inbox` list-pane controls to nested detail views. */
export function setInboxContext(context: InboxContext): void {
  setContext(INBOX_CONTEXT_KEY, context)
}

/** Reads `Inbox` list-pane controls from an ancestor `Inbox`, if present. */
export function getInboxContext(): InboxContext | null {
  return getContext<InboxContext | undefined>(INBOX_CONTEXT_KEY) ?? null
}
