<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

// Vue-native equivalent of assets/js/emfed/ (client.js + core.js):
// resolve @gtn via the lookup endpoint, fetch the latest statuses,
// render <ol class="toots"> exactly like emfed's renderToot().
// The emfed module chain (incl. DOMPurify) is not loaded; content is
// sanitized below with a small allowlist instead.
const INSTANCE = 'https://mstdn.science'
const USERNAME = 'gtn'
const PROFILE_URL = `${INSTANCE}/@${USERNAME}`
// Fallback if lookup fails; verified against the lookup API.
const FALLBACK_ACCOUNT_ID = '109665016104274937'
const LIMIT = 3

const DANGEROUS = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'base',
  'form', 'input', 'button', 'textarea', 'select', 'svg', 'math', 'video',
  'audio', 'source', 'img', 'title',
])
const ALLOWED = new Set([
  'p', 'br', 'a', 'span', 'em', 'strong', 'b', 'i', 'u', 's', 'code', 'pre',
  'blockquote', 'ul', 'ol', 'li',
])

function cleanAttrs(el: Element) {
  const attrs = Array.from(el.attributes)
  for (const attr of attrs) {
    const name = attr.name.toLowerCase()
    if (name === 'href' && el.tagName === 'A') continue
    if (name === 'class' && (el.tagName === 'A' || el.tagName === 'SPAN')) continue
    el.removeAttribute(attr.name)
  }
  if (el.tagName === 'A') {
    const href = el.getAttribute('href') || ''
    el.setAttribute('class', (el.getAttribute('class') || '')
      .split(/\s+/).filter((c) => c === 'invisible' || c === 'ellipsis').join(' '))
    if (!/^(https?:\/\/|mailto:)/i.test(href)) {
      el.removeAttribute('href')
    } else {
      el.setAttribute('target', '_blank')
      el.setAttribute('rel', 'noopener noreferrer')
    }
  } else if (el.tagName === 'SPAN') {
    el.setAttribute('class', (el.getAttribute('class') || '')
      .split(/\s+/).filter((c) => c === 'invisible' || c === 'ellipsis').join(' '))
  }
}

function sanitizeNode(node: Node) {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType !== Node.ELEMENT_NODE) continue
    const el = child as Element
    const tag = el.tagName.toLowerCase()
    if (DANGEROUS.has(tag)) {
      el.remove()
    } else if (!ALLOWED.has(tag)) {
      sanitizeNode(el)
      const parent = el.parentNode
      if (parent) {
        while (el.firstChild) parent.insertBefore(el.firstChild, el)
        parent.removeChild(el)
      }
    } else {
      cleanAttrs(el)
      sanitizeNode(el)
    }
  }
}

function sanitize(html: string): string {
  if (!html || typeof document === 'undefined') return ''
  const doc = new DOMParser().parseFromString(html, 'text/html')
  sanitizeNode(doc.body)
  return doc.body.innerHTML
}

interface TootMedia { url: string; preview_url: string; description: string | null }
interface Toot {
  id: string
  url: string
  created_at: string
  dateLabel: string
  contentHtml: string
  account: { avatar: string; display_name: string; username: string; url: string }
  boost: { avatar: string; display_name: string; username: string; url: string } | null
  media: TootMedia[]
}

const toots = ref<Toot[]>([])
const loading = ref(true)
let cancelled = false

async function fetchJson(url: string) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const res = await fetch(url, { signal: controller.signal })
    if (!res.ok) throw new Error(`${res.status} ${url}`)
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

