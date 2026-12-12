<script setup lang="ts">
import TagChip from './TagChip.vue'
import ContributorChip from './ContributorChip.vue'

defineProps<{ n: any }>()

import { fmtDate } from '../utils'
</script>

<template>
  <div class="gtn-card">
    <a :href="n.external || '/training-material' + n.url">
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
      <div class="gtn-card-date">{{ fmtDate(n.date) }}</div>
      <p v-if="!n.external && n.excerpt" class="gtn-card-text">{{ n.excerpt }}</p>
      <p v-else-if="n.external" class="gtn-card-text">This is an external post, please follow the link to read it.</p>
    </div>
    <div class="gtn-card-footer">
      <TagChip v-for="t in (n.tags || []).filter((x: string) => x !== 'already-on-hub')" :key="t" :tag="t" />
    </div>
  </div>
</template>
