import type { TimelineServerState } from '@nuxt/devtools/types'
import { defineNuxtPlugin, useState } from '#imports'

export default defineNuxtPlugin({
  name: 'nuxt/devtools:server',
  setup() {
    // record ssr start time
    const state = useState<TimelineServerState>('__nuxt_devtools__', () => ({}))
    state.value = {
      timeSsrStart: Date.now(),
    }
  },
})
