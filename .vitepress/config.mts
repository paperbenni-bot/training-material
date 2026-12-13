import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitepress'
import { generateData } from './generate-data.ts'
import { gtnMdPlugin, copyAbsoluteAssetsPlugin } from './plugins/gtn/index.ts'
import { onlyTopics, parseYamlTolerant, parseFrontmatter } from './gtn-scan.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const data = generateData(root)

/* =====================================================================
 * JSON-LD helpers mirroring _plugins/jekyll-jsonld.rb (Round-2 parity):
 * the GTN org object, person/org/funder/grant generators and the
 * to_pfo dispatcher, plus tutorial-material lookup (program/pathway
 * sections) for EDAM/objectives/funding aggregation. Raw contributor
 * collections are read directly (the scan's ContributorMeta drops
 * affiliations and the org/grant records).
 * ===================================================================== */
const GTN_ORG_LD: Record<string, any> = {
  '@type': 'Organization',
  'http://purl.org/dc/terms/conformsTo': {
    '@id': 'https://bioschemas.org/profiles/Organization/0.3-DRAFT',
    '@type': 'CreativeWork',
  },
  id: 'https://training.galaxyproject.org',
  email: 'galaxytrainingnetwork@gmail.com',
  name: 'Galaxy Training Network',
  description:
    'An organization providing a collection of tutorials developed and maintained by the worldwide Galaxy community',
  legalName: 'Galaxy Training Network',
  alternateName: 'GTN',
  url: 'https://training.galaxyproject.org',
  logo: 'https://training.galaxyproject.org/training-material/assets/images/GTNLogo1000.png',
  keywords: ['galaxy', 'bioinformatics', 'training', 'fair', 'accessible'],
  status: 'active',
  foundingDate: '2015-06-29',
}
const A11Y_LD: Record<string, any> = {
  accessMode: ['textual', 'visual'],
  accessModeSufficient: ['textual', 'visual'],
  accessibilityControl: ['fullKeyboardControl', 'fullMouseControl'],
  accessibilityFeature: ['alternativeText', 'tableOfContents'],
  accessibilitySummary:
    'The text aims to be as accessible as possible. Image descriptions will vary per tutorial, from images being completely inaccessible, to images with good descriptions for non-visual users.',
}
function loadRawYamlGen(rel: string): Record<string, any> {
  try {
    const y = parseYamlTolerant(fs.readFileSync(path.join(root, rel), 'utf8'))
    return y && typeof y === 'object' ? y : {}
  } catch {
    return {}
  }
}
const RAW_CONTRIBUTORS_LD = loadRawYamlGen('CONTRIBUTORS.yaml')
const RAW_ORGS_LD = loadRawYamlGen('ORGANISATIONS.yaml')
const RAW_GRANTS_LD = loadRawYamlGen('GRANTS.yaml')

