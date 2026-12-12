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
import './style.css'

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app }) {
    // Slides decks are static HTML assets, not VitePress pages: the
    // client router would intercept same-origin .html clicks and 404.
    // Components already set target="_blank" on deck links; this guard
    // covers the remaining surfaces (sidebar, search, prose) globally.
    if (typeof window !== 'undefined') {
      document.addEventListener('click', (e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        const a = (e.target as HTMLElement)?.closest?.('a[href]') as HTMLAnchorElement | null
        if (!a || a.target === '_blank' || a.hasAttribute('download')) return
        let url: URL
        try {
          url = new URL(a.href)
        } catch {
          return
        }
        if (url.origin !== window.location.origin) return
        if (/\/slides(_[A-Z]+)*\.html?$/.test(url.pathname)) {
          e.preventDefault()
          window.open(url.href, '_blank', 'noopener')
        }
      })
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
  },
} satisfies Theme
