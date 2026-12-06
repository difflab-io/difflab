import { sveltekit } from '@sveltejs/kit/vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'

const optionalPeerStub: Plugin = {
  name: 'stub-optional-manim-web',
  resolveId(id) {
    if (id === 'manim-web') return '\0manim-web-stub'
    return null
  },
  load(id) {
    if (id === '\0manim-web-stub') return 'export default {}'
    return null
  },
}

export default defineConfig({
  plugins: [optionalPeerStub, tailwindcss(), sveltekit()],
  optimizeDeps: {
    exclude: ['@cloudvoyant/helical-svelte', '@difflab/ui', 'manim-web'],
  },
  build: {
    rolldownOptions: {
      external: ['manim-web'],
    },
  },
  ssr: {
    external: ['bun:sqlite', 'kysely-bun-worker', 'kysely-bun-worker/normal'],
  },
})
