<script setup lang="ts">
import { computed } from 'vue'
import { useData } from 'vitepress'
import ContributorChip from './ContributorChip.vue'

const { frontmatter, page } = useData()
const fm = computed(() => frontmatter.value as Record<string, any>)
const rel = computed(() => page.value.relativePath.replace(/\\/g, '/'))
const crumbs = computed(() => {
  const out: { label: string; href: string }[] = [{ label: 'All FAQs', href: '/training-material/faqs/' }]
  const path = rel.value
  if (path.startsWith('faqs/gtn/')) out.push({ label: 'GTN FAQs', href: '/training-material/faqs/gtn/' })
  else if (path.startsWith('faqs/galaxy')) out.push({ label: 'Galaxy FAQs', href: '/training-material/faqs/galaxy/' })
  else if (path.includes('/faqs/')) {
    const parts = path.split('/faqs/')
    const topicSlug = parts[0]
    out.push({ label: 'Topic FAQs', href: `/training-material/${topicSlug}/faqs/` })
    if (path.includes('/tutorials/')) {
      const dir = path.slice(0, path.lastIndexOf('/') + 1)
      out.push({ label: 'Tutorial FAQs', href: `/training-material/${dir}` })
    }
  }
  return out
})
const people = computed(() => {
  const list = fm.value.contributors || fm.value.contributions?.authorship || []
  return (Array.isArray(list) ? list : [list])
    .map((id: any) => String(typeof id === 'object' ? id?.userid ?? id?.id ?? '' : id).trim())
    .filter(Boolean)
})
const isFaqPage = computed(
  () => String(fm.value.gtn_layout || fm.value.layout || '') === 'faq-page',
)
const heading = computed(() => (isFaqPage.value ? 'Frequently Asked Questions' : fm.value.title))
</script>

<template>
  <div class="gtn-faq-header vp-doc">
    <nav aria-label="breadcrumb" class="gtn-breadcrumbs">
      <template v-for="(c, i) in crumbs" :key="c.label">
        <a :href="c.href">{{ c.label }}</a>
        <span v-if="i < crumbs.length - 1"> › </span>
      </template>
      <span> › FAQ</span>
    </nav>
    <h1>{{ heading }}</h1>
    <p v-if="fm.description && String(fm.description).trim()" class="gtn-faq-desc"><i>{{ fm.description }}</i></p>
    <p v-if="people.length" class="gtn-byline">
      <span class="gtn-role-label">Authors:</span>
      <ContributorChip v-for="id in people" :key="id" :id="id" />
    </p>
    <hr />
  </div>
</template>
