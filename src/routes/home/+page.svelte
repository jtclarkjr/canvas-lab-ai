<script lang="ts">
  import CanvasHome from '#lib/components/canvas/home/CanvasHome.svelte'
  import type { PageData } from './$types'

  let { data }: { data: PageData } = $props()
</script>

<CanvasHome
  initialCanvases={data.canvasList.items}
  initialError={data.canvasList.error}
  user={data.user}
/>