function idsOfGen(v: any): string[] {
  return Array.isArray(v)
    ? v
        .map((x: any) => String(typeof x === 'object' && x !== null ? x?.userid ?? x?.id ?? '' : x))
        .filter(Boolean)
    : v == null
      ? []
      : [String(typeof v === 'object' ? (v?.userid ?? v?.id ?? '') : v)].filter(Boolean)
}
function fetchEntityLd(id: string): { kind: 'contributor' | 'organisation' | 'grant'; raw: any } {
  // Gtn::Contributors.fetch priority: contributor > organisation > grant;
  // unknown ids fall back to a contributor-shaped {name: id} stub.
  if (Object.prototype.hasOwnProperty.call(RAW_CONTRIBUTORS_LD, id))
    return { kind: 'contributor', raw: RAW_CONTRIBUTORS_LD[id] || {} }
  if (Object.prototype.hasOwnProperty.call(RAW_ORGS_LD, id))
    return { kind: 'organisation', raw: RAW_ORGS_LD[id] || {} }
  if (Object.prototype.hasOwnProperty.call(RAW_GRANTS_LD, id))
    return { kind: 'grant', raw: RAW_GRANTS_LD[id] || {} }
  const scanned = (data as any).contributors?.[id]
  if (scanned) return { kind: 'contributor', raw: { name: scanned.name, orcid: scanned.orcid, bio: scanned.bio } }
  return { kind: 'contributor', raw: { name: id } }
}
function fetchNameLd(id: string): string {
  const { raw } = fetchEntityLd(id)
  return String(raw?.name || (data as any).contributors?.[id]?.name || id)
}
function fundingUrlLd(raw: any): string | null {
  // Gtn::Contributors.fetch_funding_url
  if (!raw) return null
  if (!('funding_database' in raw) || raw.funding_database == null) return raw.funding_id ? String(raw.funding_id) : null
  const fid = String(raw.funding_id ?? '')
  switch (String(raw.funding_database)) {
    case 'cordis':
      return `https://cordis.europa.eu/project/id/${fid}`
    case 'erasmusplus':
      return `https://erasmus-plus.ec.europa.eu/projects/search/details/${fid}`
    case 'ukri':
      return `https://gtr.ukri.org/projects?ref=${fid}`
    case 'highergov':
      return `https://www.highergov.com/contract/${fid}/`
    case 'dfg':
      return `https://gepris-extern.dfg.de/gepris/projekt/${fid}?language=en`
    case 'anr':
      return `https://anr.fr/${fid}`
    default:
      return 'ERROR'
  }
}
const LD_SITE = 'https://training.galaxyproject.org/training-material'
function genOrgJsonLd(id: string, rawIn?: any): Record<string, any> {
  const raw = rawIn ?? fetchEntityLd(id).raw
  const org: Record<string, any> = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    'http://purl.org/dc/terms/conformsTo': {
      '@id': 'https://bioschemas.org/profiles/Organization/0.3-DRAFT',
      '@type': 'CreativeWork',
    },
    id: `${LD_SITE}/hall-of-fame/${id}/`,
    name: fetchNameLd(id),
    description: 'An organization supporting the Galaxy Training Network',
  }
  if (raw?.url) org.url = String(raw.url)
  return org
}
function genFunderJsonLd(id: string, rawIn?: any): Record<string, any> {
  const raw = rawIn ?? fetchEntityLd(id).raw
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    'http://purl.org/dc/terms/conformsTo': {
      '@id': 'https://bioschemas.org/profiles/Organization/0.3-DRAFT',
      '@type': 'CreativeWork',
    },
    name: fetchNameLd(id),
    description: String(raw?.funding_statement ?? 'An organization supporting the Galaxy Training Network'),
    url: String(raw?.url ?? `${LD_SITE}/hall-of-fame/${id}/`),
    logo: String(raw?.avatar ?? `https://github.com/${id}.png`),
  }
}
function genGrantJsonLd(id: string, rawIn?: any): Record<string, any> {
  const raw = rawIn ?? fetchEntityLd(id).raw
  const grant: Record<string, any> = {
    '@context': 'https://schema.org',
    '@type': 'Grant',
    identifier: raw?.funding_id,
    url: fundingUrlLd(raw) || (raw?.url ? String(raw.url) : undefined),
    funder: genFunderJsonLd(id, raw),
  }
  if (raw && 'start_date' in raw) grant.startDate = ymdLd(raw.start_date)
  if (raw && 'end_date' in raw) grant.endDate = ymdLd(raw.end_date)
  return grant
}
function genPersonJsonLd(id: string, rawIn?: any): Record<string, any> {
  const raw = rawIn ?? fetchEntityLd(id).raw
  const affils: string[] = Array.isArray(raw?.affiliations) ? raw.affiliations.map(String) : []
  const person: Record<string, any> = {
    '@context': 'https://schema.org',
    '@type': 'Person',
    'http://purl.org/dc/terms/conformsTo': {
      '@id': 'https://bioschemas.org/profiles/Person/0.3-DRAFT',
      '@type': 'CreativeWork',
    },
    url: `${LD_SITE}/hall-of-fame/${id}/`,
    mainEntityOfPage: `${LD_SITE}/hall-of-fame/${id}/`,
    name: fetchNameLd(id),
    image: `https://avatars.githubusercontent.com/${id}`,
    description: raw?.bio ? String(raw.bio) : 'A contributor to the GTN project.',
    memberOf: [GTN_ORG_LD, ...affils.map((o) => genOrgJsonLd(o))],
  }
  if (raw?.orcid) {
    const orc = `https://orcid.org/${String(raw.orcid).replace(/^https:\/\/orcid\.org\//, '')}`
    person.identifier = orc
    person['@id'] = orc
  }
  return person
}
/** to_pfo_jsonld (jekyll-jsonld.rb L227): person > grant > org. */
function toPfoJsonLd(id: string): Record<string, any> {
  const key = String(id)
  if (Object.prototype.hasOwnProperty.call(RAW_CONTRIBUTORS_LD, key) || (data as any).contributors?.[key])
    return genPersonJsonLd(key)
  if (Object.prototype.hasOwnProperty.call(RAW_GRANTS_LD, key)) return genGrantJsonLd(key)
  return genOrgJsonLd(key)
}
function ymdLd(v: any): string {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10)
  const m = String(v ?? '').match(/^(\d{4}-\d{2}-\d{2})/)
  return m ? m[1] : ''
}
const materialFmCacheLd = new Map<string, Record<string, any>>()
function materialFmLd(topic: string, slug: string): Record<string, any> {
  const key = `${topic}/${slug}`
  if (materialFmCacheLd.has(key)) return materialFmCacheLd.get(key)!
  let fm: Record<string, any> = {}
  for (const name of ['tutorial.md', 'slides.html']) {
    try {
      fm = parseFrontmatter(
        fs.readFileSync(path.join(root, 'topics', topic, 'tutorials', slug, name), 'utf8'),
      ).fm || {}
      break
    } catch {}
  }
  materialFmCacheLd.set(key, fm)
  return fm
}
/** EDAM terms + objectives + funding ids over program/pathway tutorials,
 *  mirroring generate_event_jsonld/generate_learning_pathway_jsonld:
 *  skip custom entries (Ruby: `tutorial.key?('custom')`, plus nil-topic
 *  fetch misses), collect material edam_ontology/objectives/funding. */
