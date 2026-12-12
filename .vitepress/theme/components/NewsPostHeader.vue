<script setup lang="ts">
import { computed } from 'vue'
import { useData } from 'vitepress'
import ContributorChip from './ContributorChip.vue'
import TagChip from './TagChip.vue'

const { frontmatter, page } = useData()
const fm = computed(() => frontmatter.value as Record<string, any>)
const cover = computed(() => {
  if (!fm.value.cover) return ''
  const c = String(fm.value.cover)
  return /^https?:\/\//.test(c) ? c : '/training-material/' + c.replace(/^\//, '')
})
const dateLabel = computed(() => {
  const m = page.value.relativePath.replace(/\\/g, '/').match(/(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return ''
  return new Date(`${m[1]}-${m[2]}-${m[3]}T00:00:00`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
})
const authors = computed(() =>
  (Array.isArray(fm.value.contributions?.authorship) ? fm.value.contributions.authorship : [])
    .map((id: any) => String(typeof id === 'object' ? id?.userid ?? id?.id ?? '' : id).trim())
    .filter(Boolean),
)
const tagList = computed(() =>
  (Array.isArray(fm.value.tags) ? fm.value.tags : [])
    .map((t: any) => String(t ?? ''))
    .filter((t: string) => t.trim()),
)
</script>

<template>
  <div class="gtn-news-header vp-doc">
    <h1>{{ fm.title }}</h1>
    <img v-if="cover" class="gtn-news-cover" :src="cover" :alt="fm.coveralt || fm.title" />
    <p v-if="authors.length || dateLabel" class="gtn-news-meta">
      <ContributorChip v-for="id in authors" :key="id" :id="id" small />
      <span v-if="dateLabel" class="gtn-list-date">{{ dateLabel }}</span>
    </p>
    <p v-if="tagList.length" class="gtn-news-tags">
      <TagChip v-for="t in tagList" :key="t" :tag="t" />
    </p>
  </div>
</template>
