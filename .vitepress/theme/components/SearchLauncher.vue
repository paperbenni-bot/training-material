<script setup lang="ts">
import { onMounted } from 'vue'

// /search.html replacement: the old page was a Lunr index page
// (search.md + search.json). VitePress local search replaces it; this
// button opens the navbar search (DocSearch modal), honouring the old
// ?query= parameter so legacy /search.html?query=... links still land
// on a pre-filled search.
function openSearch(query?: string): void {
  const btn = document.querySelector<HTMLElement>(
    '.VPNavBarSearch .DocSearch-Button, .DocSearch-Button, .VPNavBarSearch-button',
  )
  if (btn) {
    btn.click()
  } else {
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }),
    )
  }
  if (!query) return
  const deadline = Date.now() + 3000
  const tick = () => {
    const input = document.querySelector<HTMLInputElement>(
      '#localsearch-input, .DocSearch-Input, .VPLocalSearchBox input',
    )
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value',
      )?.set
      setter?.call(input, query)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return
    }
    if (Date.now() < deadline) setTimeout(tick, 100)
  }
  tick()
}

onMounted(() => {
  const q = new URLSearchParams(window.location.search).get('query')
  if (q) openSearch(q)
})
</script>

<template>
  <p>
    <button type="button" class="gtn-btn gtn-search-launcher" @click="openSearch()">
      <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i> Search tutorials
    </button>
  </p>
</template>
