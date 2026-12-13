import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'
import { generateData } from './generate-data.ts'
import { gtnMdPlugin, copyAbsoluteAssetsPlugin } from './plugins/gtn/index.ts'
import { onlyTopics } from './gtn-scan.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const data = generateData(root)

// Sparse/subset builds: GTN_ONLY_TOPIC=sequence-analysis excludes all
// other topics from the build (pair with a sparse checkout so the files
// are not even on disk).
const only = onlyTopics()
const subsetExcludes: string[] = []
if (only) {
  for (const d of fs.readdirSync(path.join(root, 'topics'))) {
    if (!only.includes(d) && fs.statSync(path.join(root, 'topics', d)).isDirectory()) {
      subsetExcludes.push(`topics/${d}/**`)
    }
  }
}

// GTN-Markdown transform: Jekyll Liquid/kramdown dialect -> Vue markdown.
const gtnMd = gtnMdPlugin(root) as any

function topicSidebar(name: string) {
  const topic = (data.topics as any)[name]
  const tuts = (data.tutorialsByTopic as any)[name] || []
  const groups: any[] = []
  const subs = topic?.subtopics || []
  const used = new Set<string>()
  for (const s of subs) {
    const items = tuts
      .filter((t: any) => t.subtopic === s.id)
      .map((t: any) => ({ text: t.title, link: t.link }))
    items.forEach((_it: any, idx: number) => used.add(tuts.filter((t: any) => t.subtopic === s.id)[idx].slug))
    if (items.length) groups.push({ text: s.title, collapsed: true, items })
  }
  const rest = tuts
    .filter((t: any) => !used.has(t.slug))
    .map((t: any) => ({ text: t.title, link: t.link }))
  if (rest.length) groups.push({ text: 'All tutorials', collapsed: true, items: rest })
  return [
    { text: topic?.title || name, items: [{ text: 'Topic overview', link: `/topics/${name}/` }] },
    ...groups,
  ]
}

const sidebar: Record<string, any> = {}
for (const name of Object.keys(data.topics).sort()) {
  if ((data.topics as any)[name]?.hidden) continue
  sidebar[`/topics/${name}/`] = topicSidebar(name)
}
const pathwayLink = (p: any) => ({
  text: p.title,
  link: `/learning-pathways/${p.name}.html`,
})
sidebar['/learning-pathways/'] = [
  {
    text: 'Learning Pathways',
    items: [
      { text: 'All learning pathways', link: '/learning-pathways/' },
      ...((data as any).pathways || [])
        .filter((p: any) => p.type === 'use')
        .map(pathwayLink),
    ],
  },
  ...(((data as any).pathways || []).some((p: any) => p.type !== 'use')
    ? [
        {
          text: 'For Teachers, Developers and System Administrators',
          items: ((data as any).pathways || [])
            .filter((p: any) => p.type !== 'use')
            .map(pathwayLink),
        },
      ]
    : []),
]
sidebar['/'] = [
  {
    text: 'Galaxy Training',
    items: [
      { text: 'Home', link: '/' },
      { text: 'About', link: '/about.html' },
      { text: 'All topics', link: '/topics/' },
      { text: 'Learning Pathways', link: '/learning-pathways/' },
      { text: 'Hall of Fame', link: '/hall-of-fame.html' },
      { text: 'News', link: '/news.html' },
      { text: 'Events', link: '/events/' },
      ...Object.values(data.topics)
        .filter((t: any) => !t.hidden)
        .sort((a: any, b: any) => a.title.localeCompare(b.title))
        .map((t: any) => ({ text: t.title, link: `/topics/${t.name}/` })),
    ],
  },
]

