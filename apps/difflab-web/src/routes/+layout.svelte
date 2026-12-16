<script lang="ts">
  import { browser } from '$app/environment'
  import { themeService, useTheme } from '@cloudvoyant/helical-svelte'
  import '../app.css'

  const THEME_MODE_STORAGE_KEY = 'difflab-theme-mode'

  function readStoredMode(): 'light' | 'dark' | 'system' {
    if (!browser) return 'system'
    try {
      const stored = window.localStorage.getItem(THEME_MODE_STORAGE_KEY)
      if (stored === 'light' || stored === 'dark' || stored === 'system') return stored
    } catch {
      // ignore storage errors
    }
    return 'system'
  }

  let { children } = $props()

  if (browser) {
    useTheme({
      defaultTheme: 'helical-ui',
      defaultMode: readStoredMode(),
    })
  }

  $effect(() => {
    return themeService.onModeChange((mode) => {
      try {
        window.localStorage.setItem(THEME_MODE_STORAGE_KEY, mode)
      } catch {
        // ignore storage errors
      }
    })
  })
</script>

{@render children()}
