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
        const sm = fs.readFileSync(smPath, 'utf8')
        const fixed = sm.replace(
          /<loc>https:\/\/training\.galaxyproject\.org\/(?!training-material\/)/g,
          '<loc>https://training.galaxyproject.org/training-material/',
        )
        if (fixed !== sm) fs.writeFileSync(smPath, fixed)
      }
    } catch {}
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
