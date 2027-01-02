import type { NuxtDevtoolsClientHooks } from '@nuxt/devtools-kit/types'
import { createHooks } from 'hookable'
import { describe, expect, it, vi } from 'vitest'
import { registerInspectorOpenHandler } from '../src/runtime/shared/inspector'

describe('registerInspectorOpenHandler', () => {
  it('opens the editor without waiting for the DevTools UI iframe', async () => {
    const hooks = createHooks<NuxtDevtoolsClientHooks>()
    const call = vi.fn(async () => true)

    registerInspectorOpenHandler(hooks, () => ({ call }) as any)

    await hooks.callHook('host:inspector:click', 'app/components/Foo.vue')

    expect(call).toHaveBeenCalledWith('nuxt:devtools:openInEditor', 'app/components/Foo.vue')
  })

  it('keeps notifying other host:inspector:click listeners', async () => {
    const hooks = createHooks<NuxtDevtoolsClientHooks>()
    const call = vi.fn(async () => true)
    const listener = vi.fn()

    hooks.hook('host:inspector:click', listener)
    registerInspectorOpenHandler(hooks, () => ({ call }) as any)

    await hooks.callHook('host:inspector:click', 'app/components/Foo.vue')

    expect(listener).toHaveBeenCalledWith('app/components/Foo.vue')
    expect(call).toHaveBeenCalledWith('nuxt:devtools:openInEditor', 'app/components/Foo.vue')
  })
})
