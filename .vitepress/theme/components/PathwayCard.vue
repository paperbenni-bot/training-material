<script setup lang="ts">
import TagChip from './TagChip.vue'

import { computed } from 'vue'

const props = defineProps<{ pathway: any }>()
const visibleTags = computed(() =>
  (props.pathway.tags || []).filter((x: string) => x && String(x).trim()),
)
</script>

<template>
  <a class="gtn-card" :href="`/training-material/learning-pathways/${pathway.name}.html`">
    <div v-if="pathway.cover" class="gtn-card-cover">
      <img :src="pathway.cover" :alt="pathway.coverAlt || pathway.title" loading="lazy" />
    </div>
    <div class="gtn-card-body">
      <h5 class="gtn-card-title">{{ pathway.title }}</h5>
      <p v-if="pathway.description" class="gtn-card-text">{{ pathway.description }}</p>
    </div>
    <div v-if="pathway.draft || visibleTags.length" class="gtn-card-footer">
      <span v-if="pathway.draft" class="gtn-tag" style="background-color: var(--vp-c-divider)">Draft</span>
      <TagChip v-for="t in visibleTags" :key="t" :tag="t" />
    </div>
  </a>
</template>
