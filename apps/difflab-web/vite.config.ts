import { sveltekit } from '@sveltejs/kit/vite'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [tailwindcss(), sveltekit()],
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