export default defineConfig({
  title: 'Galaxy Training!',
  description:
    'A collection of tutorials generated and maintained by Galaxy Community Members across the world',
  // Same public URL structure as the Jekyll site (important for the
  // thousands of cross-links embedded in tutorial prose).
  base: '/training-material/',
  srcDir: root,
  outDir: path.join(root, '.vitepress', 'dist'),
  cleanUrls: false,
  ignoreDeadLinks: true,
  sitemap: { hostname: 'https://training.galaxyproject.org' },
  // VitePress alpha's sitemap drops the base path from <loc> URLs;
  // buildEnd runs right after sitemap generation — rewrite them here.
  buildEnd(siteConfig: any) {
    try {
      const smPath = path.join(siteConfig.outDir, 'sitemap.xml')
      if (fs.existsSync(smPath)) {
        let sm = fs.readFileSync(smPath, 'utf8')
        sm = sm.replace(
          /<loc>https:\/\/training\.galaxyproject\.org\/(?!training-material\/)/g,
          '<loc>https://training.galaxyproject.org/training-material/',
        )
        // VitePress's sitemap only lists markdown pages. Append the
        // generated HTML pages the copy plugin emits (recordings and
        // workflow pages/lists, by-tool pages, video library/watch,
        // and the raw-template pages), deduped against existing locs.
        // Redirect stubs (short/**) are intentionally excluded.
        const existing = new Set<string>()
        for (const m of sm.matchAll(/<loc>([^<]+)<\/loc>/g)) existing.add(m[1])
        const extra: string[] = []
        const walkOut = (dir: string, rel: string) => {
          let entries: fs.Dirent[]
          try {
            entries = fs.readdirSync(dir, { withFileTypes: true })
          } catch {
            return
          }
          for (const e of entries) {
            const p = path.join(dir, e.name)
            const r = rel ? `${rel}/${e.name}` : e.name
            if (e.isDirectory()) walkOut(p, r)
            else if (e.isFile() && e.name.endsWith('.html')) {
              const want =
                /(^|\/)recordings\/index\.html$/.test(r) ||
                /(^|\/)workflows\/[^/]+\.html$/.test(r) ||
                r.startsWith('by-tool/') ||
                r === 'search-tools.html' ||
                r === 'stats/top-tools.html' ||
                r === 'videos/index.html' ||
                r === 'videos/watch.html'
              if (!want) continue
              const loc = `https://training.galaxyproject.org/training-material/${r}`
              if (!existing.has(loc)) {
                existing.add(loc)
                extra.push(`<url><loc>${loc}</loc></url>`)
              }
            }
          }
        }
        walkOut(siteConfig.outDir, '')
        if (extra.length) {
          sm = sm.includes('</urlset>')
            ? sm.replace('</urlset>', `${extra.join('')}</urlset>`)
            : sm + extra.join('')
        }
        fs.writeFileSync(smPath, sm)
      }
    } catch {}
  },
  // Per-page head metadata (canonical, OpenGraph, Dublin Core,
  // JSON-LD for tutorials, oEmbed for FAQs, topic feed alternate).
  // VitePress's static `head` config cannot express per-page values;
  // transformHead can (build-time only — the dev SPA uses the static
  // head entries below). Mirrors _layouts/base.html + material.jsonld.
  transformHead(ctx: any) {
    const SITE = 'https://training.galaxyproject.org/training-material'
    const escT = (s: any) =>
      String(s ?? '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    // ctx.page is the source-relative path (…/*.md) in this VP alpha.
    const srcPage: string = String(ctx.page || '')
    const page = srcPage.endsWith('.md') ? srcPage.slice(0, -3) + '.html' : srcPage
    const fm: Record<string, any> = ctx.pageData?.frontmatter || {}
    const layout = String(fm.gtn_layout || fm.layout || '')
    let canonicalPath = '/' + page
    if (page === 'index.html') canonicalPath = '/'
    else if (page.endsWith('/index.html')) canonicalPath = '/' + page.slice(0, -'index.html'.length)
    const canonical = SITE + canonicalPath
    const topicTitleForPage =
      layout === 'topic' && fm.topic_name
        ? String((data as any).topics?.[fm.topic_name]?.title || '')
        : ''
    const titleRaw = String(
      fm.title
        ? escT(fm.title)
        : topicTitleForPage ||
          String(ctx.title || '').replace(/\s*\|\s*Galaxy Training!?$/, ''),
    )
    const description = String(ctx.description || '')
    const head: any[] = [
      ['link', { rel: 'canonical', href: canonical }],
      ['meta', { property: 'og:title', content: titleRaw }],
      ['meta', { property: 'og:description', content: description }],
    ]
    // og:image — social cards are emitted at the same paths
    // _plugins/social.rb used (<page>.svg / index.svg); layouts not
    // covered by social.rb fall back to the old base.html logic.
    const socialLayouts = new Set([
      'tutorial_hands_on', 'tutorial_slides', 'introduction_slides',
      'event', 'workflow', 'faq', 'learning-pathway', 'topic', 'recordings',
    ])
    let ogImage: string
    if (socialLayouts.has(layout)) {
      const svgPath = page.endsWith('.html')
        ? page.slice(0, -5) + '.svg'
        : page.replace(/\/?$/, '/') + 'index.svg'
      ogImage = `${SITE}/${svgPath}`
    } else if (fm.cover || fm['cover-image']) {
      const c = String(fm.cover || fm['cover-image'])
      ogImage = /^https?:\/\//.test(c) ? c : `${SITE}/${c.replace(/^\//, '')}`
    } else if (Array.isArray(fm.tags) && fm.tags.includes('cofest')) {
      ogImage = `${SITE}/assets/images/cofest.png`
    } else if (Array.isArray(fm.tags) && fm.tags.includes('galaxy')) {
      ogImage = `${SITE}/assets/images/GalaxyNews.png`
    } else if (Array.isArray(fm.tags) && fm.tags.includes('gat')) {
      ogImage = `${SITE}/assets/images/gat.png`
    } else {
      ogImage = `${SITE}/assets/images/GTNLogo1000.png`
    }
    head.push(['meta', { property: 'og:image', content: ogImage }])
    // Dublin Core (generate_dublin_core in jekyll-jsonld.rb)
    const relPath = String(ctx.pageData?.relativePath || ctx.pageData?.filePath || '').replace(/^\.\//, '')
    const gd = (data as any).gitDates?.[relPath]
    const idsOf = (v: any): string[] =>
      Array.isArray(v)
        ? v.map((x: any) => String(typeof x === 'object' && x !== null ? x?.userid ?? x?.id ?? '' : x)).filter(Boolean)
        : v == null
          ? []
          : [String(v)]
    const authorIds =
      'contributors' in fm ? idsOf(fm.contributors) : idsOf(fm.contributions?.authorship)
    const dc: [string, string][] = [
      ['DC.identifier', 'https://github.com/galaxyproject/training-material'],
      ['DC.type', 'text'],
      ['DC.title', titleRaw],
      ['DC.publisher', 'Galaxy Training Network'],
    ]
    if (gd?.mod || gd?.pub) dc.push(['DC.date', String(gd.mod || gd.pub)])
    for (const id of authorIds) {
      const person = (data as any).contributors?.[id]
      dc.push(['DC.creator', String(person?.name || id)])
    }
    for (const [name, content] of dc) {
      if (content) head.push(['meta', { name, content }])
    }
    // JSON-LD LearningResource for hands-on tutorials (simplified
    // port of material.jsonld/to_jsonld: core Bioschemas fields).
    if (layout === 'tutorial_hands_on') {
      const GTN_ORG = {
        '@type': 'Organization',
        name: 'Galaxy Training Network',
        url: 'https://training.galaxyproject.org',
        logo: `${SITE}/assets/images/GTNLogo1000.png`,
        email: 'galaxytrainingnetwork@gmail.com',
      }
      const eduLevel: Record<string, string> = {
        Introductory: 'Beginner',
        Intermediate: 'Intermediate',
        Advanced: 'Advanced',
      }
      const ld: Record<string, any> = {
        '@context': 'https://schema.org',
        '@type': 'LearningResource',
        name: titleRaw,
        headline: titleRaw,
        url: canonical,
        license: 'https://spdx.org/licenses/CC-BY-4.0.html',
        isAccessibleForFree: true,
        publisher: GTN_ORG,
        provider: GTN_ORG,
        author: authorIds.map((id) => {
          const p = (data as any).contributors?.[id]
          const person: Record<string, any> = {
            '@type': 'Person',
            name: String(p?.name || id),
            url: `${SITE}/hall-of-fame/${id}/`,
          }
          if (p?.orcid) person.identifier = `https://orcid.org/${String(p.orcid).replace(/^https:\/\/orcid\.org\//, '')}`
          return person
        }),
        inLanguage: fm.lang ? String(fm.lang) : 'en',
        educationalLevel: eduLevel[String(fm.level || '')] || 'Beginner',
        creativeWorkStatus: fm.draft ? 'Draft' : 'Active',
      }
      if (gd?.pub) ld.datePublished = gd.pub
      if (gd?.mod) ld.dateModified = gd.mod
      if (fm.short_id) ld.identifier = `https://gxy.io/GTN:${fm.short_id}`
      const kw = [
        ...(fm.tags ? (Array.isArray(fm.tags) ? fm.tags.map(String) : [String(fm.tags)]) : []),
      ]
      if (kw.length) ld.keywords = kw.join(', ')
      if (description) ld.description = description.slice(0, 1000)
      head.push(['script', { type: 'application/ld+json' }, JSON.stringify(ld)])
    }
    // oEmbed alternate for FAQ pages (base.html FAQ branch)
    if (layout === 'faq') {
      head.push([
        'link',
        {
          rel: 'alternate',
          type: 'application/json+oembed',
          href: `https://oembed.apps.galaxyproject.eu/oembed?format=json&url=${encodeURIComponent(canonical)}`,
          title: 'oEmbed Profile',
        },
      ])
    }
    // Per-topic Atom feed alternate on topic tutorial pages
    const topicMatch = page.match(/^topics\/([^/]+)\//)
    if (topicMatch) {
      const t = topicMatch[1]
      if (((data as any).tutorialsByTopic?.[t] || []).length) {
        head.push([
          'link',
          {
            rel: 'alternate',
            type: 'application/atom+xml',
            title: `${(data as any).topics?.[t]?.title || t} feed`,
            href: `${SITE}/topics/${t}/feed.xml`,
          },
        ])
      }
    }
    return head
  },
  lastUpdated: false,
  // Directories that are not reader pages (templates, shared includes,
  // generated API docs, tooling sources).
  srcExclude: [
    'tutorial-template/**',
    'testpages/**',
    'api/**',
    'bin/**',
    '_includes/**',
    '_layouts/**',
    '_plugins/**',
    'shared/**',
    'modernization/**',
    '.vitepress/**',
    'node_modules/**',
    '.git/**',
    'topics/*/docker/**',
    'topics/*/input_data/**',
    'topics/*/files/**',
    // Legacy Liquid/JS utility pages. feedback.md / search.md /
    // user/privacy.md are handled by component injection in
    // plugins/gtn/index.ts (FeedbackEmbed / SearchLauncher /
    // DataPrivacyPrefs). search2.html (raw .html template) and utils/**
    // (draft-materials listing over a Jekyll-only site filter) remain
    // excluded — see modernization/RESULTS.md.
    'search2.html',
    // robots.html is a Jekyll template with `permalink: robots.txt`;
    // the copy plugin emits rendered robots.txt instead (see
    // plugins/gtn/index.ts), so keep the raw template out of src.
    'robots.html',
    // videos/index.html is a Liquid listing rendered by the copy
    // plugin (like videos/watch.html); keep VP from passing the raw
    // template through as a page asset.
    'videos/index.html',
    // Raw-template pages rendered data-backed by the copy plugin's
    // generated-files builders (search-tools needs the PSL dataset,
    // workflows list/embed the cross-server workflow inventory,
    // stats/top-tools the by-tool material map).
    'search-tools.html',
    'workflows/list.html',
    'workflows/embed.html',
    'stats/top-tools.html',
    'utils/**',
    ...subsetExcludes,
  ],
  head: [
    ['link', { rel: 'icon', href: '/training-material/assets/images/GTN-60px.png' }],
    [
      'link',
      {
        rel: 'stylesheet',
        href: 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.2/css/all.min.css',
      },
    ],
    // Static parts of _layouts/base.html head. Per-page canonical /
    // og:title / og:image / Dublin Core / JSON-LD / oEmbed are added
    // by transformHead above (VitePress does not auto-add canonical).
    ['meta', { property: 'og:site_name', content: 'Galaxy Training Network' }],
    [
      'link',
      {
        rel: 'alternate',
        type: 'application/atom+xml',
        href: '/training-material/feed.xml',
      },
    ],
    ['link', { rel: 'manifest', href: '/training-material/manifest.json' }],
    ['link', { rel: 'license', href: 'https://spdx.org/licenses/CC-BY-4.0' }],
    [
      'script',
      { type: 'application/ld+json' },
      JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'Organization',
        name: 'Galaxy Training Network',
        alternateName: 'GTN',
        legalName: 'Galaxy Training Network',
        url: 'https://training.galaxyproject.org',
        logo: 'https://training.galaxyproject.org/training-material/assets/images/GTNLogo1000.png',
        email: 'galaxytrainingnetwork@gmail.com',
        description:
          'An organization providing a collection of tutorials developed and maintained by the worldwide Galaxy community',
        foundingDate: '2015-06-29',
      }),
    ],
  ],
  themeConfig: {
    siteTitle: 'Galaxy Training',
    nav: [
      { text: 'Home', link: '/' },
      { text: 'Topics', link: '/topics/' },
      { text: 'About', link: '/about.html' },
      {
        text: 'Galaxy',
        items: [
          { text: 'Galaxy Project', link: 'https://galaxyproject.org' },
          ...((data as any).servers || []).map((s: any) => ({ text: s.name, link: s.url })),
          { text: 'Help forum', link: 'https://help.galaxyproject.org/' },
        ],
      },
      {
        text: 'Community',
        items: [
          { text: 'Slack', link: 'http://gxy.io/gtn-slack' },
          { text: 'Matrix chat', link: 'https://matrix.to/#/%23Galaxy-Training-Network_Lobby%3Agitter.im' },
          { text: 'Gitter', link: 'https://gitter.im/Galaxy-Training-Network/Lobby' },
          { text: 'GitHub', link: 'https://github.com/galaxyproject/training-material' },
        ],
      },
    ],
    sidebar,
    search: {
      provider: 'local',
      options: {
        // Excerpt imports make first results crawl on this corpus;
        // title/header results are instant once the index loads.
        detailedView: false,
        locales: {
          root: {
            translations: {
              button: { buttonText: 'Search tutorials', buttonAriaLabel: 'Search tutorials' },
            },
          },
        },
      },
    },
    socialLinks: [
      { icon: 'github', link: 'https://github.com/galaxyproject/training-material' },
    ],
    // Footer is rendered by RichFooter via doc-footer-before/home slots.
  },
  vite: {
    plugins: [
      // VitePress alpha turns absolute "/training-material/..." asset
      // URLs in content into module imports. Map them back onto the
      // repo files; missing files (sparse checkout) become empty stubs
      // instead of build failures.
      {
        name: 'gtn-abs-resolve',
        enforce: 'pre',
        resolveId(id: string, importer?: string) {
          const assetExt = /\.(png|jpe?g|gif|svg|webp|avif|pdf|zip|gz|ga|bib|mp4)(\?.*)?$/i
          if (id.includes('?vue') || id.includes('\0')) return null
          if (id.startsWith('/training-material/')) {
            const rel = id.slice('/training-material/'.length).split(/[?#]/)[0]
            const p = path.join(root, rel)
            if (fs.existsSync(p) && fs.statSync(p).isFile()) return p
            return `\0gtn-missing:${rel}`
          }
          if (
            importer &&
            assetExt.test(id) &&
            !id.startsWith('/') &&
            !/^[a-z][a-z0-9+.-]*:/i.test(id)
          ) {
            const impFile = importer.split('?')[0]
            if (!impFile.endsWith('.md')) return null
            const p = path.resolve(path.dirname(impFile), id.split('?')[0])
            if (/\.html($|\?)/.test(id)) return `\0gtn-missing:${id}`
            if (fs.existsSync(p)) return p
            return `\0gtn-missing:${id}`
          }
          return null
        },
        load(id: string) {
          if (id.startsWith('\0gtn-missing:')) return 'export default ""'
          return null
        },
      },
      gtnMd,
      copyAbsoluteAssetsPlugin(
        root,
        gtnMd.absRefs,
        [
          ...(data.fundAssets || []),
          'assets/images/galaxy-for-scientists.svg',
          'assets/images/orcid.png',
          'assets/images/avatar.png',
          'assets/images/cc-by.png',
          'assets/js/leaflet-1.9.3.js',
          'assets/css/leaflet-1.9.3.css',
          'assets/js/Chart.bundle.js',
          'chat.html',
          'manifest.json',
          'favicon.ico',
          'videos/index.html',
          'search-tools.html',
        ],
        {
          extraDirs: ['quiz', 'assets/css/images', 'assets/fonts'],
          news: (data as any).newsAll,
          geojson: JSON.stringify({
            type: 'FeatureCollection',
            features: Object.values(data.contributors)
              .filter((c: any) => typeof c.lat === 'number' && typeof c.lon === 'number')
              .map((c: any) => ({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
                properties: {
                  name: c.name,
                  url: `https://training.galaxyproject.org/training-material/hall-of-fame/${c.id}/`,
                  joined: c.joined || '',
                  orcid: c.orcid || null,
                  id: c.id,
                  contact_for_training: !!c.contactForTraining,
                },
              })),
          }),
        },
      ),
    ],
    server: {
      fs: { allow: [root] },
      // Allow tunnel hostnames (e.g. OpenTunnel) to reach the dev server.
      allowedHosts: true,
    },
    resolve: {
      alias: {},
    },
  },
  markdown: {
    theme: { light: 'github-light', dark: 'github-dark' },
  },
})

// Make sure referenced absolute assets (logo, css, images) exist in dev
// output when the copy plugin runs; nothing to do here beyond the plugin.
void fs
