<script setup lang="ts">
import type { VfsFile } from '~/../src/types'
import Fuse from 'fuse.js'
import { computed, ref, watchEffect } from 'vue'
import { definePageMeta } from '#imports'
import { rpc } from '~/composables/rpc'
import { useVirtualFiles } from '~/composables/state'
import { useCurrentVirtualFile } from '~/composables/state-routes'

definePageMeta({
  icon: 'i-carbon-border-none',
  title: 'Virtual Files',
  layout: 'full',
  category: 'advanced',
})

const searchString = ref('')

const data = useVirtualFiles()

const fileId = useCurrentVirtualFile()
const current = ref<VfsFile>()

watchEffect((onCleanup) => {
  const id = fileId.value
  if (!id) {
    current.value = undefined
    return
  }
  // Re-fetch active file content when the virtual file list refreshes
  void data.value
  let stale = false
  onCleanup(() => {
    stale = true
  })
  rpc.getVirtualFile(id)
    .then((file) => {
      if (!stale)
        current.value = file
    })
    .catch(() => {
      // Do not keep showing the previous file when this one fails to load
      if (!stale)
        current.value = undefined
    })
})

function toShortPath(path: string) {
  if (!data.value?.rootDir)
    return path
  return path.startsWith(data.value.rootDir)
    ? path.slice(data.value.rootDir.length)
    : path
}

const files = computed(() => {
  if (!data.value)
    return []
  return data.value
    .entries
    .filter(i => !i.id.startsWith(`${data.value?.rootDir || ''}/.nuxt/`))
    .sort((a, b) => a.id.localeCompare(b.id))
})

const fuse = computed(() => new Fuse(files.value, {
  keys: [
    'id',
    'path',
  ],
}))

const filteredFiles = computed(() => {
  if (!searchString.value)
    return files.value
  return fuse.value.search(searchString.value).map(i => i.item)
})
</script>

<template>
  <NSplitPane class="virtual-files" storage-key="tab-virtual-files">
    <template #left>
      <NNavbar
        v-model:search="searchString"
        no-padding p3
      />
      <template
        v-for="f of filteredFiles" :key="f.id"
      >
        <button
          block w-full select-none truncate px2 py1 text-start text-sm font-mono
          :class="f.id === current?.id ? 'text-primary n-bg-active' : 'text-secondary hover:n-bg-hover'"
          @click="fileId = f.id"
        >
          {{ toShortPath(f.id) }}
        </button>
        <div x-divider />
      </template>
    </template>

    <template #right>
      <div v-if="current" h-full of-hidden flex="~ col">
        <div border="b base" flex-none px4 py2 text-sm op75>
          <code>{{ current.id }}</code>
        </div>
        <NCodeBlock h-full of-auto text-sm :code="current.content" lang="typescript" />
      </div>
      <NPanelGrids v-else>
        <NCard px6 py2>
          <span op75>Select a file to start</span>
        </NCard>
      </NPanelGrids>
    </template>
  </NSplitPane>

  <HelpFab>
    <DocsVirtualFiles />
  </HelpFab>
</template>

<style>
.virtual-files .shiki {
  padding: 10px;
  background: none !important;
}
</style>
