<script setup lang="ts">
import { computed, ref } from 'vue'

// Mirrors the Jekyll tutorial footer (_layouts/tutorial_hands_on.html):
// a click-to-load Google Form iframe (no third-party load until clicked),
// with entry.1235803833 carrying the material id (topic/slug, plus
// ":lang" for translations) so responses can be attributed per tutorial.
const FORM_ID = '1FAIpQLSd4VZptFTQ03kHkMz0JyW9b6_S8geU5KjNE_tLM0dixT3ZQmA'

const props = defineProps<{
  /** Material id for entry.1235803833, e.g. "introduction/galaxy-intro-101". */
  entryId?: string
  label?: string
}>()

const loaded = ref(false)
const displayLabel = computed(() => (props.label && props.label.trim() ? props.label : 'Leave feedback'))
const embedUrl = computed(() =>
  props.entryId
    ? `https://docs.google.com/forms/d/e/${FORM_ID}/viewform?embedded=true&entry.1235803833=${encodeURIComponent(props.entryId)}`
    : `https://docs.google.com/forms/d/e/${FORM_ID}/viewform?embedded=true`,
)
const plainUrl = computed(() =>
  props.entryId
    ? `https://docs.google.com/forms/d/e/${FORM_ID}/viewform?entry.1235803833=${encodeURIComponent(props.entryId)}`
    : `https://docs.google.com/forms/d/e/${FORM_ID}/viewform`,
)
</script>

<template>
  <div class="gtn-feedback-embed">
    <!-- No material id (e.g. the standalone /feedback.html page): the old
         site had no per-page form there either, so fall back to a plain
         link to the generic form instead of an unattributed iframe. -->
    <p v-if="!entryId">
      <a class="gtn-btn" :href="plainUrl" target="_blank" rel="noopener">
        <i class="fa-solid fa-comment-dots" aria-hidden="true"></i>
        {{ displayLabel }}
      </a>
    </p>
    <template v-else>
      <p v-if="!loaded">
        <button type="button" class="gtn-btn" @click="loaded = true">
          <i class="fa-solid fa-comment-dots" aria-hidden="true"></i>
          {{ displayLabel }}
        </button>
      </p>
      <template v-else>
        <iframe
          id="feedback-google"
          class="google-form"
          :src="embedUrl"
          title="GTN feedback form"
          loading="lazy"
        >
          <a :href="plainUrl">Loading feedback form...</a>
        </iframe>
        <p>
          Form not loading?
          <a :href="plainUrl" target="_blank" rel="noopener">Open the feedback form in a new tab</a>
        </p>
      </template>
    </template>
  </div>
</template>

<style scoped>
.gtn-feedback-embed .google-form {
  width: 100%;
  height: 900px;
  border: 0;
}
</style>