function programMaterialsLd(sections: any): {
  about: any[]
  teaches: string[]
  funder: any[]
  funding: any[]
} {
  const edam = new Map<string, any>()
  const teaches: string[] = []
  const funderIds: string[] = []
  const grantIds: string[] = []
  if (Array.isArray(sections)) {
    for (const section of sections) {
      if (!section || typeof section !== 'object' || !Array.isArray(section.tutorials)) continue
      for (const t of section.tutorials) {
        if (!t || typeof t !== 'object' || t.custom !== undefined || t.type === 'custom') continue
        const topic = typeof t.topic === 'string' ? t.topic.trim() : ''
        const name = typeof t.name === 'string' ? t.name.trim() : ''
        if (!topic || !name) continue
        const fm = materialFmLd(topic, name)
        for (const term of Array.isArray(fm.edam_ontology) ? fm.edam_ontology.map(String) : []) {
          if (!edam.has(term))
            edam.set(term, {
              '@type': 'DefinedTerm',
              '@id': `http://edamontology.org/${term}`,
              inDefinedTermSet: 'http://edamontology.org',
              termCode: term,
            })
        }
        if (Array.isArray(fm.objectives))
          for (const o of fm.objectives) if (o != null) teaches.push(String(o))
        for (const fid of idsOfGen(fm.contributions?.funding)) {
          if (Object.prototype.hasOwnProperty.call(RAW_GRANTS_LD, fid)) {
            if (!grantIds.includes(fid)) grantIds.push(fid)
          } else if (!funderIds.includes(fid)) funderIds.push(fid)
        }
      }
    }
  }
  return {
    about: [...edam.values()],
    teaches,
    funder: funderIds.map((x) => toPfoJsonLd(x)),
    funding: grantIds.map((x) => toPfoJsonLd(x)),
  }
}
function syllabusSectionsLd(sections: any): any[] | undefined {
  if (!Array.isArray(sections)) return undefined
  const out = sections
    .filter((s: any) => s && typeof s === 'object' && s.section != null)
    .map((s: any) => ({
      '@type': 'Syllabus',
      name: String(s.section),
      description: s.description != null ? String(s.description) : null,
    }))
  return out.length ? out : undefined
}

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
    const authorIds =
      'contributors' in fm ? idsOfGen(fm.contributors) : idsOfGen(fm.contributions?.authorship)
    // Hall-of-fame pages (generated stubs hall-of-fame/<id>/index.md):
    // author-page.rb titles them "GTN Contributor: <name>".
    const hofMatch = page.match(/^hall-of-fame\/([^/]+)\/(?:index\.html)?$/)
    const hofId = hofMatch ? hofMatch[1] : ''
    const dcTitle = hofId ? `GTN Contributor: ${fetchNameLd(hofId) || titleRaw}` : titleRaw
    const dc: [string, string, (string | undefined)?][] = [
      ['DC.identifier', 'https://github.com/galaxyproject/training-material'],
      ['DC.type', 'text'],
      ['DC.title', dcTitle],
      ['DC.publisher', 'Galaxy Training Network'],
    ]
    if (gd?.mod || gd?.pub) dc.push(['DC.date', String(gd.mod || gd.pub)])
    // VitePress mergeHead dedupes <meta> by name (last wins), collapsing
    // repeated DC.creator tags to one; a unique id per tag preserves
    // every creator, as on the old site.
    authorIds.forEach((id, i) => {
      const person = (data as any).contributors?.[id]
      dc.push(['DC.creator', String(person?.name || fetchNameLd(id)), `dc-creator-${i}`])
    })
    for (const [name, content, idAttr] of dc) {
      if (content) head.push(['meta', idAttr ? { name, content, id: idAttr } : { name, content }])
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
    // JSON-LD Course for events (generate_event_jsonld; _layouts/event.html
    // suppresses it for external events via `unless event.external`).
    if (layout === 'event' && !fm.external) {
      const mats = programMaterialsLd(fm.program)
      const startDate = ymdLd(fm.date_start)
      const endDate = ymdLd(fm.date_end)
      const fundingIds = idsOfGen(fm.contributions?.funding)
      const ld: Record<string, any> = {
        '@context': 'https://schema.org',
        '@type': 'Course',
        url: canonical,
        name: titleRaw,
        keywords: Array.isArray(fm.tags) ? fm.tags.map(String) : [],
        description: fm.description != null ? String(fm.description) : undefined,
        about: mats.about,
        audience: fm.audience != null ? String(fm.audience) : null,
        courseMode: fm.mode != null ? String(fm.mode) : undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        organizer: idsOfGen(fm.contributions?.organisers).map((x) => toPfoJsonLd(x)),
        location: fm.location,
        teaches: mats.teaches,
        availableLanguage: ['en'],
        inLanguage: ['en'],
        funder: fundingIds
          .filter((x) => !Object.prototype.hasOwnProperty.call(RAW_GRANTS_LD, x))
          .map((x) => toPfoJsonLd(x)),
        funding: fundingIds
          .filter((x) => Object.prototype.hasOwnProperty.call(RAW_GRANTS_LD, x))
          .map((x) => toPfoJsonLd(x)),
        publisher: GTN_ORG_LD,
        provider: GTN_ORG_LD,
        syllabusSections: syllabusSectionsLd(fm.program),
      }
      if (gd?.mod) ld.dateModified = gd.mod
      if (gd?.pub) ld.datePublished = gd.pub
      if (fm.cover) {
        const c = String(fm.cover)
        ld.image = [/^https?:\/\//.test(c) ? c : `${SITE}/${c.replace(/^\//, '')}`]
      }
      let offer: Record<string, any> | undefined
      const cost = fm.cost != null ? String(fm.cost) : ''
      if (cost && cost.toLowerCase() === 'free') {
        ld.isAccessibleForFree = true
        offer = {
          '@type': 'Offer',
          price: 0,
          priceCurrency: 'EUR',
          category: 'Free',
          isAccessibleForFree: true,
        }
      } else if (cost) {
        ld.isAccessibleForFree = false
        const [price, currency] = cost.split(/\s+/)
        offer = {
          '@type': 'Offer',
          price,
          priceCurrency: currency,
          isAccessibleForFree: false,
          category: 'Paid',
        }
      }
      let courseDays = 1
      if (startDate && endDate) {
        const d = Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86400000)
        if (d >= 1) courseDays = d
      }
      ld.hasCourseInstance = [
        {
          '@type': 'CourseInstance',
          courseMode: fm.mode != null ? String(fm.mode) : undefined,
          offers: offer,
          instructor: idsOfGen(fm.contributions?.instructors).map((x) => toPfoJsonLd(x)),
          isAccessibleForFree: ld.isAccessibleForFree,
          courseSchedule: {
            '@type': 'Schedule',
            startDate: startDate || undefined,
            endDate: endDate || startDate || undefined,
            repeatCount: courseDays,
            repeatFrequency: 'daily',
          },
          courseWorkload: `P${courseDays}D`,
        },
      ]
      if (offer) ld.offers = [offer]
      const loc = fm.location
      if (loc && typeof loc === 'object' && !Array.isArray(loc) && Object.keys(loc).length > 1) {
        ld.location = {
          '@type': 'Place',
          name: loc.name != null ? String(loc.name) : undefined,
          address: {
            '@type': 'PostalAddress',
            streetAddress: loc.address != null ? String(loc.address) : null,
            addressLocality: loc.city != null ? String(loc.city) : null,
            addressRegion: loc.region != null ? String(loc.region) : null,
            postalCode: loc.postcode != null ? String(loc.postcode) : null,
            addressCountry: loc.country != null ? String(loc.country) : null,
          },
        }
      }
      head.push(['script', { type: 'application/ld+json' }, JSON.stringify(ld)])
    }
    // JSON-LD BlogPosting for news posts (generate_news_jsonld).
    if (layout === 'news') {
      // ctx.content is the full SSR layout; extract the article body
      // (the <div> inside the vp-doc main container) to mirror Jekyll's
      // page.content used by generate_news_jsonld.
      let bodyHtml = String((ctx as any).content || '').replace(/ data-v-[a-z0-9]+/g, '')
      const docStart = bodyHtml.indexOf('class="vp-doc _')
      if (docStart > -1) {
        const innerStart = bodyHtml.indexOf('<div>', docStart)
        if (innerStart > -1) {
          let depth = 0
          let end = -1
          const tagRe = /<\/?div\b[^>]*>/g
          tagRe.lastIndex = innerStart
          let tm: RegExpExecArray | null
          while ((tm = tagRe.exec(bodyHtml))) {
            if (tm[0].startsWith('</')) depth--
            else depth++
            if (depth === 0) {
              end = tm.index
              break
            }
          }
          if (end > innerStart) bodyHtml = bodyHtml.slice(innerStart + 5, end)
        }
      }
      const excerpt = bodyHtml.slice(0, 101).replace(/\n/g, ' ')
      const fileDate = (srcPage.match(/(\d{4}-\d{2}-\d{2})-/) || [])[1] || ''
      const datePublished = ymdLd(fm.date) || fileDate || gd?.pub || ''
      const ld: Record<string, any> = {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        url: canonical,
        name: titleRaw,
        headline: excerpt,
        keywords: Array.isArray(fm.tags) ? fm.tags.map(String) : [],
        description: excerpt,
        articleBody: bodyHtml,
        datePublished: datePublished || undefined,
        dateModified: gd?.mod || datePublished || undefined,
        author: authorIds.map((x) => toPfoJsonLd(x)),
        publisher: GTN_ORG_LD,
        // Ruby omits baseurl here ("#{site.url}#{page.url}"); mirrored.
        mainEntityOfPage: {
          '@type': 'WebPage',
          '@id': `https://training.galaxyproject.org${canonicalPath}`,
        },
        image: {
          '@type': 'ImageObject',
          width: 60,
          height: 60,
          url: '/training-material/assets/images/GTN-60px.png',
        },
        ...A11Y_LD,
      }
      head.push(['script', { type: 'application/ld+json' }, JSON.stringify(ld)])
    }
    // JSON-LD Course for learning pathways
    // (generate_learning_pathway_jsonld).
    if (layout === 'learning-pathway') {
      const mats = programMaterialsLd(fm.pathway)
      const offer = {
        '@type': 'Offer',
        price: 0,
        priceCurrency: 'EUR',
        category: 'Free',
        isAccessibleForFree: true,
      }
      const ld: Record<string, any> = {
        '@context': 'https://schema.org',
        '@type': 'Course',
        url: canonical,
        name: `Learning Pathway ${titleRaw}`,
        keywords: Array.isArray(fm.tags) ? fm.tags.map(String) : [],
        description: fm.description != null ? String(fm.description) : undefined,
        about: mats.about,
        audience: fm.audience != null ? String(fm.audience) : null,
        teaches: mats.teaches,
        availableLanguage: ['en'],
        inLanguage: ['en'],
        funder: mats.funder,
        funding: mats.funding,
        publisher: GTN_ORG_LD,
        provider: GTN_ORG_LD,
        syllabusSections: syllabusSectionsLd(fm.pathway),
        isAccessibleForFree: true,
        offers: [offer],
        hasCourseInstance: [
          {
            '@type': 'CourseInstance',
            courseMode: 'online',
            offers: offer,
            isAccessibleForFree: true,
          },
        ],
      }
      if (gd?.mod) ld.dateModified = gd.mod
      if (gd?.pub) ld.datePublished = gd.pub
      if (fm.cover) {
        const c = String(fm.cover)
        ld.image = [/^https?:\/\//.test(c) ? c : `${SITE}/${c.replace(/^\//, '')}`]
      }
      head.push(['script', { type: 'application/ld+json' }, JSON.stringify(ld)])
    }
    // JSON-LD person/org/grant for hall-of-fame pages (to_pfo_jsonld via
    // contributor_index/contributor_card layouts). Person pages exist as
    // VP pages; org/grant HoF pages are not generated by the VP scan
    // (generate-data.ts emits persons only), so this branch currently
    // fires for persons and is ready for org/grant pages if generated.
    if (hofId && (page.startsWith('hall-of-fame/') || page === `hall-of-fame/${hofId}/index.html`)) {
      head.push(['script', { type: 'application/ld+json' }, JSON.stringify(toPfoJsonLd(hofId))])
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
