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
import ExperiencesStories from './components/ExperiencesStories.vue'
import './style.css'

export default {
  extends: DefaultTheme,
  Layout,
  enhanceApp({ app, router }) {
    // Slides decks, generated recordings/workflow pages, and downloadable
    // assets (.ga workflows, notebooks, data files, ...) are static
    // files, not VitePress pages: the client router would intercept
    // same-origin clicks, rewrite e.g. ".ga" to ".ga.html", and 404.
    // Components already set target="_blank" on deck (and now workflow/
    // notebook) links; this guard covers the remaining surfaces
    // (sidebar, search, prose, tables) globally — decks open in a new
    // tab, generated pages and assets do a full same-tab navigation
    // (like the old site; the browser downloads or renders the file).
    if (typeof window !== 'undefined') {
      const isDeckPath = (p: string) => /\/slides(_[A-Z]+)*\.html?$/.test(p)
      const isAssetPath = (p: string) =>
        /\.(ga|ipynb|rmd|json|bib|tsv|csv|pdf|zip|gz|yml|yaml|txt)(\.html?)?$/i.test(p)
      const isGeneratedPath = (p: string) =>
        /\/recordings\/(index\.html)?$/.test(p) ||
        (/\/workflows\/[^/]+\.html$/.test(p) && !p.endsWith('/index.html'))
      const isStaticPath = (p: string) => isDeckPath(p) || isGeneratedPath(p) || isAssetPath(p)
      // The router's own window-capture click handler runs before
      // this document-capture guard and starts an async soft nav
      // (pushState to e.g. ".ga.html", then a 404 render). When the
      // asset response is a download it never unloads the document,
      // so that soft nav would still win visually. Cancel the soft
      // nav up front via onBeforeRouteChange (checked by router.go
      // before any pushState); the click guard below then performs
      // the real open/assign. The first route change is the initial
      // page load — let it through so direct landings still boot.
      const r = router as any
      const prevOnBeforeRouteChange = r.onBeforeRouteChange
      // True only until the initial route load lands (route.component
      // is null before it; also keeps HMR re-registration correct).
      let initialRouteChange = !r.route?.component
      r.onBeforeRouteChange = async (href: string) => {
        if (initialRouteChange) {
          initialRouteChange = false
          return prevOnBeforeRouteChange?.(href)
        }
        try {
          if (isStaticPath(new URL(href, window.location.origin).pathname)) return false
        } catch {
          // fall through to the previous hook
        }
        return prevOnBeforeRouteChange?.(href)
      }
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
        if (isDeckPath(p)) {
          e.preventDefault()
          window.open(url.href, '_blank', 'noopener')
        } else if (isGeneratedPath(p) || isAssetPath(p)) {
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
    app.component('ExperiencesStories', ExperiencesStories)
  },
} satisfies Theme