function normalize(status: any): Toot {
  let boost: Toot['boost'] = null
  let t = status
  if (status.reblog) {
    // Mirrors emfed core.js: show the boosted-by row above the inner toot.
    boost = {
      avatar: status.account.avatar,
      username: status.account.acct || status.account.username,
      display_name: status.account.display_name,
      url: status.account.url,
    }
    t = status.reblog
  }
  return {
    id: t.id,
    url: t.url,
    created_at: t.created_at,
    dateLabel: new Date(t.created_at).toLocaleString(),
    contentHtml: sanitize(t.content || ''),
    account: {
      avatar: t.account.avatar,
      display_name: t.account.display_name,
      username: t.account.acct || t.account.username,
      url: t.account.url,
    },
    boost,
    // emfed renders images only; video/gifv preview thumbs are shown the
    // same way so those posts do not silently lose their media.
    media: (t.media_attachments || [])
      .filter((a: any) => ['image', 'video', 'gifv'].includes(a.type) && (a.preview_url || a.url))
      .map((a: any) => ({ url: a.url, preview_url: a.preview_url || a.url, description: a.description })),
  }
}

onMounted(async () => {
  try {
    let accountId = FALLBACK_ACCOUNT_ID
    try {
      const acct = await fetchJson(`${INSTANCE}/api/v1/accounts/lookup?acct=${USERNAME}`)
      if (acct && acct.id) accountId = String(acct.id)
    } catch {
      // Fall through with the known id.
    }
    const statuses = await fetchJson(
      `${INSTANCE}/api/v1/accounts/${accountId}/statuses?limit=${LIMIT}&exclude_replies=false`,
    )
    if (!Array.isArray(statuses)) throw new Error('unexpected statuses payload')
    if (!cancelled) toots.value = statuses.slice(0, LIMIT).map(normalize)
  } catch {
    // Fallback is heading + follow link only; no error UI.
    if (!cancelled) toots.value = []
  } finally {
    if (!cancelled) loading.value = false
  }
})

onUnmounted(() => {
  cancelled = true
})
</script>

<template>
  <section class="gtn-home-section gtn-toots" aria-labelledby="gtn-toots-heading" :aria-busy="loading">
    <h2 id="gtn-toots-heading">GTN Toots</h2>

    <div v-if="loading" class="gtn-toots-skeleton" aria-hidden="true">
      <div v-for="n in 3" :key="n" class="gtn-toots-skeleton-item">
        <span class="gtn-toots-skeleton-bar gtn-toots-skeleton-date" />
        <span class="gtn-toots-skeleton-bar gtn-toots-skeleton-user" />
        <span class="gtn-toots-skeleton-bar" />
        <span class="gtn-toots-skeleton-bar gtn-toots-skeleton-short" />
      </div>
    </div>

    <ol v-else-if="toots.length" class="toots">
      <li v-for="toot in toots" :key="toot.id" class="toot">
        <a class="permalink" :href="toot.url" target="_blank" rel="noopener noreferrer">
          <time :datetime="toot.created_at">{{ toot.dateLabel }}</time>
        </a>
        <a
          v-if="toot.boost"
          class="user boost"
          :href="toot.boost.url"
          target="_blank"
          rel="noopener noreferrer"
        >
          <img class="avatar" width="23" height="23" :src="toot.boost.avatar" alt="" loading="lazy" />
          <span class="user-names">
            <span class="display-name">{{ toot.boost.display_name }}</span>
            <span class="username">@{{ toot.boost.username }}</span>
          </span>
        </a>
        <a class="user" :href="toot.account.url" target="_blank" rel="noopener noreferrer">
          <img class="avatar" width="46" height="46" :src="toot.account.avatar" alt="" loading="lazy" />
          <span class="user-names">
            <span class="display-name">{{ toot.account.display_name }}</span>
            <span class="username">@{{ toot.account.username }}</span>
          </span>
        </a>
        <div class="body" v-html="toot.contentHtml" />
        <a
          v-for="(att, i) in toot.media"
          :key="i"
          class="attachment"
          :href="att.url"
          target="_blank"
          rel="noopener noreferrer"
        >
          <img class="attachment" :src="att.preview_url" :alt="att.description || ''" loading="lazy" />
        </a>
      </li>
    </ol>

    <p class="gtn-toots-follow">
      <a
        rel="me noopener noreferrer"
        class="mastodon-feed"
        :href="PROFILE_URL"
        target="_blank"
      >Follow us on the Mastodon/Fediverse</a>
    </p>
  </section>
</template>
