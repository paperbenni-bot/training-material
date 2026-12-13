<script setup lang="ts">
import { computed } from 'vue'
import { useData } from 'vitepress'
import ContributorChip from './ContributorChip.vue'
import TagChip from './TagChip.vue'

const { frontmatter, page } = useData()
const fm = computed(() => frontmatter.value as Record<string, any>)
// Cover fallback mirrors _layouts/news.html: tag-based stock images,
// else the GTN logo.
const cover = computed(() => {
  const tags = Array.isArray(fm.value.tags) ? fm.value.tags.map(String) : []
  const c = fm.value.cover
    ? String(fm.value.cover)
    : tags.includes('cofest')
      ? '/assets/images/cofest.png'
      : tags.includes('galaxy')
        ? '/assets/images/GalaxyNews.png'
        : tags.includes('gat')
          ? '/assets/images/gat.png'
          : '/assets/images/GTNLogo1000.png'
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
const authors = computed(() => {
  const list = fm.value.contributions?.authorship || fm.value.contributors || []
  return (Array.isArray(list) ? list : [list])
    .map((id: any) => String(typeof id === 'object' ? id?.userid ?? id?.id ?? '' : id).trim())
    .filter(Boolean)
})
const tagList = computed(() =>
  (Array.isArray(fm.value.tags) ? fm.value.tags : [])
    .map((t: any) => String(t ?? ''))
    .filter((t: string) => t.trim() && t !== 'already-on-hub'),
)
</script>

<template>
  <div class="gtn-news-header vp-doc">
    <h1>{{ fm.title }}</h1>
    <img v-if="cover" class="gtn-news-cover" :src="cover" :alt="fm.coveralt || fm.title" />
    <p v-if="authors.length || dateLabel || fm.short_id" class="gtn-news-meta">
      <ContributorChip v-for="id in authors" :key="id" :id="id" small />
      <span v-if="dateLabel" class="gtn-list-date">Posted on: {{ dateLabel }}</span>
      <span v-if="fm.short_id">
        <i class="fa-solid fa-fingerprint" aria-hidden="true"></i>
        <abbr title="Persistent URL">PURL</abbr>:
        <a :href="`https://gxy.io/GTN:${fm.short_id}`">https://gxy.io/GTN:{{ fm.short_id }}</a>
      </span>
    </p>
    <p v-if="tagList.length" class="gtn-news-tags">
      <TagChip v-for="t in tagList" :key="t" :tag="t" />
    </p>
    <p v-if="fm.link || fm.tutorial">
      <a v-if="fm.link" class="gtn-btn" :href="fm.link" target="_blank" rel="noopener">Full Story</a>
      <a v-if="fm.tutorial" class="gtn-btn gtn-btn-alt" :href="`/training-material/${String(fm.tutorial).replace(/^\//, '')}`">View Material</a>
    </p>
  </div>
</template>
