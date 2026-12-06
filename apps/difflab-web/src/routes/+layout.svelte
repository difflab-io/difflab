<script lang="ts">
  import { useTheme } from '@cloudvoyant/helical-svelte'
  import '../app.css'

  let { children } = $props()

  useTheme({ defaultTheme: 'helical-ui', defaultMode: 'system' })
</script>

{@render children()}
