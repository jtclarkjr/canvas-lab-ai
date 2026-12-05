<script lang="ts">
  import { useCanvasChatStore } from '#lib/stores/chat/canvas-chat.svelte.js'
  import { useCanvasConferenceStoreOptional } from '#lib/stores/conference/index.svelte.js'
  import MobileCanvasChatWindow from '#lib/mobile/components/chat/MobileCanvasChatWindow.svelte'

  let {
    canvasId,
    userId
  }: {
    canvasId: string
    userId: string
  } = $props()

  const store = useCanvasChatStore()
  const conference = useCanvasConferenceStoreOptional()

  $effect(() => {
    conference?.setChatOpen(store.open)
  })
</script>

{#if store.hasOpened}
  <MobileCanvasChatWindow {canvasId} {userId} />
{/if}
