// API -------------------------------------------------------------------------
export { default as ArtifactDetail } from './ArtifactDetail.svelte'
export { default as ArtifactInboxLayout } from './ArtifactInboxLayout.svelte'
export { artifactSortKey, formatArtifactDate, parseSlugDateIso } from './date.js'
export { artifactViewStyles } from './styles.js'
export type {
  ArtifactDetailProps,
  ArtifactInboxLayoutProps,
  UiArtifactFile,
  UiArtifactItem,
  UiMarkdownBlock,
} from './types.js'
