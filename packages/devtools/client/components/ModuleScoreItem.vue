<script setup lang="ts">
import type { VersionScoreSlim } from '~/composables/state-module-scores'
import { computed, ref, watch } from 'vue'
import { fetchModuleScore, formatAge, getAgeColor, getCachedModuleScore, statusColors } from '~/composables/state-module-scores'

const props = defineProps<{
  npm: string
  version?: string
}>()

const versionScore = ref<VersionScoreSlim | null>(null)

// Fetch version-specific score (installed modules use their version, others use "latest")
watch(
  () => [props.npm, props.version || 'latest'] as const,
  async ([npm, version], _old, onCleanup) => {
    const cached = getCachedModuleScore(npm, version)
    if (cached !== undefined) {
      versionScore.value = cached
      return
    }

    versionScore.value = null
    const controller = new AbortController()
    onCleanup(() => controller.abort())

    const result = await fetchModuleScore(npm, version, controller.signal)
    if (!controller.signal.aborted)
      versionScore.value = result
  },
  { immediate: true },
)

const color = computed(() => versionScore.value ? statusColors[versionScore.value.status] : undefined)

const showUpgrade = computed(() =>
  versionScore.value?.recommendation === 'upgrade'
  && !versionScore.value?.isLatest
  && versionScore.value?.latestScore != null,
)
</script>

<template>
  <div v-if="versionScore" flex="~ gap-2 items-center">
    <VDropdown :triggers="['hover']" :delay="{ show: 300, hide: 100 }">
      <a
        flex="~ gap-2 items-center"
        :href="`https://nuxt.care/?search=npm:${encodeURIComponent(npm)}`"
        target="_blank"
        rel="noopener"
        hover="op100"
        @click.stop
      >
        <span i-carbon-health-cross flex-none text-lg op50 />
        <span text-sm op50>Health</span>
        <span text-sm font-medium :style="{ color }">{{ versionScore.score }}/100</span>
        <span rounded-full px1.5 py0.5 text-xs capitalize :style="{ backgroundColor: `${color}20`, color }">
          {{ versionScore.status }}
        </span>
      </a>
      <template #popper>
        <div min-w-48 p2 text-sm>
          <div mb2 font-medium>
            v{{ versionScore.version }}
          </div>
          <div flex="~ col gap-1" text-xs>
            <div flex="~ justify-between">
              <span op50>Vulnerabilities</span>
              <span :class="versionScore.vulnCount > 0 ? 'text-red-500' : 'text-green-500'">
                {{ versionScore.vulnCount }}
              </span>
            </div>
            <div flex="~ justify-between items-center">
              <span op50>Tests</span>
              <span v-if="versionScore.hasTests" i-carbon-checkmark-filled text-green-500 />
              <span v-else i-carbon-close-filled text-red-400 />
            </div>
            <div flex="~ justify-between items-center">
              <span op50>TypeScript</span>
              <span v-if="versionScore.hasTypes" i-carbon-checkmark-filled text-green-500 />
              <span v-else i-carbon-close-filled text-red-400 />
            </div>
            <div flex="~ justify-between items-center">
              <span op50>CI</span>
              <span v-if="versionScore.ciPassing === true" i-carbon-checkmark-filled text-green-500 />
              <span v-else-if="versionScore.ciPassing === false" i-carbon-close-filled text-red-400 />
              <span v-else i-carbon-help op30 />
            </div>
            <div flex="~ justify-between">
              <span op50>Published</span>
              <span :class="getAgeColor(versionScore.daysSincePublish)">{{ formatAge(versionScore.daysSincePublish) }}</span>
            </div>
            <div v-if="versionScore.deprecated" mt1 flex="~ gap-1 items-center" text-red-500>
              <span i-carbon-warning-alt />
              <span>Deprecated</span>
            </div>
          </div>
          <div mt2 border-t="~ base" pt2 text-xs op50>
            Click to view on nuxt.care
          </div>
        </div>
      </template>
    </VDropdown>

    <template v-if="showUpgrade">
      <span i-carbon-arrow-right flex-none op30 />
      <span text-xs op50>v{{ versionScore.latestVersion }}</span>
      <span
        text-xs font-medium
        :style="{ color: versionScore.latestStatus ? statusColors[versionScore.latestStatus] : undefined }"
      >({{ versionScore.latestScore }})</span>
    </template>
  </div>
</template>
