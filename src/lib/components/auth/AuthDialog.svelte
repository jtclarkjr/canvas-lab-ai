<script lang="ts">
  import AuthForm from '#lib/components/auth/AuthForm.svelte'
  import { Dialog as Modal } from '#lib/components/ui/index.js'
  import type { AuthConfig } from '#lib/server/types.js'

  let {
    open = $bindable(false),
    authConfig,
    redirectTo = '/'
  }: {
    open?: boolean
    authConfig: AuthConfig
    redirectTo?: string
  } = $props()
</script>

<Modal bind:open title="Welcome" eyebrow="" widthClass="max-w-md">
  <AuthForm
    {authConfig}
    {redirectTo}
    onSuccess={() => {
      open = false
    }}
  />
</Modal>
