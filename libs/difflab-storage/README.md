# difflab-storage

Artifact storage library with cleanly separated `localStore` (local `$DIFFLAB_HOME/workspaces/` reader) and `remoteStore` (S3/GCS object storage) APIs.

## Usage

```ts
import { localStore } from 'difflab-storage/local'
import { remoteStore } from 'difflab-storage/remote'

// Local filesystem workspace artifacts (zero cloud SDK imports)
const local = localStore.open('/path/to/.difflab/workspaces')
const items = await local.listArtifacts('MAIN')

// Remote S3 / GCS object storage (cloud / self-hosted)
const remote = await remoteStore.open(config.storage)
const key = remoteStore.buildKey({
  owner: { kind: 'org', organizationId: org.id },
  workspaceId: workspace.id,
  repoSlug: 'github.com--org--repo',
  kind: 'plan',
  slug: '261214-feature',
  relativePath: 'PLAN.md',
})
```

See [docs/architecture/difflab-storage/index.md](../../docs/architecture/difflab-storage/index.md) for architecture details.
