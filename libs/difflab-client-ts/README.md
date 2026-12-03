# difflab-client-ts

Private lightweight TypeScript HTTP JSON client wrapping `openapi-fetch` over OpenAPI 3.1 types generated from `apps/difflab-web` `/api/*` routes.

```ts
import { createDifflabClient } from 'difflab-client-ts'

const client = createDifflabClient({
  mode: 'remote',
  apiUrl: 'https://app.difflab.io',
  token: process.env.DIFFLAB_API_TOKEN,
  workspaceId: process.env.DIFFLAB_WORKSPACE,
  clientVersion: '0.16.0',
})

const { projects } = client.unwrap(await client.raw.GET('/api/projects'))
```

Regenerate `src/gen/openapi.d.ts` after changing `/api/*` schemas in `apps/difflab-web`:

```sh
mise run //apps/difflab-web:codegen
```
