<script setup lang="ts">
import { onMounted, ref } from 'vue'

// Vue equivalent of the inline widgets in user/privacy.md:
//  - plausible/sentry opt-in/out selects backed by localStorage keys
//    "plausible-opt-out" / "sentry-opt-out" (via the same try/catch
//    wrappers as assets/js/theme.js gtnLocalGet/Set, Safari-private safe),
//    with "plausible_ignore" mirroring the Plausible opt-out flag;
//    disabled with an explanation when the browser sends Do Not Track.
//  - storage part: dumps of localStorage / sessionStorage / cookies.
const props = defineProps<{ part?: 'plausible' | 'sentry' | 'storage' }>()

function localGet(key: string): string | undefined {
  try {
    return localStorage.getItem(key) ?? undefined
  } catch {
    return undefined
  }
}
function localSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {}
}

const dnt = ref(false)
const plausible = ref('opt-in')
const sentry = ref('opt-in')
const localEntries = ref<[string, string][]>([])
const sessionEntries = ref<[string, string][]>([])
const cookies = ref('')

function entries(storage: Storage): [string, string][] {
  return Object.keys(storage)
    .sort()
    .map((k) => [k, storage.getItem(k) ?? ''] as [string, string])
}

function savePrivacy(): void {
  localSet('sentry-opt-out', sentry.value)
  localSet('plausible-opt-out', plausible.value)
  if (plausible.value === 'opt-in') {
    try {
      localStorage.removeItem('plausible_ignore')
    } catch {}
  } else {
    localSet('plausible_ignore', 'true')
  }
}

onMounted(() => {
  plausible.value = localGet('plausible-opt-out') || 'opt-in'
  sentry.value = localGet('sentry-opt-out') || 'opt-in'
  dnt.value = navigator.doNotTrack === '1'
  if (props.part === 'storage') {
    try {
      localEntries.value = entries(localStorage)
    } catch {}
    try {
      sessionEntries.value = entries(sessionStorage)
    } catch {}
    cookies.value = document.cookie || ''
  }
})
</script>

<template>
  <div v-if="part === 'plausible'" class="gtn-privacy-prefs">
    <select
      id="plausible-opt-out"
      v-model="plausible"
      class="privacy-control"
      :disabled="dnt"
      @change="savePrivacy"
    >
      <option v-if="dnt" value="opt-out">Opted-out (Do not track is set in your browser)</option>
      <template v-else>
        <option value="opt-in">Opt-in</option>
        <option value="opt-out">Opt-out</option>
      </template>
    </select>
  </div>
  <div v-else-if="part === 'sentry'" class="gtn-privacy-prefs">
    <select
      id="sentry-opt-out"
      v-model="sentry"
      class="privacy-control"
      :disabled="dnt"
      @change="savePrivacy"
    >
      <option v-if="dnt" value="opt-out">Opted-out (Do not track is set in your browser)</option>
      <template v-else>
        <option value="opt-in">Opt-in</option>
        <option value="opt-out">Opt-out</option>
      </template>
    </select>
  </div>
  <div v-else-if="part === 'storage'" class="gtn-privacy-storage">
    <h3>LocalStorage</h3>
    <p>This data is <strong>never</strong> transferred to the server</p>
    <dl v-if="localEntries.length">
      <template v-for="[k, v] in localEntries" :key="k">
        <dt>{{ k }}</dt>
        <dd><code>{{ v }}</code></dd>
      </template>
    </dl>
    <p v-else>There is no data.</p>

    <h3>SessionStorage</h3>
    <p>
      This data is <strong>never</strong> transferred to the server, and is deleted when your
      browser window closes.
    </p>
    <dl v-if="sessionEntries.length">
      <template v-for="[k, v] in sessionEntries" :key="k">
        <dt>{{ k }}</dt>
        <dd><code>{{ v }}</code></dd>
      </template>
    </dl>
    <p v-else>There is no data.</p>

    <h3>Cookies</h3>
    <p>
      This data is automatically transferred to the server. You can clear it using your browser's
      tools:
    </p>
    <pre>{{ cookies || 'No cookies have been set.' }}</pre>
  </div>
</template>

<style scoped>
.gtn-privacy-prefs select {
  padding: 0.35rem 0.5rem;
  border-radius: 0.375rem;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: inherit;
}
</style>
