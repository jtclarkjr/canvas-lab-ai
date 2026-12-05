<script lang="ts">
  import { onMount } from 'svelte'
  import SettingsDialog from '../SettingsDialog.svelte'
  import { settingsDialog } from '#lib/stores/shared/settings-dialog.svelte.js'

  let {
    activeTab = 'general'
  }: {
    activeTab?: 'general' | 'ai-usage'
  } = $props()

  onMount(() => {
    settingsDialog.open(activeTab)
    return () => settingsDialog.close()
  })
</script>

<SettingsDialog />
