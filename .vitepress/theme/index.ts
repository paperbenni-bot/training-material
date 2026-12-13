import DefaultTheme from 'vitepress/theme'
import type { Theme } from 'vitepress'
import Layout from './Layout.vue'
import GtnBox from './components/GtnBox.vue'
import TopicLanding from './components/TopicLanding.vue'
import HomeTopics from './components/HomeTopics.vue'
import HomeSections from './components/HomeSections.vue'
import NewsIndex from './components/NewsIndex.vue'
import EventsIndex from './components/EventsIndex.vue'
import PathwaysIndex from './components/PathwaysIndex.vue'
import StatsDashboard from './components/StatsDashboard.vue'
import FeedbackEmbed from './components/FeedbackEmbed.vue'
import DataPrivacyPrefs from './components/DataPrivacyPrefs.vue'
import SearchLauncher from './components/SearchLauncher.vue'
import ThemePrefs from './components/ThemePrefs.vue'
import './style.css'

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app }) {
    // Slides decks and generated recordings/workflow pages are static
    // HTML assets, not VitePress pages: the client router would
    // intercept same-origin clicks and 404. Components already set
    // target="_blank" on deck links; this guard covers the remaining
    // surfaces (sidebar, search, prose, tables) globally — decks open
    // in a new tab, generated pages do a full same-tab navigation
    // (like the old site).
    if (typeof window !== 'undefined') {
      // Capture phase + no defaultPrevented bail for static patterns:
      // the router may already have preventDefaulted (it registers
      // first); forcing assign/open below still wins over its soft nav.
      document.addEventListener('click', (e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        const a = (e.target as HTMLElement)?.closest?.('a[href]') as HTMLAnchorElement | null
        if (!a || a.target === '_blank' || a.hasAttribute('download')) return
        let url: URL
        try {
          url = new URL(a.href)
        } catch {
          return
        }
        if (url.origin !== window.location.origin) return
        const p = url.pathname
        if (/\/slides(_[A-Z]+)*\.html?$/.test(p)) {
          e.preventDefault()
          window.open(url.href, '_blank', 'noopener')
        } else if (
          /\/recordings\/(index\.html)?$/.test(p) ||
          (/\/workflows\/[^/]+\.html$/.test(p) && !p.endsWith('/index.html'))
        ) {
          e.preventDefault()
          window.location.assign(url.href)
        }
      }, true)
    }
    app.component('GtnBox', GtnBox)
    app.component('TopicLanding', TopicLanding)
    app.component('HomeTopics', HomeTopics)
    app.component('HomeSections', HomeSections)
    app.component('NewsIndex', NewsIndex)
    app.component('EventsIndex', EventsIndex)
    app.component('PathwaysIndex', PathwaysIndex)
    app.component('StatsDashboard', StatsDashboard)
    app.component('FeedbackEmbed', FeedbackEmbed)
    app.component('DataPrivacyPrefs', DataPrivacyPrefs)
    app.component('SearchLauncher', SearchLauncher)
    app.component('ThemePrefs', ThemePrefs)
  },
} satisfies Theme
