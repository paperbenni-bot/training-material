<script setup lang="ts">
import { onMounted, ref } from 'vue'

// Vue equivalent of the inline widgets in user/theme.md (colour
// scheme + fonts). Persists to the same localStorage keys as the old
// assets/js/theme.js (theme2 JSON, fontMain, fontCode) via the same
// try/catch wrappers, and mirrors the chosen values onto
// document.body datasets (brightness/contrast/theme, font_main/
// font_code) that processTheme2() used to set. The transform plugin
// must inject <ThemePrefs part="..."/> at the select markers in
// user/theme.md (same pattern as DataPrivacyPrefs) — see audit report.
const props = defineProps<{ part?: 'brightness' | 'fonts' }>()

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

const brightness = ref('auto')
const lightTheme = ref('white')
const darkTheme = ref('night')
const contrast = ref('auto')
const uiTheme = ref('default')
const font = ref('default')
const fontCode = ref('default')

function apply(prefs: Record<string, string>): void {
  const b: any = document.body
  if (prefs.brightness) b.dataset.brightness = prefs.brightness
  if (prefs.contrast) b.dataset.contrast = prefs.contrast
  if (prefs.theme) b.dataset.theme = prefs.theme
  b.dataset.font_main = font.value
  b.dataset.font_code = fontCode.value
}

function savePrefs(): void {
  const prefs: Record<string, string> = {
    brightness: brightness.value,
    light_theme: lightTheme.value,
    dark_theme: darkTheme.value,
    contrast: contrast.value,
    theme: uiTheme.value,
  }
  localSet('theme2', JSON.stringify(prefs))
  apply(prefs)
  if (prefs.theme === 'straya') {
    document.body.classList.add('downunder')
    setTimeout(() => document.body.classList.remove('downunder'), 8000)
  }
}
function saveFont(): void {
  localSet('fontMain', font.value)
  localSet('fontCode', fontCode.value)
  document.body.dataset.font_main = font.value
  document.body.dataset.font_code = fontCode.value
}

onMounted(() => {
  try {
    const prefs = JSON.parse(localGet('theme2') || '{}')
    brightness.value = prefs.brightness || 'auto'
    lightTheme.value = prefs.light_theme || 'white'
    darkTheme.value = prefs.dark_theme || 'night'
    contrast.value = prefs.contrast || 'auto'
    uiTheme.value = prefs.theme || 'default'
  } catch {}
  font.value = localGet('fontMain') || 'default'
  fontCode.value = localGet('fontCode') || 'default'
  apply({
    brightness: brightness.value,
    contrast: contrast.value,
    theme: uiTheme.value,
  })
})
</script>

<template>
  <div v-if="part === 'fonts'" class="gtn-theme-prefs">
    <label for="font">Font</label>
    <select id="font" v-model="font" class="font-control" @change="saveFont">
      <option value="default">Default (Atkinson Hyperlegible)</option>
      <option value="open-dyslexic">Open Dyslexic</option>
      <option value="comic-sans">Comic Sans</option>
    </select>
    <label for="font-code">Font for code blocks</label>
    <select id="font-code" v-model="fontCode" class="font-control-code" @change="saveFont">
      <option value="default">Default</option>
      <option value="comic-sans">Comic Sans Mono</option>
    </select>
  </div>
  <div v-else class="gtn-theme-prefs">
    <label for="brightness">Colour scheme (responds to prefers-color-scheme)</label>
    <select id="brightness" v-model="brightness" class="theme-control" @change="savePrefs">
      <option value="auto">Auto</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
    <label for="light_theme">Preferred Light Theme</label>
    <select id="light_theme" v-model="lightTheme" class="theme-control" @change="savePrefs">
      <option value="white">White</option>
      <option value="yellow">Paper</option>
    </select>
    <label for="dark_theme">Preferred Dark Theme</label>
    <select id="dark_theme" v-model="darkTheme" class="theme-control" @change="savePrefs">
      <option value="night">Night</option>
      <option value="midnight">Midnight</option>
    </select>
    <label for="contrast">UI Contrast (responds to prefers-contrast)</label>
    <select id="contrast" v-model="contrast" class="theme-control" @change="savePrefs">
      <option value="auto">Auto</option>
      <option value="low">Low</option>
      <option value="high">High</option>
    </select>
    <label for="theme">UI Theme</label>
    <select id="theme" v-model="uiTheme" class="theme-control" @change="savePrefs">
      <option value="default">Default</option>
      <option value="rainbow">🌈</option>
      <option value="blm">✊🏿</option>
      <option value="halloween">🎃</option>
      <option value="progress">🏳️‍🌈</option>
      <option value="trans">🏳️‍⚧️️</option>
      <option value="straya">🇦🇺</option>
    </select>
  </div>
</template>

<style scoped>
.gtn-theme-prefs select {
  padding: 0.35rem 0.5rem;
  border-radius: 0.375rem;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: inherit;
  display: block;
  margin: 0.25rem 0 0.75rem;
}
</style>
