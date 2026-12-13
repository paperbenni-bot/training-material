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

// Contribution role rows beyond authorship, mirroring
// _includes/contributor-list2.html labels in the old faq layout.
const ROLE_LABELS: Record<string, string> = {
  authorship: 'Authors', data: 'Data Provider(s)', organisers: 'Organiser(s)',
  instructors: 'Instructor(s)', translation: 'Translation', editing: 'Editor(s)',
  testing: 'Tester(s)', reviewing: 'Reviewers', ux: 'UX/Designer(s)',
  infrastructure: 'Infrastructure',
}
const roleRows = computed(() => {
  const c = fm.value.contributions || {}
  return Object.entries(c)
    .filter(([k]) => k !== 'funding')
    .map(([key, v]) => ({
      key,
      label: ROLE_LABELS[key] || key.replace(/[-_]/g, ' '),
      ids: (Array.isArray(v) ? v : [v])
        .map((id: any) => String(typeof id === 'object' ? id?.userid ?? id?.id ?? '' : id).trim())
        .filter(Boolean),
    }))
    .filter((r) => r.ids.length)
})
const paramRows = (v: any): [string, string][] =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.entries(v).map(([k, val]) => [k, String(val ?? '')])
    : []
const requiredParams = computed(() => paramRows(fm.value.required_parameters))
const optionalParams = computed(() => paramRows(fm.value.optional_parameters))
const examples = computed(() =>
  fm.value.examples && typeof fm.value.examples === 'object'
    ? Object.entries(fm.value.examples).map(([name, pairs]) => ({
        name,
        text: `{% snippet ${rel.value}${Object.entries((pairs as any) || {})
          .map(([k, val]) => ` ${k}="${val}"`)
          .join('')} %}`,
      }))
    : [],
)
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
    <p v-for="row in roleRows" :key="row.key" class="gtn-byline">
      <span class="gtn-role-label">{{ row.label }}:</span>
      <ContributorChip v-for="id in row.ids" :key="row.key + id" :id="id" />
    </p>
    <p v-if="fm.short_id" class="gtn-meta">
      Persistent URL:
      <a :href="`https://gxy.io/GTN:${fm.short_id}`">https://gxy.io/GTN:{{ fm.short_id }}</a>
    </p>

    <div class="gtn-faq-support">
      <h5>Still have questions?</h5>
      <p>
        <a class="gtn-btn" href="https://gitter.im/Galaxy-Training-Network/Lobby" target="_blank" rel="noopener">
          <i class="fa-solid fa-comments" aria-hidden="true"></i> Gitter Chat Support
        </a>
        <a class="gtn-btn gtn-btn-alt" href="https://help.galaxyproject.org" target="_blank" rel="noopener">
          <i class="fa-solid fa-circle-question" aria-hidden="true"></i> Galaxy Help Forum
        </a>
      </p>
      <details v-if="!isFaqPage">
        <summary>Information for GTN Tutorial Authors</summary>
        <h5>Want to embed this snippet (FAQ) in your GTN Tutorial?</h5>
        <pre><code>{{ `{% snippet ${rel} %}` }}</code></pre>
        <template v-if="requiredParams.length">
          <h5>Mandatory Parameters</h5>
          <ul>
            <li v-for="[k, v] in requiredParams" :key="k"><code>{{ k }}</code>: {{ v }}</li>
          </ul>
        </template>
        <template v-if="optionalParams.length">
          <h5>Optional Parameters</h5>
          <ul>
            <li v-for="[k, v] in optionalParams" :key="k"><code>{{ k }}</code>: {{ v }}</li>
          </ul>
        </template>
        <template v-if="examples.length">
          <h5>Examples</h5>
          <template v-for="ex in examples" :key="ex.name">
            <p>{{ ex.name }}:</p>
            <pre><code>{{ ex.text }}</code></pre>
          </template>
        </template>
        <h5>See other uses</h5>
        <p>
          <a
            :href="`https://github.com/search?q=repo%3Agalaxyproject%2Ftraining-material+${encodeURIComponent(rel)}&type=code`"
            target="_blank"
            rel="noopener"
          >Search on GitHub (must be logged in)</a>
        </p>
      </details>
    </div>
    <hr />
  </div>
</template>
