import type { NuxtDevtoolsClientHooks } from '@nuxt/devtools-kit/types'
import type { DevToolsRpcClient } from '@vitejs/devtools-kit/client'
import type { Hookable } from 'hookable'

// Matches RPC_NAMESPACE in src/rpc-namespace.ts. Kept local so this runtime
// helper stays inside the runtime directory copied to dist.
const OPEN_IN_EDITOR_RPC = 'nuxt:devtools:openInEditor'

/**
 * Register the host-side handler for the component inspector's Open button.
 *
 * The handler must live in the host client: the Nuxt DevTools UI iframe is
 * lazy-loaded when its dock is first opened, so hooking `host:inspector:click`
 * from the iframe leaves the event unhandled after a refresh.
 */
export function registerInspectorOpenHandler(
  hooks: Hookable<NuxtDevtoolsClientHooks>,
  getRpc: () => DevToolsRpcClient | undefined,
) {
  hooks.hook('host:inspector:click', async (path) => {
    const rpc = getRpc()
    if (!rpc)
      return
    try {
      await rpc.call(OPEN_IN_EDITOR_RPC as any, path)
    }
    catch (error) {
      console.error('[nuxt-devtools] Failed to open in editor', error)
    }
  })
}
