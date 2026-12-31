import { resolve } from 'node:path'

// Constants -------------------------------------------------------------------
const SERVER_ENTRYPOINT = resolve(import.meta.dir, '../src/server.ts')
const OUT_DIR = resolve(import.meta.dir, '../build')

// API -------------------------------------------------------------------------
const result = await Bun.build({
  entrypoints: [SERVER_ENTRYPOINT],
  outdir: OUT_DIR,
  naming: 'server.js',
  target: 'bun',
  plugins: [
    {
      name: 'external-sveltekit-entry',
      setup(build) {
        build.onResolve({ filter: /^\.\/index\.js$/ }, (args) => {
          if (resolve(args.importer) === SERVER_ENTRYPOINT) {
            return { path: './index.js', external: true }
          }
          return undefined
        })
      },
    },
  ],
})

if (!result.success) {
  for (const log of result.logs) {
    console.error(log)
  }
  process.exit(1)
}
