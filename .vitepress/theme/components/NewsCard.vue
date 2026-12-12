<script setup lang="ts">
import TagChip from './TagChip.vue'
import ContributorChip from './ContributorChip.vue'

import { computed } from 'vue'

const props = defineProps<{ n: any }>()
const visibleTags = computed(() =>
  (props.n.tags || []).filter((x: string) => x && String(x).trim() && x !== 'already-on-hub'),
)

import { fmtDate } from '../utils'
</script>

<template>
  <div class="gtn-card">
    <a v-if="n.cover" :href="n.external || '/training-material' + n.url">
      <div class="gtn-card-cover">
        <img :src="n.cover" :alt="n.coverAlt || n.title" loading="lazy" />
      </div>
    </a>
    <div class="gtn-card-body">
      <h5 class="gtn-card-title">
        <a :href="n.external || '/training-material' + n.url">{{ n.title }}</a>
      </h5>
      <div v-if="n.authors?.length" class="gtn-news-authors">
        <ContributorChip v-for="id in n.authors" :key="id" :id="id" small />
      </div>
      <div v-if="n.date" class="gtn-card-date">{{ fmtDate(n.date) }}</div>
      <p v-if="!n.external && n.excerpt" class="gtn-card-text">{{ n.excerpt }}</p>
      <p v-else-if="n.external" class="gtn-card-text">This is an external post, please follow the link to read it.</p>
    </div>
    <div v-if="visibleTags.length" class="gtn-card-footer">
      <TagChip v-for="t in visibleTags" :key="t" :tag="t" />
    </div>
  </div>
</template>
