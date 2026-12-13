// Vite plugin entry: wires the transform into VitePress, plus the
// build step that copies referenced absolute assets into dist.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { execSync, spawn } from 'node:child_process'
import type { Plugin } from 'vite'
import { scanSite, parseFrontmatter, parseYamlTolerant, colourTagHex, onlyTopics } from '../../gtn-scan.ts'
import { dedupeFrontmatter } from './liquid.ts'
import { expandLiquid } from './expand.ts'
import { fenceMask, KNOWN_TAGS } from './sanitize.ts'

// Page-level components injected by the transform() injection block
// below (feedback/search/privacy pages): register them so
// escapeUnknownTags leaves their tags intact during expansion.
for (const t of ['feedbackembed', 'searchlauncher', 'dataprivacyprefs', 'themeprefs']) KNOWN_TAGS.add(t)
import type { Ctx } from './types.ts'

/** Jekyll `page.dir`: directory portion of page.url (trailing slash).
 *  Content links like `{{ site.baseurl }}{{ page.dir }}workflows/x.ga`
 *  resolved to `/training-materialworkflows/x.ga` while fm.dir was unset. */
function setPageDir(fm: Record<string, any>): void {
  if (fm.dir === undefined && typeof fm.url === 'string' && fm.url.includes('/')) {
    fm.dir = fm.url.slice(0, fm.url.lastIndexOf('/') + 1)
  }
}

/** The gtn_stats snippet's site.* collections/filters are not modelled
 *  by expandLiquid (renders all-zero tiles, both compact/full branches).
 *  On markdown pages replace the snippet tag with the real component. */
function replaceGtnStatsSnippet(text: string): string {
  return text.replace(/\{%\s*snippet\s+faqs\/gtn\/gtn_stats\.md\b[^%]*?%\}/g, (m) =>
    /compact\s*=\s*(?:"true"|'true'|true\b)/.test(m)
      ? '<StatsDashboard compact />'
      : '<StatsDashboard />',
  )
}

/** Deck/plain variant of the stats replacement: a Vue component cannot
 *  render inside static remark decks, so emit the scan totals as text. */
function replaceGtnStatsSnippetPlain(
  text: string,
  data: ReturnType<typeof scanSite>,
): string {
  const t = (data as any).totals || {}
  return text.replace(
    /\{%\s*snippet\s+faqs\/gtn\/gtn_stats\.md\b[^%]*?%\}/g,
    `**Galaxy Training Network in numbers:** ${t.tutorials ?? ''} tutorials · ${t.topics ?? ''} topics · ${t.contributors ?? ''} contributors`,
  )
}

/** Assemble a `layout: faq-page` body, mirroring _layouts/faq-page.html:
 *  authored index files are frontmatter-only stubs; the layout lists
 *  every `layout: faq` snippet under snippets_dir (default: the page's
 *  own directory), grouped by `area`, each rendered as a tip box,
 *  plus (for tutorial pages) the two general Galaxy FAQs, an optional
 *  cited bibliography, and the support buttons. */
function buildFaqPageBody(
  root: string,
  fm: Record<string, any>,
  relSlash: string,
): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const escAttr = (s: string) => esc(s).replace(/"/g, '&quot;')
  const snippetsDir = fm.snippets_dir
    ? String(fm.snippets_dir).replace(/^\//, '').replace(/\/$/, '')
    : path.posix.dirname(relSlash)
  const files: string[] = []
  const walk = (dirRel: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(path.join(root, dirRel), { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const r = `${dirRel}/${e.name}`
      if (e.isDirectory()) walk(r)
      else if (e.isFile() && e.name.endsWith('.md') && e.name !== 'index.md') files.push(r)
    }
  }
  walk(snippetsDir)
  type FaqItem = { path: string; title: string; description?: string; area?: string; url: string }
  const faqs: FaqItem[] = []
  for (const rel of files) {
    try {
      const { fm: f } = parseFrontmatter(
        dedupeFrontmatter(fs.readFileSync(path.join(root, rel), 'utf8')),
      )
      if (String(f.layout || '') !== 'faq') continue
      faqs.push({
        path: rel,
        title: String(f.title || path.basename(rel, '.md')),
        description: f.description ? String(f.description) : undefined,
        area: f.area ? String(f.area) : undefined,
        url: '/' + rel.replace(/\.md$/, '.html'),
      })
    } catch {}
  }
  let sorted: FaqItem[]
  if (Array.isArray(fm.area_order) && fm.area_order.length) {
    sorted = fm.area_order.flatMap((a: any) => faqs.filter((q) => q.area === String(a)))
  } else {
    sorted = [...faqs]
      .sort((x, y) => x.title.localeCompare(y.title))
      .sort((x, y) => {
        if (x.area === y.area) return 0
        if (!x.area) return -1
        if (!y.area) return 1
        return String(x.area).localeCompare(String(y.area))
      })
  }
  const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s)
  const parts: string[] = []
  let started = false
  let prevArea: string | undefined
  for (const q of sorted) {
    if (!started || q.area !== prevArea) {
      if (!q.area) {
        parts.push('<h3 id="tutorial-faqs"><a href="#tutorial-faqs">Tutorial Questions</a></h3>\n<hr>')
      } else {
        parts.push(`<h3 id="${esc(q.area)}"><a href="#${esc(q.area)}">${esc(cap(q.area))}</a></h3>\n<hr>`)
      }
      prevArea = q.area
      started = true
    }
    parts.push(
      `<h4 class="faq-area"> ${esc(q.title)} <a href="/training-material${q.url}" aria-label="Open FAQ: ${escAttr(q.title)}"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a> </h4>`,
    )
    if (q.description) parts.push(q.description)
    parts.push(`{% snippet ${q.path} box_type="tip" %}`)
  }
  if (relSlash.includes('/tutorials/')) {
    parts.push(
      '<h3 id="general-faqs"><a href="#general-faqs">General Questions</a></h3>\n<hr>',
      '<h4 class="faq-area"> Can\'t find one of the tools for this tutorial? <a href="/training-material/faqs/galaxy/tools_missing.html" aria-label="Open FAQ: Can\'t find one of the tools for this tutorial?"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a> </h4>',
      '{% snippet faqs/galaxy/tools_missing.md %}',
      '<h4 class="faq-area"> Running into an error? <a href="/training-material/faqs/galaxy/analysis_troubleshooting.html" aria-label="Open FAQ: Running into an error?"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></a> </h4>',
      '{% snippet faqs/galaxy/analysis_troubleshooting.md %}',
    )
  }
  if (fm.cited) {
    parts.push('<h2 id="bibliography">References</h2>\n\n{% bibliography --cited %}')
  }
  // NOTE: no <br>/<hr> raw HTML here — inside a markdown paragraph that
  // nesting is invalid (<hr> closes the <p>), the browser re-parents it
  // pre-hydration, and Vue drops the mismatched paragraph (buttons lost).
  parts.push(
    '---\n\n<h5>Still have questions?</h5>\n\n' +
      '<a class="gtn-btn" href="https://gitter.im/Galaxy-Training-Network/Lobby" target="_blank" rel="noopener">Gitter Chat Support</a> ' +
      '<a class="gtn-btn gtn-btn-alt" href="https://help.galaxyproject.org" target="_blank" rel="noopener">Galaxy Help Forum</a>',
  )
  return parts.join('\n\n') + '\n'
}

const DECK_DEST_RE = /\/slides(_[A-Z]+)*\.html(?:[?#].*)?$/
const ASSET_DEST_RE = /\.(ga|json|zip|gz|bib|tsv|csv|pdf|ipynb|Rmd)(?:[?#].*)?$/i

/** Post-expand link repair for markdown pages (fence-aware):
 *  1. `]( /training-material/... )` dests (space after paren) and
 *     reference-link definitions escaped expandLiquid's base-strip, so
 *     VitePress doubled the base — strip it here (VP re-adds it for
 *     page links; deck/asset reference usages become anchors).
 *  2. Markdown links to slides decks (static files, not VP pages) and
 *     to non-page assets (.ga etc., which VP rewrites to `.ga.html`)
 *     become raw HTML anchors VitePress leaves alone; deck anchors
 *     also get target="_blank" so the SPA router does not intercept
 *     the click and 404 on the non-page route.
 *  3. Raw-HTML href/src="/..." lost the /training-material base in
 *     expandLiquid's strip (VP only re-bases markdown links, not raw
 *     HTML) — restore it; deck anchors get target="_blank". */
function fixProseLinks(text: string, pageDir = '', absRefs?: Set<string>): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  // Reference-link definitions (`[ref]: /dest`): expandLiquid's strip
  // misses them, so VitePress doubles the base; deck/asset defs also
  // need their full-reference usages `[text][ref]` rewritten below.
  const refDefs = new Map<string, string>()
  lines.forEach((line, idx) => {
    if (mask.has(idx)) return
    const m = line.match(/^\s{0,3}\[([^\]]+)\]:\s*(\/\S+)/)
    if (m) refDefs.set(m[1].trim().toLowerCase(), m[2])
  })
  const refAnchor = (ref: string): string | null => {
    const dest = refDefs.get(ref.trim().toLowerCase())
    if (!dest) return null
    const pathPart = dest.split(/[?#]/)[0]
    const isDeck = DECK_DEST_RE.test(pathPart)
    if (!isDeck && !ASSET_DEST_RE.test(pathPart)) return null
    const href = dest.startsWith('/training-material/') ? dest : '/training-material' + dest
    return isDeck ? `${href}" target="_blank` : href
  }
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      let l = line.replace(/(\]\(\s*)\/training-material\//g, '$1/')
      l = l.replace(/^(\s{0,3}\[[^\]]+\]:\s*)\/training-material\//, '$1/')
      l = l.replace(/\[([^\]]+)\]\[([^\]]+)\]/g, (m, linkText, ref) => {
        const anchored = refAnchor(ref)
        return anchored ? `<a href="${anchored}">${linkText}</a>` : m
      })
      l = l.replace(
        /(?<!!)\[([^\]]+)\]\(\s*(\/[^\s)]*?)\s*((?:"[^"]*"|'[^']*')?)\s*\)/g,
        (m, linkText, dest, titleRaw) => {
          const pathPart = dest.split(/[?#]/)[0]
          const isDeck = DECK_DEST_RE.test(pathPart)
          const isAsset = ASSET_DEST_RE.test(pathPart)
          if (!isDeck && !isAsset) return m
          const href = dest.startsWith('/training-material/')
            ? dest
            : '/training-material' + dest
          const title = titleRaw
            ? ` title="${String(titleRaw).replace(/^["']|["']$/g, '').replace(/"/g, '&quot;')}"`
            : ''
          return `<a href="${href}"${title}${isDeck ? ' target="_blank"' : ''}>${linkText}</a>`
        },
      )
      // Relative asset dests (./workflows/x.ga, homework/y.ipynb):
      // VitePress would rewrite them to .html; resolve to absolute
      // /training-material/ URLs as download anchors instead.
      l = l.replace(
        /(?<!!)\[([^\]]+)\]\(\s*((?:\.\.\/|\.\/)?(?:[\w.-]+\/)*[\w.-]+\.(?:ga|ipynb|Rmd|bib|json|tsv|csv|pdf|zip|gz))([?#][^)\s]*)?\s*((?:"[^"]*"|'[^']*')?)\s*\)/g,
        (m, label, dest, suffix, titleRaw) => {
          const joined = path.posix.normalize(path.posix.join(pageDir || '.', dest))
          if (joined.startsWith('../') || joined === '..') return m
          absRefs?.add(joined)
          const title = titleRaw
            ? ` title="${String(titleRaw).replace(/^["']|["']$/g, '').replace(/"/g, '&quot;')}"`
            : ''
          return `<a href="/training-material/${joined}${suffix || ''}"${title} download>${label}</a>`
        },
      )
      l = l.replace(/(\b(?:href|src)=")\/(?!\/|training-material\/)/g, '$1/training-material/')
      l = l.replace(/<a\b([^>]*?)>/gi, (m, attrs: string) => {
        const hrefM = attrs.match(/\bhref\s*=\s*"([^"]*)"|\bhref\s*=\s*'([^']*)'/i)
        const href = hrefM ? hrefM[1] ?? hrefM[2] ?? '' : ''
        if (!/\/slides(_[A-Z]+)*\.html(?:[?#]|$)/.test(href)) return m
        if (/\btarget\s*=/i.test(attrs)) return m
        return `<a${attrs} target="_blank">`
      })
      return l
    })
    .join('\n')
}

const IMAGE_DEST_RE = /\.(png|jpe?g|gif|svg|webp|avif|ico|bmp)(?:[?#].*)?$/i

/** Sparse-checkout tolerance: markdown image/asset destinations whose
 *  target file is absent from this tree (excluded topic in a sparse
 *  checkout) would fail Vite's import resolution and kill the build.
 *  Rewrite those to raw HTML with absolute /training-material/ URLs
 *  (broken-image degradation in sparse, correct in full builds where
 *  the copy plugin emits the asset). Existing files are untouched so
 *  Vite keeps bundling/hashing them. Fence-aware like fixProseLinks. */
function fixMissingAssets(text: string, fileDir: string, root: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines)
  const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      return line.replace(
        /(!?)\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g,
        (m, bang, label, dest) => {
          if (/^(https?:)?\/\//.test(dest) || dest.startsWith('data:') || dest.startsWith('#')) return m
          const clean = dest.split(/[?#]/)[0]
          if (!IMAGE_DEST_RE.test(clean) && !ASSET_DEST_RE.test(clean)) return m
          let rootRel: string
          if (clean.startsWith('/training-material/')) rootRel = clean.slice('/training-material/'.length)
          else if (clean.startsWith('/')) rootRel = clean.slice(1)
          else
            rootRel = path
              .relative(root, path.resolve(fileDir, clean))
              .split(path.sep)
              .join('/')
          if (rootRel.startsWith('../') || rootRel === '..') return m
          if (fs.existsSync(path.join(root, rootRel))) return m
          const abs = '/training-material/' + rootRel
          return bang
            ? `<img src="${escAttr(abs)}" alt="${escAttr(label)}">`
            : `<a href="${escAttr(abs)}">${label}</a>`
        },
      )
    })
    .join('\n')
}

/** Deck bodies are rendered by remark on a standalone page (no
 *  VitePress base rewriting): root-relative links/images must carry
 *  the /training-material base explicitly. */
function prefixDeckBaseLinks(text: string): string {
  return text
    .replace(/(\]\()(\/(?!\/|training-material\/))/g, '$1/training-material/')
    .replace(/(\bhref=")(\/(?!\/|training-material\/))/g, '$1/training-material/')
    .replace(/(\bsrc=")(\/(?!\/|training-material\/))/g, '$1/training-material/')
}

/** Files whose authored HTML crosses markdown boundaries in ways Vue's
 *  template parser rejects; balanceHtml repair pass applies to these. */
const REPAIR_FILES = new Set([
  'topics/admin/tutorials/wireguard-headscale/tutorial.md',
  'topics/contributing/tutorials/admin-knitting/tutorial.md',
  'topics/contributing/tutorials/create-new-tutorial-content/tutorial.md',
  'topics/contributing/tutorials/fair-by-design/tutorial.md',
  'topics/dev/tutorials/tool-generators-advanced/tutorial.md',
  'topics/visualisation/tutorials/circos/tutorial.md',
  'topics/introduction/tutorials/galaxy-intro-ngs-data-managment/tutorial.md',
  'topics/metabolomics/tutorials/lcms-dataprocessing/tutorial.md',
  'topics/microbiome/tutorials/pathogen-detection-from-nanopore-foodborne-data/tutorial.md',
  'topics/single-cell/tutorials/scrna-preprocessing/tutorial.md',
  'topics/teaching/tutorials/experiences/tutorial.md',
  'topics/transcriptomics/tutorials/ref-based/tutorial_DE.md',
  'topics/transcriptomics/tutorials/ref-based/tutorial_ES.md',
  'topics/transcriptomics/tutorials/ref-based/tutorial_IT.md',
  'topics/galaxy-interface/tutorials/collections/tutorial.md',
  'topics/single-cell/tutorials/scrna-case_monocle3-rstudio/preamble.md',
  'topics/climate/tutorials/jupytergis_collaboration/tutorial.md',
  'topics/ecology/tutorials/PAMPA-toolsuite-tutorial/tutorial.md',
])

export function gtnMdPlugin(root: string) {
  let isProd = false
  const plugin: Plugin & {
    absRefs: Set<string>
    notebooks: Map<
      string,
      { fm: Record<string, any>; text: string; dir: string; byline: string; lastModified: string }
    >
  } = {
    name: 'gtn-md',
    enforce: 'pre',
    absRefs: new Set<string>(),
    notebooks: new Map(),
    configResolved(config) {
      isProd = config.mode === 'production'
    },

    transform(code: string, id: string) {
      const relSlashPre = path.relative(root, id).split(path.sep).join('/')
      // Slides decks: authored slides*.html (remark) -> full deck HTML,
      // mirroring _layouts/base_slides.html + tutorial_slides.html.
      if (/\/slides(_[A-Z]+)*\.html$/.test('/' + relSlashPre) && relSlashPre.startsWith('topics/')) {
        const data = scanSite(root)
        code = dedupeFrontmatter(code)
        const { fm, body } = parseFrontmatter(code)
        if (!fm.url) fm.url = '/' + relSlashPre
        setPageDir(fm)
        const ctx: Ctx = {
          fm,
          vars: {},
          includeParams: {},
          fileDir: path.dirname(id),
          citedKeys: [],
          servers: (data as any).serversFull,
        }
        const expanded = prefixDeckBaseLinks(
          expandLiquid(replaceGtnStatsSnippetPlain(body, data), ctx, data, root, 0, plugin.absRefs),
        )
        for (const a of [
          'assets/js/remark-latest.min.js',
          'assets/js/clipboard.min.js',
          'assets/css/slides.gen.css',
          'assets/css/themes.gen.css',
          'assets/fontawesome/css/all.min.css',
          'assets/images/GTNLogo1000.png',
          'assets/images/GTN-60px.png',
        ]) plugin.absRefs.add(a)
        for (const p of [fm.logo, fm.small_logo]) {
          const s = String(p || '').trim()
          if (s && s !== 'GTN' && !/^https?:\/\//.test(s)) plugin.absRefs.add(s.replace(/^\//, ''))
        }
        return { code: buildSlidesDeck(fm, expanded, relSlashPre, data), map: null }
      }
      if (!id.endsWith('.md')) return null
      const rel = path.relative(root, id)
      if (
        rel.startsWith('node_modules') ||
        rel.startsWith('.vitepress') ||
        rel.startsWith('.git') ||
        rel.startsWith('_site')
      )
        return null

      const data = scanSite(root)
      code = dedupeFrontmatter(code)
      const { fm, body } = parseFrontmatter(code)
      if (!fm.url) fm.url = '/' + rel.replace(/\.md$/, '.html')
      setPageDir(fm)
      const ctx: Ctx = {
        fm,
        vars: {},
        includeParams: {},
        fileDir: path.dirname(id),
        citedKeys: [],
        repair:
          REPAIR_FILES.has(rel.split(path.sep).join('/')) ||
          /\/slides(-plain)?(_[A-Z]+)*\.md$/.test(rel.split(path.sep).join('/')),
        servers: (data as any).serversFull,
      }

      // Index pages whose bodies are pure Liquid listings in Jekyll:
      // keep authored intro text, swap the listing for a component.
      let workBody = body
      const relSlash = rel.split(path.sep).join('/')
      const trimHead = (head: string) => {
        const lines = head.split('\n')
        while (lines.length) {
          const last = lines[lines.length - 1].trim()
          if (
            last === '' ||
            /^<(div|section|ul|ol|span)[\s>]/.test(last) ||
            /^<!--/.test(last) ||
            /^#{1,6}\s/.test(last)
          ) {
            lines.pop()
            continue
          }
          break
        }
        return lines.join('\n')
      }
      if (relSlash === 'news.md') {
        const cut = workBody.indexOf('{% for')
        if (cut >= 0) workBody = trimHead(workBody.slice(0, cut)) + '\n\n<NewsIndex />\n'
      } else if (relSlash === 'events/index.md') {
        const cut = workBody.indexOf('{% assign upcoming_events')
        if (cut >= 0) workBody = trimHead(workBody.slice(0, cut)) + '\n\n<EventsIndex />\n'
      } else if (relSlash === 'learning-pathways/index.md') {
        const cut = workBody.indexOf('{% for path in pathways_science')
        if (cut >= 0) workBody = trimHead(workBody.slice(0, cut)) + '\n\n<PathwaysIndex />\n'
      } else if (relSlash === 'stats/index.md') {
        const cut = workBody.indexOf('{% assign tutorials')
        if (cut >= 0) workBody = trimHead(workBody.slice(0, cut)) + '\n\n<StatsDashboard />\n'
      } else if (String(fm.layout || fm.gtn_layout || '') === 'faq-page') {
        // Frontmatter-only stub: Jekyll's faq-page layout assembles the
        // listing (local FAQ snippets + general FAQs for tutorials).
        workBody = buildFaqPageBody(root, fm, relSlash)
      } else if (relSlash === 'feedback.md') {
        // Authored body is a Chart.js dashboard over site.data.feedback
        // (not modelled by the scan); keep its intro sentiment, swap the
        // dashboard for the generic (unattributed) feedback form link.
        workBody =
          'Aggregation of feedback submitted using the embed feedback form at the bottom of tutorials. Thank you everyone who submitted feedback!\n\n' +
          'The detailed per-topic and per-tutorial feedback charts are available on the legacy site during the migration.\n\n<FeedbackEmbed />\n'
      } else if (relSlash === 'search.md') {
        // Authored body is a Lunr page over search.json; VitePress local
        // search replaces it — keep the URL working via a launcher button.
        workBody =
          'Search GTN tutorials and FAQs using the site search (or press Ctrl+K anywhere on the site).\n\n<SearchLauncher />\n'
      } else if (relSlash === 'user/privacy.md') {
        // Keep the authored prose; swap the three inline-<script> widgets
        // (opt-out selects + storage dumps) for the Vue component.
        const plausibleCut = workBody.indexOf('Opt out from plausible:')
        const sentryCut = workBody.indexOf('### Sentry')
        const sentryOptCut = workBody.indexOf('Opt out from sentry:')
        const settingsCut = workBody.indexOf('## Settings')
        const storageCut = workBody.indexOf('### LocalStorage')
        if (
          plausibleCut >= 0 &&
          sentryCut > plausibleCut &&
          sentryOptCut > sentryCut &&
          settingsCut > sentryOptCut &&
          storageCut > settingsCut
        ) {
          workBody =
            trimHead(workBody.slice(0, plausibleCut)) +
            '\n\nOpt out from plausible:\n\n<DataPrivacyPrefs part="plausible" />\n\n' +
            trimHead(workBody.slice(sentryCut, sentryOptCut)) +
            '\n\nOpt out from sentry:\n\n<DataPrivacyPrefs part="sentry" />\n\n' +
            trimHead(workBody.slice(settingsCut, storageCut)) +
            '\n\n<DataPrivacyPrefs part="storage" />\n'
        }
      } else if (relSlash === 'user/theme.md') {
        // Keep authored prose/headings; swap inline <select>/<script>
        // preference widgets for the Vue component (same storage keys).
        const colourCut = workBody.indexOf('<select')
        const fontsCut = workBody.indexOf('## Fonts')
        const fontSelectCut = fontsCut >= 0 ? workBody.indexOf('<select', fontsCut) : -1
        if (colourCut >= 0 && fontsCut > colourCut && fontSelectCut > fontsCut) {
          workBody =
            workBody.slice(0, colourCut).trimEnd() +
            '\n\n<ThemePrefs part="brightness" />\n\n' +
            workBody.slice(fontsCut, fontSelectCut).trimEnd() +
            '\n\n<ThemePrefs part="fonts" />\n'
        }
      }
      // gtn_stats snippet (embedded by about.md etc.): its site.*
      // collections are not modelled by expandLiquid, so swap the tag
      // for the component before expansion.
      workBody = replaceGtnStatsSnippet(workBody)
      if (relSlash === 'faqs/gtn/gtn_stats.md') workBody = '<StatsDashboard />\n'

      // Missing-asset tolerance (sparse checkouts) is dev/subset-only:
      // production builds let Vite fail on unresolved imports instead.
      let text = fixProseLinks(
        expandLiquid(workBody, ctx, data, root, 0, plugin.absRefs),
        path.posix.dirname(relSlash),
        plugin.absRefs,
      )
      if (!isProd) text = fixMissingAssets(text, path.dirname(id), root)

      // Rename layout -> gtn_layout (VitePress reserves `layout: home|doc|page`).
      const fmMatch = code.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)
      const fmText = fmMatch ? fmMatch[0] : ''
      // (keep VitePress-native layouts intact so home/doc/page render)
      let newFm = fmText.replace(/^layout:(?!\s*home\s*$)/m, 'gtn_layout:')

      // Hide VitePress prev/next pagers on custom-layout pages (they render
      // mid-page, e.g. on learning pathways); home keeps its native layout.
      const layoutVal = String(fm.gtn_layout || fm.layout || '').trim()
      if (fmMatch && layoutVal && layoutVal !== 'home') {
        const pn: string[] = []
        if (!/^prev:/m.test(fmText)) pn.push('prev: false')
        if (!/^next:/m.test(fmText)) pn.push('next: false')
        if (pn.length) newFm = newFm.replace(/\n---\s*$/, `\n${pn.join('\n')}\n---\n`)
      }

      // FAQ listing pages carry no authored title; mirror Jekyll's
      // og-title ("FAQs / <Tutorial> / <Topic>", reversed for <title>).
      if (fmMatch && layoutVal === 'faq-page' && !fm.title) {
        const parts = relSlash.split('/')
        const topicSlug = parts[0] === 'topics' ? parts[1] : ''
        const topicTitle = (data as any).topics?.[topicSlug]?.title
        const tutSlug =
          parts[0] === 'topics' && parts[2] === 'tutorials' ? parts[3] : ''
        const tutTitle = tutSlug
          ? ((data as any).tutorialsByTopic?.[topicSlug] || []).find(
              (t: any) => t.slug === tutSlug,
            )?.title
          : undefined
        const og: string[] = []
        if (topicTitle) og.push(String(topicTitle))
        if (tutTitle) og.push(String(tutTitle))
        og.push(
          relSlash.startsWith('faqs/gtn/')
            ? 'GTN FAQs'
            : relSlash.startsWith('faqs/galaxy/')
              ? 'Galaxy FAQs'
              : 'FAQs',
        )
        const pageTitle = og.reverse().join(' / ')
        newFm = newFm.replace(/\n---\s*$/, `\ntitle: ${JSON.stringify(pageTitle)}\n---\n`)
      }

      // Tutorial asset/citation facts for header/footer components.
      const gl0 = String(fm.gtn_layout || fm.layout || '')
      if (gl0 === 'tutorial_hands_on' && fmText.startsWith('---')) {
        const extra: string[] = []
        const uniqueCites = [...new Set(ctx.citedKeys)]
        if (uniqueCites.length) extra.push(`gtn_citations: ${JSON.stringify(uniqueCites)}`)
        // Tool ids from {% tool %} tags, for the admin install section.
        // Forms in the wild: {% tool [Name](id-or-toolshed-path) %} (the
        // Jekyll scan only counted these), {% tool "id" %}, {% tool id="..." %},
        // and plain single-token {% tool fastp %}. Multi-word plain tags
        // carry a display name, not an id, and are skipped.
        const toolIds: string[] = []
        const seenTools = new Set<string>()
        for (const m of body.matchAll(/\{%-?\s*tool\s+([^%]+?)\s*-?%\}/g)) {
          const inner = m[1].trim()
          let toolId = ''
          const link = inner.match(/\[[^\]]*\]\(([^)]*)\)/)
          const idAttr = inner.match(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)')/)
          const quoted = inner.match(/^["']([^"']+)["']/)
          if (link) toolId = link[1].trim()
          else if (idAttr) toolId = (idAttr[1] ?? idAttr[2] ?? '').trim()
          else if (quoted) toolId = quoted[1].trim()
          else if (/^\S+$/.test(inner)) toolId = inner
          toolId = toolId.replace(/^["']|["']$/g, '').trim()
          if (toolId && !seenTools.has(toolId)) {
            seenTools.add(toolId)
            toolIds.push(toolId)
          }
        }
        if (toolIds.length) extra.push(`gtn_tools: ${JSON.stringify(toolIds)}`)
        const wfDir = path.join(path.dirname(id), 'workflows')
        let workflows: string[] = []
        try {
          workflows = fs
            .readdirSync(wfDir)
            .filter((f) => f.endsWith('.ga'))
            .sort()
        } catch {}
        if (workflows.length) {
          extra.push(`gtn_workflows: ${JSON.stringify(workflows)}`)
          for (const f of workflows) {
            plugin.absRefs.add(path.relative(root, path.join(wfDir, f)).split(path.sep).join('/'))
          }
        }
        if (fs.existsSync(path.join(path.dirname(id), 'faqs', 'index.md'))) {
          extra.push(`gtn_has_faqs: true`)
        }
        if (fs.existsSync(path.join(path.dirname(id), 'slides.html'))) {
          extra.push(`gtn_has_slides: true`)
        }
        const gd = (data as any).gitDates?.[relSlash]
        if (gd) {
          extra.push(`gtn_pub: ${JSON.stringify(gd.pub)}`)
          extra.push(`gtn_mod: ${JSON.stringify(gd.mod)}`)
        }
        if (extra.length) {
          newFm = newFm.replace(/\n---\s*$/, `\n${extra.join('\n')}\n---\n`)
        }
      }
      let out = newFm + text

      // Inject topic landing component for topic index pages.
      const gl = (fm.gtn_layout || fm.layout) as string | undefined
      if (gl && ['topic', 'community', 'topic-maintainer'].includes(gl) && fm.topic_name) {
        out += `\n\n<TopicLanding topicName="${fm.topic_name}" />\n`
      }

      // Collect notebook tutorials for ipynb/Rmd emission at build time
      // (mirrors Jekyll's notebook generators in _plugins/notebook*.rb).
      // The byline mirrors Gtn::Contributors.construct_byline: authors
      // are fm.contributors if present, else contributions.authorship
      // (see contributors.rb get_authors), named via the contributor
      // scan and linked to the hall of fame.
      if (fm.notebook) {
        const authorEntries: any[] =
          (fm.contributors as any[]) ||
          (fm.contributions?.authorship as any[]) ||
          []
        const byline = authorEntries
          .map((x: any) => {
            const id = String(typeof x === 'object' && x !== null ? x.userid ?? x.id ?? '' : x)
            if (!id) return ''
            const person =
              (data.contributors as any)[id] ||
              Object.values(data.contributors as any).find(
                (c: any) => String(c?.id || '').toLowerCase() === id.toLowerCase(),
              ) ||
              // Ruby's fetch_name searches contributors merged with
              // grants/organisations; here orgs live in funders.
              ((data as any).funders as any[])?.find(
                (c: any) => String(c?.id || '').toLowerCase() === id.toLowerCase(),
              )
            const name = String(person?.name || id)
            return `[${name}](https://training.galaxyproject.org/hall-of-fame/${id}/)`
          })
          .filter(Boolean)
          .join(', ')
        plugin.notebooks.set(relSlash, {
          fm,
          text,
          dir: relSlash.slice(0, relSlash.lastIndexOf('/') + 1),
          byline,
          lastModified: String((data as any).gitDates?.[relSlash]?.mod || ''),
        })
      }

      return { code: out, map: null }
    },

    configureServer(server: any) {
      server.middlewares.use((req: any, res: any, next: any) => {
        const url: string = req.url || ''
        const clean = url.split('?')[0].replace(/^\/training-material\//, '')
        if (/^topics\/.*\/slides(_[A-Z]+)*\.html$/.test(clean)) {
          try {
            const html = renderDeckForFile(root, plugin, clean)
            if (html) {
              res.setHeader('Content-Type', 'text/html; charset=utf-8')
              res.end(html)
              return
            }
          } catch (e) {
            // Not silent: a throwing deck used to fall through to the
            // SPA 404 page with no trace in the dev log.
            console.error(`[gtn] failed to render slides deck for ${clean}:`, e)
          }
        }
        next()
      })
    },

    generateBundle() {
      // Slides decks (source .html files are emitted as rendered decks)
      const walkSlides = (dir: string, acc: string[] = []): string[] => {
        let entries: fs.Dirent[]
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true })
        } catch {
          return acc
        }
        for (const e of entries) {
          if (e.name === 'node_modules' || e.name.startsWith('.')) continue
          const p = path.join(dir, e.name)
          if (e.isDirectory()) walkSlides(p, acc)
          else if (/^slides(_[A-Z]+)*\.html$/.test(e.name)) acc.push(p)
        }
        return acc
      }
      // Subset builds (GTN_ONLY_TOPIC) exclude other topics' pages via
      // srcExclude, but this walk ignores that and emitted orphan decks
      // for every topic on disk (their slides-plain pages were excluded,
      // so deck footnote links 404'd in the subset dist). Filter here.
      const onlyDeckTopics = onlyTopics()
      // Referenced decks from excluded topics (prerequisite slides
      // linked from included tutorials) are in absRefs: still
      // render those, else the copy plugin would emit the raw
      // authored slides.html (frontmatter/Liquid) verbatim.
      // absRefs captures are messy (extensionless deck links,
      // trailing punctuation), so normalize before matching.
      const normRefSet = new Set(
        [...plugin.absRefs].map((s) =>
          s
            .split(/[?#]/)[0]
            .replace(/^\.?\//, '')
            .replace(/^training-material\//, '')
            .replace(/[.,;:]+$/, ''),
        ),
      )
      for (const file of walkSlides(path.join(root, 'topics'))) {
        const relSlash = path.relative(root, file).split(path.sep).join('/')
        if (
          onlyDeckTopics &&
          !onlyDeckTopics.includes(relSlash.split('/')[1]) &&
          !normRefSet.has(relSlash) &&
          !normRefSet.has(relSlash.replace(/\.html$/, ''))
        )
          continue
        const html = renderDeckForFile(root, plugin, relSlash)
        if (html) this.emitFile({ type: 'asset', fileName: relSlash, source: html })
      }
      for (const [relSlash, nb] of plugin.notebooks) {
        // Jekyll named files {topic_id}-{tutorial_id} from the page
        // URL path segments (dir.split('/')[-3] / [-1]); authored fm
        // has no top-level topic_name (it is nested under
        // follow_up_training), so derive both from the path.
        const dirParts = nb.dir.split('/').filter(Boolean)
        const topic = dirParts[1] || nb.fm.topic_name || 'tutorial'
        const slug = dirParts[3] || relSlash.split('/').slice(-2, -1)[0]
        const base = `${topic}-${slug}`
        const opts: NbOpts = {
          fm: nb.fm,
          byline: nb.byline,
          dir: nb.dir,
          root,
          url: String(nb.fm.url || ''),
          lastModified: nb.lastModified,
        }
        // Jekyll's notebook-jupyter generator emitted the ipynb pair
        // for every notebook language (r included, albeit with the
        // 'etadata' typo leaving it kernel-less); notebook-rmarkdown
        // additionally emitted the .Rmd for language: r. Mirror that:
        // ipynb pair always, .Rmd (+ bibliography) only for r.
        this.emitFile({
          type: 'asset',
          fileName: `${nb.dir}${base}.ipynb`,
          source: mdToIpynb(nb.text, false, opts),
        })
        this.emitFile({
          type: 'asset',
          fileName: `${nb.dir}${base}-course.ipynb`,
          source: mdToIpynb(nb.text, true, opts),
        })
        if (String(nb.fm.notebook?.language || '').toLowerCase() === 'r') {
          this.emitFile({
            type: 'asset',
            fileName: `${nb.dir}${base}.Rmd`,
            source: mdToRmd(nb.text, opts),
          })
          // The Rmd YAML references {topic}-{slug}.bib (Jekyll never
          // actually emitted it: prod returns 404); emit the tutorial
          // bibliography under that name so the download is usable.
          const bibPath = path.join(root, nb.dir, 'tutorial.bib')
          if (fs.existsSync(bibPath)) {
            this.emitFile({
              type: 'asset',
              fileName: `${nb.dir}${base}.bib`,
              source: fs.readFileSync(bibPath),
            })
          }
        }
      }
    },
  }
  return plugin
}

/**
 * Notebook emission, mirroring the Jekyll generators in
 * _plugins/notebook.rb (+ notebook-jupyter.rb / notebook-rmarkdown.rb)
 * as closely as the post-expansion text allows. Key original rules:
 *  - Segmentation (convert_notebook_markdown): only fences whose
 *    language is the notebook language (+ bash for python) open code
 *    cells; every other fence (other languages, fences inside boxes)
 *    stays in the markdown segment and its language tag is stripped.
 *    Empty segments between fences are kept as empty cells.
 *  - A metadata cell (title/byline/license/questions/objectives/
 *    time estimation) is unshifted first, a Key Points + feedback
 *    cell appended last; segment ids are cell-{n} in order.
 *  - Language fixes before rendering: python prefixes bash code-cell
 *    lines with `!`, r strips a leading %%R line, bash strips %%bash,
 *    sql prepends %%sql to each code cell (unless it loads the ext).
 *  - Markdown cells get metadata {editable:false, collapsed:false};
 *    code cells metadata.attributes.classes = [language]. (Ruby wrote
 *    data[2] instead of data2[2], so production files carry the
 *    document's third line there instead of the language; we emit the
 *    intended language, which is also what fixPythonNotebook checks.)
 *  - Solutions: with-solutions wraps them in <details>/<summary>;
 *    the course version was meant to hide them (display:none) — in
 *    production a shallow-clone bug makes both files identical. We
 *    implement the intended display:none (identical segmentation).
 *  - Images were embedded as base64 data URIs (png/jpg/svg) with an
 *    absolute-URL fallback; $ was escaped to &#36; in markdown cells.
 * Deviations forced by the VitePress pipeline: the Jekyll input was
 * raw authored markdown rendered to HTML by kramdown, so production
 * markdown cells hold HTML strings; ours hold markdown source (the
 * post-expansion text is already liquid-free: {% tool %} spans,
 * {% icon %} tags, boxes as <GtnBox>, includes expanded). Kernelspecs
 * follow the intended Ruby values (Ruby's `etadata` typo left r
 * kernel-less and python/sql with empty metadata in production).
 */
interface NbOpts {
  fm: Record<string, any>
  byline: string
  dir: string
  root: string
  url: string
  lastModified: string
}

const NB_SITE = 'https://training.galaxyproject.org/training-material'
// ICONS / ICONS_FA from notebook.rb
const NB_BOX_EMOJI: Record<string, string> = {
  tip: '💡',
  'code-in': '⌨️',
  'code-out': '🖥',
  question: '❓',
  solution: '👁',
  warning: '⚠️',
  comment: '💬',
  feedback: '⁉️',
  details: '💬',
  hands_on: '✏️',
}
const NB_FA_EMOJI: Record<string, string> = {
  'far fa-keyboard': '⌨️',
  'fas fa-laptop-code': '🖥',
  'far fa-comment-dots': '💬',
  'fas fa-info-circle': '💬',
  'far fa-comments': '⁉️',
  'fas fa-pencil-alt': '✏️',
  'far fa-question-circle': '❓',
  'far fa-eye': '👁',
  'far fa-lightbulb': '💡',
  'fas fa-exclamation-triangle': '⚠️',
  'fas fa-wrench': '',
}
// metadata/lang/en.yml box labels
const NB_BOX_LABELS_EN: Record<string, string> = {
  tip: 'Tip',
  hands_on: 'Hands On',
  agenda: 'Agenda',
  'code-in': 'Code In',
  'code-out': 'Code Out',
  comment: 'Comment',
  details: 'Details',
  solution: 'Solution',
  warning: 'Warning',
  question: 'Question',
  feedback: 'Feedback',
  overview: 'Overview',
}
const nbLabelCache = new Map<string, Record<string, string>>()

function nbNormType(t: string): string {
  return t === 'hands-on' ? 'hands_on' : t
}

function nbBoxLabels(opts: NbOpts): Record<string, string> {
  const lang = String(opts.fm.lang || 'en').toLowerCase()
  const cached = nbLabelCache.get(lang)
  if (cached) return cached
  const labels = { ...NB_BOX_LABELS_EN }
  if (lang && lang !== 'en') {
    try {
      const yml = fs.readFileSync(path.join(opts.root, 'metadata/lang', `${lang}.yml`), 'utf8')
      for (const type of Object.keys(labels)) {
        const key = type === 'hands_on' ? 'hands-on' : type
        const m = yml.match(new RegExp(`^${key}:\\s*(?:"([^"]+)"|'([^']+)'|([^\\n#]+))\\s*$`, 'm'))
        if (m) labels[type] = (m[1] || m[2] || m[3]).trim()
      }
    } catch {}
  }
  nbLabelCache.set(lang, labels)
  return labels
}

function nbBoxHeading(type: string, title: string, labels: Record<string, string>): string {
  const norm = nbNormType(type)
  const label =
    labels[norm] || labels[type] || norm.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase())
  const emoji = NB_BOX_EMOJI[norm] || NB_BOX_EMOJI[type] || ''
  return `### ${emoji ? emoji + ' ' : ''}${label}${title ? ': ' + title : ''}`
}

function nbDecodeTitle(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
}

/** Ruby cell source shape: lines verbatim, "\n"-terminated except last. */
function splitCellLines(s: string): string[] {
  if (s === '') return []
  const arr = s.split('\n')
  return arr.map((l, i) => (i < arr.length - 1 ? l + '\n' : l))
}

function nbLanguage(opts: NbOpts): string {
  return String(opts.fm.notebook?.language || 'python').toLowerCase()
}

function nbAcceptedLangs(opts: NbOpts): string[] {
  const lang = nbLanguage(opts)
  return lang === 'python' ? [lang, 'bash'] : [lang]
}

/** Resolve an image/link destination for notebook use. Images embed
 *  as base64 data URIs in ipynb (png/jpg/svg, as Jekyll did); other
 *  destinations become absolute production URLs. In Rmd mode relative
 *  destinations are kept (the .Rmd sits next to the tutorial), only
 *  root-relative ones are absolutized. */
function nbResolveDest(dest: string, opts: NbOpts, mode: 'ipynb' | 'rmd', image: boolean): string {
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(dest) || /^(?:data:|mailto:|tel:|#)/i.test(dest)) {
    return dest.startsWith('//') ? 'https:' + dest : dest
  }
  const m = dest.match(/^([^?#]*)([\s\S]*)?$/)
  const p = (m?.[1] || dest).trim()
  const suffix = m?.[2] || ''
  if (!p) return dest
  let rootRel: string
  if (p.startsWith('/training-material/')) rootRel = p.slice('/training-material/'.length)
  else if (p.startsWith('/')) rootRel = p.slice(1)
  else {
    if (mode === 'rmd') return dest
    rootRel = path.posix.normalize(opts.dir + p)
  }
  if (rootRel === '..' || rootRel.startsWith('../')) return dest
  if (image && mode === 'ipynb') {
    const lower = rootRel.toLowerCase()
    const mime = lower.endsWith('.png')
      ? 'image/png'
      : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
        ? 'image/jpeg'
        : lower.endsWith('.svg')
          ? 'image/svg+xml'
          : ''
    if (mime) {
      const file = path.join(opts.root, rootRel)
      try {
        if (fs.statSync(file).isFile()) {
          return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`
        }
      } catch {}
    }
  }
  return `${NB_SITE}/${rootRel}${suffix}`
}

/** Inline transforms for one non-fence markdown line: tool/workflow/
 *  citation/icon spans (already expanded by expandLiquid) flattened
 *  to text, <img> tags to markdown images, destinations absolutized
 *  (or embedded), and — ipynb only — $ escaped as &#36;. */
function nbInline(line: string, opts: NbOpts, mode: 'ipynb' | 'rmd'): string {
  let l = line
  // <img ...> -> markdown image
  l = l.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = tag.match(/\bsrc\s*=\s*"([^"]*)"|\bsrc\s*=\s*'([^']*)'/i)
    if (!src) return tag
    const alt = tag.match(/\balt\s*=\s*"([^"]*)"|\balt\s*=\s*'([^']*)'/i)
    const resolved = nbResolveDest(src[1] ?? src[2] ?? '', opts, mode, true)
    return `![${alt?.[1] ?? alt?.[2] ?? ''}](${resolved})`
  })
  // FontAwesome icons (with the visually-hidden companion span that
  // expandLiquid emits) -> emoji, mirroring notebook.rb ICONS_FA.
  l = l.replace(
    /<i class="([^"]+)"[^>]*><\/i>(?:<span class="visually-hidden">[^<]*<\/span>)?/g,
    (_m, cls) => NB_FA_EMOJI[String(cls).trim()] ?? '',
  )
  l = l.replace(/<span class="visually-hidden">[^<]*<\/span>/g, '')
  l = l.replace(/<span class="gtn-icon-missing">([^<]*)<\/span>/g, '$1')
  // {% tool %} / {% workflow %} spans -> bold text (+ version text)
  const flattenStrong = (inner: string) =>
    inner
      .replace(/<i\b[^>]*><\/i>/g, '')
      .replace(/<strong>(.*?)<\/strong>/g, '**$1**')
      .trim()
  l = l.replace(/<span class="(?:tool|workflow)"[^>]*>(.*?)<\/span>/g, (_m, inner) =>
    flattenStrong(String(inner)),
  )
  // {% cite %} spans: ipynb keeps the human label, Rmd wants @key
  l = l.replace(/<span class="citation">(.*?)<\/span>/g, (_m, inner) => {
    const s = String(inner)
    if (mode === 'rmd') {
      const key = s.match(/href="#([^"]+)"/)?.[1] || s.replace(/<[^>]*>/g, '').trim().replace(/^@/, '')
      return key ? `@${key}` : s.replace(/<[^>]*>/g, '')
    }
    return s.replace(/<[^>]*>/g, '')
  })
  // Markdown images (before links so the link regex can skip them)
  l = l.replace(
    /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+(?:"([^"]*)"|'([^']*)'))?\s*\)/g,
    (_m, alt, dest, t1, t2) => {
      const resolved = nbResolveDest(String(dest), opts, mode, true)
      const title = t1 ?? t2
      return title && !resolved.startsWith('data:') ? `![${alt}](${resolved} "${title}")` : `![${alt}](${resolved})`
    },
  )
  // Markdown links
  l = l.replace(
    /(?<!!)\[([^\]]+)\]\(\s*([^)\s]+)((?:\s+(?:"[^"]*"|'[^']*'))?)\s*\)/g,
    (_m, text, dest, titleRaw) => `[${text}](${nbResolveDest(String(dest), opts, mode, false)}${titleRaw || ''})`,
  )
  // Reference-link definitions
  l = l.replace(
    /^(\s{0,3}\[[^\]]+\]:\s*)(\S+)(.*)$/,
    (_m, pre, dest, rest) => `${pre}${nbResolveDest(String(dest), opts, mode, false)}${rest}`,
  )
  // Raw HTML href/src root-relative -> absolute production URL
  const absolutizeAttr = (dest: string) =>
    dest.startsWith('/training-material/')
      ? `https://training.galaxyproject.org${dest}`
      : `${NB_SITE}${dest}`
  l = l
    .replace(/(\b(?:href|src)=")(\/[^"]*)"/g, (_m, pre, dest) => `${pre}${absolutizeAttr(String(dest))}"`)
    .replace(/(\b(?:href|src)=')(\/[^']*)'/g, (_m, pre, dest) => `${pre}${absolutizeAttr(String(dest))}'`)
  if (mode === 'ipynb') l = l.replace(/\$/g, '&#36;')
  return l
}

const NB_SOLUTION_DETAILS_OPEN =
  '<br/><details style="border: 2px solid #B8C3EA; margin: 1em 0.2em;padding: 0.5em; cursor: pointer;"><summary>👁 View solution</summary>'
const NB_HIDDEN_OPEN = '<div style="display:none">'

/** Process one markdown segment (fence-aware): <GtnBox> blocks become
 *  box headings (ipynb) / pandoc fenced divs (Rmd), solutions become
 *  <details> (or hidden in the course version), agenda boxes are
 *  hidden (ipynb) / dropped (Rmd, as group_doc_by_first_char does),
 *  and language tags on fences that stay in the segment are stripped
 *  (Ruby's gsub of ```lang -> ```). */
function nbProcessMarkdown(text: string, opts: NbOpts, mode: 'ipynb' | 'rmd', course: boolean): string {
  const labels = nbBoxLabels(opts)
  const accepted = mode === 'ipynb' ? nbAcceptedLangs(opts) : []
  const out: string[] = []
  const stack: string[] = []
  let inFence = false
  let skipAgenda = 0
  const openReplacement = (type: string, title: string, ownLine: boolean): string[] => {
    const norm = nbNormType(type)
    if (mode === 'rmd') {
      return [`:::{.${type}}`, '', nbBoxHeading(type, title, labels), '']
    }
    if (norm === 'solution') {
      const lines = [course ? NB_HIDDEN_OPEN : NB_SOLUTION_DETAILS_OPEN]
      if (title) lines.push('', `**Solution: ${title}**`)
      return lines
    }
    if (norm === 'agenda') return [NB_HIDDEN_OPEN]
    if (ownLine) return [nbBoxHeading(type, title, labels)]
    const label = labels[norm] || type
    return [`**${label}${title ? ': ' + title : ''}**`]
  }
  const closeReplacement = (type: string): string => {
    const norm = nbNormType(type)
    if (mode === 'rmd') return ':::'
    if (norm === 'solution') return course ? '</div>' : '</details>'
    if (norm === 'agenda') return '</div>'
    return ''
  }
  for (const line of text.split('\n')) {
    if (skipAgenda) {
      if (/^\s*<GtnBox[\s>]/.test(line)) skipAgenda++
      else if (/^\s*<\/GtnBox>/.test(line)) {
        skipAgenda--
        if (skipAgenda === 0) out.push('')
      }
      continue
    }
    if (!inFence && /^\s{0,3}```/.test(line)) {
      inFence = true
      if (mode === 'rmd' && /^\s{0,3}```[Rr](?:\s|$)/.test(line)) {
        out.push('```{r}')
      } else {
        const fm2 = line.match(/^(\s{0,3})```([^\s`]*)\s*$/)
        if (fm2 && accepted.includes(fm2[2].toLowerCase())) out.push(`${fm2[1]}\`\`\``)
        else out.push(line)
      }
      continue
    }
    if (inFence) {
      out.push(line)
      if (/^\s{0,3}```\s*$/.test(line)) inFence = false
      continue
    }
    const own = line.match(/^\s*<GtnBox\s+type="([^"]+)"(?:\s+title="([^"]*)")?\s*>\s*$/)
    if (own) {
      const type = own[1]
      const title = nbDecodeTitle(own[2] || '').trim()
      if (mode === 'rmd' && nbNormType(type) === 'agenda') {
        skipAgenda = 1
        continue
      }
      stack.push(type)
      out.push(...openReplacement(type, title, true))
      continue
    }
    if (/^\s*<\/GtnBox>\s*$/.test(line)) {
      out.push(closeReplacement(stack.pop() || ''))
      continue
    }
    let l = line
    if (l.includes('<GtnBox') || l.includes('</GtnBox>')) {
      l = l
        .replace(/<GtnBox\s+type="([^"]+)"(?:\s+title="([^"]*)")?\s*>/g, (_m, t, ti) => {
          stack.push(String(t))
          return openReplacement(String(t), nbDecodeTitle(String(ti || '')).trim(), false).join('\n')
        })
        .replace(/<\/GtnBox>/g, () => closeReplacement(stack.pop() || ''))
    }
    out.push(nbInline(l, opts, mode))
  }
  return out.join('\n')
}

function nbTrimEdges(lines: string[]): string[] {
  const a = [...lines]
  while (a.length && a[0].trim() === '') a.shift()
  while (a.length && a[a.length - 1].trim() === '') a.pop()
  return a
}

function nbPlainTitle(opts: NbOpts): string {
  return String(opts.fm.title || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function nbMetadataCellSource(opts: NbOpts): string[] {
  const fm = opts.fm
  const license = fm.license || 'CC-BY'
  const list = (xs: any) =>
    (Array.isArray(xs) ? xs : []).map((x: any) => `- ${String(x)}\n`)
  const header = [
    '<div style="border: 2px solid #8A9AD0; margin: 1em 0.2em; padding: 0.5em;">\n\n',
    `# ${nbPlainTitle(opts)}\n`,
    '\n',
    `by ${opts.byline}\n`,
    '\n',
    `${license} licensed content from the [Galaxy Training Network](https://training.galaxyproject.org/)\n`,
    '\n',
    '**Objectives**\n',
    '\n',
    ...list(fm.questions),
    '\n',
    '**Objectives**\n',
    '\n',
    ...list(fm.objectives),
    '\n',
    `**Time Estimation: ${fm.time_estimation ?? ''}**\n`,
    '\n',
    '</div>\n',
  ]
  const processed = nbProcessMarkdown(header.join(''), opts, 'ipynb', false)
  return splitCellLines(nbTrimEdges(processed.split('\n')).join('\n'))
}

function nbFinalCellSource(opts: NbOpts): string[] {
  const kps: any[] = Array.isArray(opts.fm.key_points) ? opts.fm.key_points : []
  return [
    '# Key Points\n\n',
    ...kps.map((k: any) => `- ${String(k)}\n`),
    '\n# Congratulations on successfully completing this tutorial!\n\n',
    `Please [fill out the feedback on the GTN website](https://training.galaxyproject.org/training-material${opts.url}#feedback) and check there for further resources!\n`,
  ]
}

function nbKernelMetadata(lang: string): Record<string, any> {
  switch (lang) {
    case 'bash':
      return {
        kernelspec: { display_name: 'Bash', language: 'bash', name: 'bash' },
        language_info: {
          codemirror_mode: 'shell',
          file_extension: '.sh',
          mimetype: 'text/x-sh',
          name: 'bash',
        },
      }
    case 'r':
      // Intended fixRNotebook values (production lost them to the
      // `notebook['etadata']` typo, leaving metadata {}).
      return {
        kernelspec: { display_name: 'R', language: 'R', name: 'r' },
        language_info: {
          codemirror_mode: 'r',
          file_extension: '.r',
          mimetype: 'text/x-r-source',
          name: 'R',
          pygments_lexer: 'r',
          version: '4.1.0',
        },
      }
    default:
      // python (and sql, whose %%sql magic runs in a python kernel).
      // Production left these {} (fixPythonNotebook/fixSqlNotebook set
      // no kernelspec); a python3 kernelspec is what Jupyter expects.
      return {
        kernelspec: { display_name: 'Python 3', language: 'python', name: 'python3' },
        language_info: {
          codemirror_mode: 'ipython3',
          file_extension: '.py',
          mimetype: 'text/x-python',
          name: 'python',
          pygments_lexer: 'ipython3',
        },
      }
  }
}

/** Markdown -> .ipynb mirroring _plugins/notebook.rb
 *  convert_notebook_markdown + notebook-jupyter.rb. */
function mdToIpynb(md: string, courseVersion: boolean, opts: NbOpts): string {
  const lang = nbLanguage(opts)
  const accepted = nbAcceptedLangs(opts)
  type Seg = { type: 'markdown' | 'code'; lang: string; lines: string[] }
  const segs: Seg[] = []
  let buf: string[] = []
  let inCode = false
  let codeLang = ''
  let mdFence = false
  let boxDepth = 0
  for (const line of md.split('\n')) {
    if (!inCode && boxDepth === 0 && !mdFence) {
      const m = line.match(/^\s{0,3}```([^\s`]*)\s*$/)
      if (m && accepted.includes(m[1].toLowerCase())) {
        segs.push({ type: 'markdown', lang: '', lines: buf })
        buf = []
        inCode = true
        codeLang = m[1]
        continue
      }
    }
    if (inCode) {
      if (/^\s{0,3}```\s*$/.test(line)) {
        segs.push({ type: 'code', lang: codeLang, lines: buf })
        buf = []
        inCode = false
        codeLang = ''
      } else {
        buf.push(line)
      }
      continue
    }
    buf.push(line)
    if (!mdFence && /^\s{0,3}```/.test(line)) mdFence = true
    else if (mdFence && /^\s{0,3}```\s*$/.test(line)) mdFence = false
    else if (!mdFence) {
      if (/^\s*<GtnBox[\s>]/.test(line)) boxDepth++
      else if (/^\s*<\/GtnBox>/.test(line)) boxDepth = Math.max(0, boxDepth - 1)
    }
  }
  segs.push({ type: inCode ? 'code' : 'markdown', lang: codeLang, lines: buf })

  const cells: any[] = [
    {
      id: 'metadata',
      cell_type: 'markdown',
      metadata: { editable: false, collapsed: false },
      source: nbMetadataCellSource(opts),
    },
  ]
  segs.forEach((seg, idx) => {
    if (seg.type === 'code') {
      let body = [...seg.lines]
      const segLang = seg.lang.toLowerCase()
      if (lang === 'python' && segLang === 'bash') {
        body = body.map((l) => (l.trim() === '' || l.startsWith('!') ? l : `!${l}`))
      } else if (lang === 'r' && body[0]?.trim() === '%%R') {
        body = body.slice(1)
      } else if (lang === 'bash' && body[0]?.trim() === '%%bash') {
        body = body.slice(1)
      } else if (
        lang === 'sql' &&
        body[0]?.trim() !== '%%sql' &&
        !body.join('\n').includes('load_ext')
      ) {
        body = ['%%sql', ...body]
      }
      cells.push({
        id: `cell-${idx}`,
        cell_type: 'code',
        execution_count: null,
        metadata: { attributes: { classes: [seg.lang], id: '' } },
        outputs: [],
        source: splitCellLines(body.join('\n')),
      })
    } else {
      const processed = nbProcessMarkdown(seg.lines.join('\n'), opts, 'ipynb', courseVersion)
      cells.push({
        id: `cell-${idx}`,
        cell_type: 'markdown',
        metadata: { editable: false, collapsed: false },
        source: splitCellLines(nbTrimEdges(processed.split('\n')).join('\n')),
      })
    }
  })
  cells.push({
    id: 'final-ending-cell',
    cell_type: 'markdown',
    metadata: { editable: false, collapsed: false },
    source: nbFinalCellSource(opts),
  })
  return JSON.stringify(
    { cells, metadata: nbKernelMetadata(lang), nbformat: 4, nbformat_minor: 5 },
    null,
    2,
  )
}

/** Markdown -> .Rmd mirroring _plugins/notebook.rb render_rmarkdown:
 *  group_doc_by_first_char's blockquote->::: conversion becomes
 *  <GtnBox>->::: here (agenda boxes dropped, as there), {% icon %}
 *  tags are already emoji-mapped by nbInline, ```R becomes ```{r},
 *  and the YAML header + Introduction/References/Key Points framing
 *  matches the original. */
function mdToRmd(md: string, opts: NbOpts): string {
  const body = nbTrimEdges(nbProcessMarkdown(md, opts, 'rmd', false).split('\n')).join('\n')
  const dirParts = opts.dir.split('/').filter(Boolean)
  const bibliography =
    dirParts.length >= 4 ? `${dirParts[1]}-${dirParts[3]}.bib` : 'tutorial.bib'
  const license = opts.fm.license || 'CC-BY'
  const author = `${opts.byline}, ${license} licensed content from the [Galaxy Training Network](https://training.galaxyproject.org/)`
  const outputBlock = [
    '  html_notebook:',
    '    toc: true',
    '    toc_depth: 2',
    '    css: gtn.css',
    '    toc_float:',
    '      collapsed: false',
    '      smooth_scroll: false',
    '  word_document:',
    '    toc: true',
    '    toc_depth: 2',
    '    latex_engine: xelatex',
    '  pdf_document:',
    '    toc: true',
    '    toc_depth: 2',
    '    latex_engine: xelatex',
    '  html_document:',
    '    toc: true',
    '    toc_depth: 2',
    '    css: gtn.css',
    '    toc_float:',
    '      collapsed: false',
    '      smooth_scroll: false',
  ]
  const yaml = [
    `title: ${JSON.stringify(nbPlainTitle(opts))}`,
    `author: ${JSON.stringify(author)}`,
    `bibliography: ${JSON.stringify(bibliography)}`,
    'output:',
    ...outputBlock,
    `date: ${JSON.stringify(opts.lastModified)}`,
    'link-citations: true',
    'anchor_sections: true',
    'code_download: true',
  ].join('\n')
  const kps: any[] = Array.isArray(opts.fm.key_points) ? opts.fm.key_points : []
  return [
    '---',
    yaml,
    '---',
    '# Introduction',
    '',
    body,
    '',
    '# References',
    '',
    '<div id="refs"></div>',
    '',
    '# Key Points',
    ...(kps.length ? ['', ...kps.map((k: any) => `- ${String(k)}`)] : []),
    '',
    '# Congratulations on successfully completing this tutorial!',
    '',
    `Please [fill out the feedback on the GTN website](https://training.galaxyproject.org/training-material${opts.url}#feedback) and check there for further resources!`,
    '',
  ].join('\n')
}

/** Minimal deterministic ZIP writer (STORE, no compression, no
 *  external deps) for RO-Crate emission. DOS timestamps fixed at
 *  2024-01-01 so output is byte-stable for unchanged inputs. */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()
function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
function zipStore(files: { name: string; data: Buffer }[]): Buffer {
  const chunks: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  // 2024-01-01 00:00:00 DOS date/time: ((2024-1980)<<9)|(1<<5)|1, time 0
  const dosDate = ((2024 - 1980) << 9) | (1 << 5) | 1
  const dosTime = 0
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8')
    const crc = crc32(f.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // version needed
    local.writeUInt16LE(0x800, 6) // UTF-8 filename flag
    local.writeUInt16LE(0, 8) // STORE
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(f.data.length, 18)
    local.writeUInt32LE(f.data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    chunks.push(local, nameBuf, f.data)
    const cen = Buffer.alloc(46)
    cen.writeUInt32LE(0x02014b50, 0)
    cen.writeUInt16LE(20, 4)
    cen.writeUInt16LE(20, 6)
    cen.writeUInt16LE(0x800, 8)
    cen.writeUInt16LE(0, 10)
    cen.writeUInt16LE(dosTime, 12)
    cen.writeUInt16LE(dosDate, 14)
    cen.writeUInt32LE(crc, 16)
    cen.writeUInt32LE(f.data.length, 20)
    cen.writeUInt32LE(f.data.length, 24)
    cen.writeUInt16LE(nameBuf.length, 28)
    cen.writeUInt32LE(offset, 42)
    central.push(cen, nameBuf)
    offset += 30 + nameBuf.length + f.data.length
  }
  const centralBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...chunks, centralBuf, end])
}

export function copyAbsoluteAssetsPlugin(
  root: string,
  absRefs: Set<string>,
  extraRefs: string[] = [],
  opts: { extraDirs?: string[]; news?: any[]; geojson?: string } = {},
): Plugin {
  const xmlEsc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  let isProd = false
  let isSsr = false
  let outDir = path.join(root, '.vitepress', 'dist')
  // Copied .css files must NOT enter the Rollup bundle via emitFile:
  // VitePress alpha links only the FIRST .css asset in bundle output
  // as the page stylesheet (render.ts cssChunk), and a copied file
  // (assets/css/bootstrap.min.css) sorts ahead of the generated
  // assets/style.<hash>.css, leaving every built page unstyled (dev
  // is unaffected: Vite injects CSS from JS modules). Defer CSS
  // copies to closeBundle and write them to disk directly instead.
  const deferredCss = new Map<string, string>()
  return {
    name: 'gtn-copy-assets',
    apply: 'build',
    configResolved(config: any) {
      isProd = config.mode === 'production'
      isSsr = Boolean(config.build?.ssr)
      if (!isSsr && config.build?.outDir) outDir = config.build.outDir
    },
    closeBundle() {
      if (isSsr) return
      for (const [clean, src] of deferredCss) {
        try {
          const dest = path.join(outDir, clean)
          fs.mkdirSync(path.dirname(dest), { recursive: true })
          fs.copyFileSync(src, dest)
        } catch {}
      }
    },
    generateBundle(_options: any, bundle: Record<string, any>) {
      const emitCopy = (fileName: string, src: string) => {
        const clean = path.posix.normalize(fileName.split(/[?#]/)[0])
        // Never clobber a file an earlier plugin already emitted at the
        // same path (rendered slides decks, generated notebooks): the
        // source copy would otherwise overwrite the rendered output
        // for exactly those decks that prose links reference.
        if (Object.prototype.hasOwnProperty.call(bundle, clean)) return
        // Deck sources are Jekyll templates rendered by gtnMdPlugin;
        // never copy one verbatim (raw frontmatter/Liquid deck in
        // dist). If gtnMdPlugin did not render it (excluded topic in
        // a subset build), leave it absent rather than wrong.
        if (/^topics\/.*\/slides(_[A-Z]+)*\.html$/.test(clean)) return
        if (/\.css$/i.test(clean)) deferredCss.set(clean, src)
        else this.emitFile({ type: 'asset', fileName, source: fs.readFileSync(src) })
      }
      // Video library data for videos/index.html (mirrors the
      // watch.html construction below + get_videos_for_videos_page):
      // per topic, automated_videos (video:true slides decks) and
      // manual_videos (latest recording + latest slides recording).
      // Includes draft tutorials (list_all_materials), respecting
      // subset topic filters.
      const buildVideoLibraryData = (vdata: any): Record<string, any> => {
        const libraryData: Record<string, any> = {}
        const idList = (v: any): string[] =>
          (Array.isArray(v) ? v : [])
            .map((x: any) => String(typeof x === 'object' && x !== null ? x?.userid ?? x?.id ?? '' : x))
            .filter(Boolean)
        const readPageFm = (rel: string): Record<string, any> => {
          try {
            return parseFrontmatter(dedupeFrontmatter(fs.readFileSync(path.join(root, rel), 'utf8'))).fm
          } catch {
            return {}
          }
        }
        const titleOf = (f: any): string =>
          f?.title ? String(f.title).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : ''
        const latest = (arr: any[]) =>
          [...arr].sort((a, b) => String(a?.date || '').localeCompare(String(b?.date || ''))).at(-1)
        const addMaterial = (topic: string, slug: string, liteTitle: string) => {
          const tutFm = readPageFm(`topics/${topic}/tutorials/${slug}/tutorial.md`)
          const sliFm = readPageFm(`topics/${topic}/tutorials/${slug}/slides.html`)
          const isVideo = sliFm.video === true || sliFm.video === 'true'
          const recs = Array.isArray(tutFm.recordings) ? tutFm.recordings : []
          const srecs = [
            ...(Array.isArray(tutFm.slide_recordings) ? tutFm.slide_recordings : []),
            ...(Array.isArray(sliFm.slide_recordings) ? sliFm.slide_recordings : []),
            ...(Array.isArray(sliFm.recordings) ? sliFm.recordings : []),
          ]
          if (!isVideo && !recs.length && !srecs.length) return
          const entry = (libraryData[topic] ??= {
            topic_id: topic,
            topic_name: vdata.topics?.[topic]?.title || topic,
            automated_videos: [] as any[],
            manual_videos: [] as any[],
          })
          if (isVideo) {
            const vid = `${topic}/tutorials/${slug}/slides`
            entry.automated_videos.push({
              title: titleOf(sliFm) || titleOf(tutFm) || liteTitle,
              vid,
              type: 'internal',
              speakers: ['awspolly'],
              captioners: idList(sliFm.contributions?.authorship || tutFm.contributions?.authorship || tutFm.contributors),
              cover: `https://training.galaxyproject.org/videos/topics/${vid}.mp4.png`,
            })
          }
          const pushManual = (arr: any[]) => {
            if (!arr.length) return
            const rec = latest(arr)
            if (!rec?.youtube_id) return
            entry.manual_videos.push({
              title: titleOf(sliFm) || titleOf(tutFm) || liteTitle,
              vid: String(rec.youtube_id),
              type: 'youtube',
              speakers: idList(rec.speakers),
              captioners: idList(rec.captioners),
              cover: `https://img.youtube.com/vi/${rec.youtube_id}/sddefault.jpg`,
            })
          }
          pushManual(srecs)
          pushManual(recs)
        }
        for (const [topic, lites] of Object.entries<any>(vdata.tutorialsByTopic || {})) {
          for (const lite of lites || []) addMaterial(topic, lite.slug, lite.title)
        }
        const onlyV = onlyTopics()
        let topicDirs: string[] = []
        try {
          topicDirs = fs.readdirSync(path.join(root, 'topics'))
        } catch {}
        for (const topic of topicDirs.sort()) {
          if (onlyV && !onlyV.includes(topic)) continue
          const known = new Set(((vdata.tutorialsByTopic || {})[topic] || []).map((x: any) => x.slug))
          let slugs: string[] = []
          try {
            slugs = fs.readdirSync(path.join(root, 'topics', topic, 'tutorials'))
          } catch {
            continue
          }
          for (const slug of slugs.sort()) {
            if (!known.has(slug)) addMaterial(topic, slug, slug)
          }
        }
        for (const k of Object.keys(libraryData)) {
          if (!libraryData[k].automated_videos.length) delete libraryData[k].automated_videos
          if (!libraryData[k].manual_videos.length) delete libraryData[k].manual_videos
        }
        return libraryData
      }
      // Production full builds must fail loudly on missing referenced
      // assets (sparse trees are a dev/subset workflow). Subset builds
      // (GTN_ONLY_TOPIC set) stay tolerant by design.
      const strict =
        isProd && !process.env.GTN_ONLY_TOPIC && !process.env.GTN_ONLY_TOPICS
      const missing: string[] = []
      for (const ref of new Set([...absRefs, ...extraRefs])) {
        const clean = ref.split(/[?#]/)[0]
        const src = path.join(root, clean)
        try {
          if (fs.existsSync(src) && fs.statSync(src).isFile()) {
            if (clean === 'videos/watch.html') {
              // Static copy of a Jekyll-templated page: strip frontmatter
              // and embed the data its inline script expects (mirrors
              // get_videos_for_videos_page + site.data.contributors).
              if (!Object.prototype.hasOwnProperty.call(bundle, clean)) {
                const vdata: any = scanSite(root)
                const libraryData: Record<string, any> = {}
                const idList = (v: any): string[] =>
                  (Array.isArray(v) ? v : [])
                    .map((x: any) => String(typeof x === 'object' && x !== null ? x?.userid ?? x?.id ?? '' : x))
                    .filter(Boolean)
                const readPageFm = (rel: string): Record<string, any> => {
                  try {
                    return parseFrontmatter(
                      dedupeFrontmatter(fs.readFileSync(path.join(root, rel), 'utf8')),
                    ).fm
                  } catch {
                    return {}
                  }
                }
                const titleOf = (f: any): string =>
                  f?.title ? String(f.title).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : ''
                for (const [topic, lites] of Object.entries<any>(vdata.tutorialsByTopic || {})) {
                  for (const lite of lites || []) {
                    const tutFm = lite.handsOn
                      ? readPageFm(`topics/${topic}/tutorials/${lite.slug}/tutorial.md`)
                      : {}
                    const sliFm = lite.slides
                      ? readPageFm(`topics/${topic}/tutorials/${lite.slug}/slides.html`)
                      : {}
                    const isVideo = sliFm.video === true || sliFm.video === 'true'
                    const recs = Array.isArray(tutFm.recordings) ? tutFm.recordings : []
                    const srecs = [
                      ...(Array.isArray(tutFm.slide_recordings) ? tutFm.slide_recordings : []),
                      ...(Array.isArray(sliFm.slide_recordings) ? sliFm.slide_recordings : []),
                      // Slides decks carry their recordings under
                      // fm.recordings (e.g. atac-seq slides.html);
                      // recordingsPageHtml treats those as slides
                      // recordings too.
                      ...(Array.isArray(sliFm.recordings) ? sliFm.recordings : []),
                    ]
                    if (!isVideo && !recs.length && !srecs.length) continue
                    const entry = (libraryData[topic] ??= {
                      topic_id: topic,
                      topic_name: vdata.topics?.[topic]?.title || topic,
                      automated_videos: [] as any[],
                      manual_videos: [] as any[],
                    })
                    if (isVideo) {
                      const vid = `${topic}/tutorials/${lite.slug}/slides`
                      entry.automated_videos.push({
                        title: titleOf(sliFm) || lite.title,
                        vid,
                        type: 'internal',
                        speakers: ['awspolly'],
                        captioners: idList(
                          sliFm.contributions?.authorship ||
                            tutFm.contributions?.authorship ||
                            tutFm.contributors,
                        ),
                        cover: `https://training.galaxyproject.org/videos/topics/${vid}.mp4.png`,
                      })
                    }
                    const pushManual = (arr: any[]) => {
                      if (!arr.length) return
                      const rec = [...arr]
                        .sort((a, b) => String(a?.date || '').localeCompare(String(b?.date || '')))
                        .at(-1)
                      if (!rec?.youtube_id) return
                      entry.manual_videos.push({
                        title: titleOf(sliFm) || titleOf(tutFm) || lite.title,
                        vid: String(rec.youtube_id),
                        type: 'youtube',
                        speakers: idList(rec.speakers),
                        captioners: idList(rec.captioners),
                        cover: `https://img.youtube.com/vi/${rec.youtube_id}/sddefault.jpg`,
                      })
                    }
                    pushManual(srecs)
                    pushManual(recs)
                  }
                }
                // Draft tutorials (absent from tutorialsByTopic) are
                // included by Ruby's get_videos_for_videos_page
                // (list_all_materials): add their automated/manual
                // videos too, respecting subset topic filters.
                {
                  const onlyW = onlyTopics()
                  let topicDirs: string[] = []
                  try {
                    topicDirs = fs.readdirSync(path.join(root, 'topics'))
                  } catch {}
                  for (const topic of topicDirs.sort()) {
                    if (onlyW && !onlyW.includes(topic)) continue
                    const known = new Set(
                      ((vdata.tutorialsByTopic || {})[topic] || []).map((x: any) => x.slug),
                    )
                    let slugs: string[] = []
                    try {
                      slugs = fs.readdirSync(path.join(root, 'topics', topic, 'tutorials'))
                    } catch {
                      continue
                    }
                    for (const slug of slugs.sort()) {
                      if (known.has(slug)) continue
                      const tutFm = readPageFm(`topics/${topic}/tutorials/${slug}/tutorial.md`)
                      const sliFm = readPageFm(`topics/${topic}/tutorials/${slug}/slides.html`)
                      const isVideo = sliFm.video === true || sliFm.video === 'true'
                      const recs = Array.isArray(tutFm.recordings) ? tutFm.recordings : []
                      const srecs = [
                        ...(Array.isArray(tutFm.slide_recordings) ? tutFm.slide_recordings : []),
                        ...(Array.isArray(sliFm.slide_recordings) ? sliFm.slide_recordings : []),
                        ...(Array.isArray(sliFm.recordings) ? sliFm.recordings : []),
                      ]
                      if (!isVideo && !recs.length && !srecs.length) continue
                      const entry = (libraryData[topic] ??= {
                        topic_id: topic,
                        topic_name: vdata.topics?.[topic]?.title || topic,
                        automated_videos: [] as any[],
                        manual_videos: [] as any[],
                      })
                      if (isVideo) {
                        const vid = `${topic}/tutorials/${slug}/slides`
                        entry.automated_videos.push({
                          title: titleOf(sliFm) || String(tutFm.title || slug),
                          vid,
                          type: 'internal',
                          speakers: ['awspolly'],
                          captioners: idList(
                            sliFm.contributions?.authorship || tutFm.contributions?.authorship || tutFm.contributors,
                          ),
                          cover: `https://training.galaxyproject.org/videos/topics/${vid}.mp4.png`,
                        })
                      }
                      const pushManualD = (arr: any[]) => {
                        if (!arr.length) return
                        const rec = [...arr]
                          .sort((a, b) => String(a?.date || '').localeCompare(String(b?.date || '')))
                          .at(-1)
                        if (!rec?.youtube_id) return
                        entry.manual_videos.push({
                          title: titleOf(sliFm) || titleOf(tutFm) || slug,
                          vid: String(rec.youtube_id),
                          type: 'youtube',
                          speakers: idList(rec.speakers),
                          captioners: idList(rec.captioners),
                          cover: `https://img.youtube.com/vi/${rec.youtube_id}/sddefault.jpg`,
                        })
                      }
                      pushManualD(srecs)
                      pushManualD(recs)
                    }
                  }
                }
                for (const k of Object.keys(libraryData)) {
                  if (!libraryData[k].automated_videos.length) delete libraryData[k].automated_videos
                  if (!libraryData[k].manual_videos.length) delete libraryData[k].manual_videos
                }
                const jsJson = (v: any) => JSON.stringify(v).replace(/</g, '\\u003c')
                let html = parseFrontmatter(fs.readFileSync(src, 'utf8')).body
                html = html
                  .replace(
                    /\{\{\s*site\s*\|\s*get_videos_for_videos_page\s*\|\s*jsonify\s*\}\}/g,
                    jsJson(libraryData),
                  )
                  .replace(
                    /\{\{\s*site\.data\.contributors\s*\|\s*jsonify\s*\}\}/g,
                    jsJson(vdata.contributors || {}),
                  )
                  .replace(/\{%-?\s*link\s+videos\/index\.md\s*-?%\}/g, '/training-material/videos/index.html')
                  .replace(/\{\{\s*site\.baseurl\s*\}\}/g, '/training-material')
                this.emitFile({ type: 'asset', fileName: clean, source: html })
              }
            } else if (clean === 'videos/index.html') {
              // Video library listing (linked from watch.html): the
              // authored page is a Liquid loop over
              // get_videos_for_videos_page. Render it from the same
              // library data instead of copying the raw template.
              if (!Object.prototype.hasOwnProperty.call(bundle, clean)) {
                const vdata: any = scanSite(root)
                const lib = buildVideoLibraryData(vdata)
                const badgeHtml = (idRaw: string): string => {
                  const id = String(idRaw)
                  const person = (vdata.contributors || {})[id]
                  const name = xmlEsc(String(person?.shortName || person?.name || id))
                  let avatar = `https://avatars.githubusercontent.com/${id}?s=36`
                  if (person?.avatarUrl) {
                    const a = String(person.avatarUrl)
                    avatar = /^https?:\/\//.test(a)
                      ? a.replace(/\?s=72$/, '?s=36')
                      : '/training-material/' + a.replace(/^\//, '')
                  }
                  return `<a href="/training-material/hall-of-fame/${xmlEsc(id)}/" class="contributor-badge-inline contributor-${xmlEsc(id)}"><img src="${xmlEsc(avatar)}" alt="${name} avatar" width="36" class="avatar" /> ${name}</a>`
                }
                const itemHtml = (video: any, kind: 'automated' | 'manual'): string => {
                  const href =
                    kind === 'automated'
                      ? `/training-material/videos/watch.html?v=${xmlEsc(String(video.vid))}&amp;utm_source=videos_page&amp;utm_medium=automated_video&amp;utm_campaign=`
                      : `/training-material/videos/watch.html?v=${xmlEsc(String(video.vid))}&amp;utm_source=videos_page&amp;utm_medium=manual_video&amp;utm_campaign=&amp;player=youtube`
                  const people = (kind === 'automated' ? video.captioners : video.speakers) || []
                  const badges = people.map(badgeHtml).join(' ')
                  const cover = `<div class="cover"><img src="${xmlEsc(String(video.cover || ''))}" width="200px" alt="cover"/></div>`
                  const detail = `<div><div class="title">${xmlEsc(String(video.title || ''))}</div><div class="description">${badges}</div></div>`
                  return kind === 'automated'
                    ? `<div class="pl-item"><a href="${href}">${cover}${detail}</a></div>`
                    : `<div class="pl-item"><a href="${href}">${cover}</a>${detail}</div>`
                }
                const sections = Object.keys(lib)
                  .sort()
                  .map((k) => {
                    const t = lib[k]
                    let s = `<h2 id="${xmlEsc(String(t.topic_id))}">${xmlEsc(String(t.topic_name))}</h2>\n`
                    if (t.automated_videos?.length)
                      s += `<h3>Automated Videos from Slides</h3>\n<div class="playlist">\n${t.automated_videos.map((v: any) => itemHtml(v, 'automated')).join('\n')}\n</div>\n`
                    if (t.manual_videos?.length)
                      s += `<h3>Human Recordings</h3>\n<div class="playlist">\n${t.manual_videos.map((v: any) => itemHtml(v, 'manual')).join('\n')}\n</div>\n`
                    return s
                  })
                  .join('\n')
                const intro = parseFrontmatter(fs.readFileSync(src, 'utf8')).body
                  .split(/\{%-?\s*assign\s+vids\b/)[0]
                  .trim()
                const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>GTN Video Library</title>
<style>
body{font-family:sans-serif;margin:2rem auto;max-width:1100px;padding:0 1rem}
.playlist{display:flex;flex-wrap:wrap;gap:1rem}
.pl-item{width:220px}
.pl-item img{max-width:100%}
.contributor-badge-inline img{width:36px;height:36px;border-radius:50%;vertical-align:middle}
</style>
</head>
<body>
<h1>GTN Video Library</h1>
${intro}
${sections}
</body>
</html>
`
                this.emitFile({ type: 'asset', fileName: clean, source: html })
              }
            } else {
              emitCopy(clean, src)
            }
          } else if (strict && !fs.existsSync(src)) {
            // Only real asset files count: absRefs also collects page
            // links (.html) and code-example fragments, which are not
            // source files. Files emitted by this build (.ipynb/.Rmd
            // notebooks, feeds) don't exist on disk either.
            // Strict scope: site-chrome assets under assets/ only.
            // Topic content files (workflows, images) missing in prod
            // still fail via Vite's import resolution for markdown
            // images; raw-HTML/workflow links degrade (upstream
            // content bugs, e.g. metatranscriptomics .ga references).
            const isAssetFile =
              clean.startsWith('assets/') &&
              !clean.includes('${') &&
              !clean.includes('`') &&
              /\.(png|jpe?g|gif|svg|webp|avif|ico|bmp|woff2?|ttf|otf|css|m?js)$/i.test(clean)
            if (isAssetFile) missing.push(clean)
          }
        } catch {}
      }
      if (missing.length) {
        const list = [...new Set(missing)].sort()
        throw new Error(
          `Production build: ${list.length} referenced asset(s) missing from source tree ` +
            `(sparse checkout? use the dev server or a GTN_ONLY_TOPIC subset build):\n` +
            list.slice(0, 20).join('\n') +
            (list.length > 20 ? `\n… and ${list.length - 20} more` : ''),
        )
      }
      // static directories (quiz app etc.)
      const walk = (dir: string, rel: string) => {
        let entries: fs.Dirent[]
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true })
        } catch {
          return
        }
        for (const e of entries) {
          const p = path.join(dir, e.name)
          const r = `${rel}/${e.name}`
          if (e.isDirectory()) walk(p, r)
          else if (e.isFile()) {
            try {
              emitCopy(r, p)
            } catch {}
          }
        }
      }
      for (const d of opts.extraDirs || []) walk(path.join(root, d), d)

      // Atom feed of recent news (mirrors _plugins/feeds.rb main feed)
      if (opts.news?.length) {
        const siteUrl = 'https://training.galaxyproject.org/training-material'
        const items = opts.news
          .slice(0, 20)
          .map(
            (n: any) => `  <entry>
    <title>${xmlEsc(n.title)}</title>
    <link href="${xmlEsc(siteUrl + n.url)}"/>
    <id>${xmlEsc(siteUrl + n.url)}</id>
    <updated>${n.date}T00:00:00Z</updated>
    <summary>${xmlEsc(n.excerpt || '')}</summary>
  </entry>`,
          )
          .join('\n')
        const feed = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Galaxy Training Network News</title>
  <link href="${siteUrl}/feed.xml" rel="self"/>
  <link href="${siteUrl}/news.html"/>
  <id>${siteUrl}/feed.xml</id>
  <updated>${opts.news[0].date}T00:00:00Z</updated>
${items}
</feed>
`
        this.emitFile({ type: 'asset', fileName: 'feed.xml', source: feed })
      }
      if (opts.geojson) {
        this.emitFile({ type: 'asset', fileName: 'api/contributors.geojson', source: opts.geojson })
      }
      // api/videos.json for /videos/watch.html (mirrors _plugins/api.rb
      // + TopicFilter.list_videos: slides materials with video: true).
      try {
        const vdata: any = scanSite(root)
        const videos: { id: string; topic: string; title: string }[] = []
        const seenV = new Set<string>()
        for (const [topic, lites] of Object.entries<any>(vdata.tutorialsByTopic || {})) {
          for (const lite of lites || []) {
            if (!lite.slides) continue
            const id = `${topic}/tutorials/${lite.slug}/slides`
            if (seenV.has(id)) continue
            let sfm: Record<string, any> = {}
            try {
              sfm = parseFrontmatter(
                dedupeFrontmatter(
                  fs.readFileSync(
                    path.join(root, 'topics', topic, 'tutorials', lite.slug, 'slides.html'),
                    'utf8',
                  ),
                ),
              ).fm
            } catch {}
            if (!(sfm.video === true || sfm.video === 'true')) continue
            seenV.add(id)
            const stitle = sfm.title
              ? String(sfm.title).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
              : ''
            videos.push({
              id,
              topic: vdata.topics?.[topic]?.title || topic,
              title: stitle || lite.title,
            })
          }
        }
        // Draft tutorials are absent from tutorialsByTopic but Ruby's
        // list_videos (process_pages) includes their video:true slides
        // (verified on the old site's videos.json). Walk slides.html
        // files not covered above, respecting subset topic filters.
        {
          const onlyV = onlyTopics()
          let topicDirs: string[] = []
          try {
            topicDirs = fs.readdirSync(path.join(root, 'topics'))
          } catch {}
          for (const topic of topicDirs.sort()) {
            if (onlyV && !onlyV.includes(topic)) continue
            let slugs: string[] = []
            try {
              slugs = fs.readdirSync(path.join(root, 'topics', topic, 'tutorials'))
            } catch {
              continue
            }
            for (const slug of slugs.sort()) {
              const id = `${topic}/tutorials/${slug}/slides`
              if (seenV.has(id)) continue
              let sfm: Record<string, any> = {}
              try {
                sfm = parseFrontmatter(
                  dedupeFrontmatter(
                    fs.readFileSync(path.join(root, 'topics', topic, 'tutorials', slug, 'slides.html'), 'utf8'),
                  ),
                ).fm
              } catch {
                continue
              }
              if (!(sfm.video === true || sfm.video === 'true')) continue
              seenV.add(id)
              const stitle = sfm.title
                ? String(sfm.title).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
                : ''
              videos.push({ id, topic: vdata.topics?.[topic]?.title || topic, title: stitle || slug })
            }
          }
        }
        this.emitFile({
          type: 'asset',
          fileName: 'api/videos.json',
          source: JSON.stringify(videos, null, 2) + '\n',
        })
      } catch {}
      // robots.txt: authored robots.html is a Jekyll template
      // (permalink: robots.txt + a Liquid fork conditional), so
      // copying it verbatim served raw frontmatter/Liquid at
      // /robots.html and no /robots.txt at all. Emit the rendered
      // galaxyproject branch (config gtn_fork == 'galaxyproject').
      this.emitFile({
        type: 'asset',
        fileName: 'robots.txt',
        source: 'User-agent: *\nAllow: /\n\nDisallow: /archive/\nDisallow: /api/\n',
      })
      // Legacy search page URL → VitePress search launcher page.
      this.emitFile({
        type: 'asset',
        fileName: 'search2.html',
        source:
          '<!DOCTYPE html><html><head><meta charset="utf-8">' +
          '<meta http-equiv="refresh" content="0; url=/training-material/search.html">' +
          '<title>Search — Galaxy Training</title></head><body>' +
          '<p>Search moved to <a href="/training-material/search.html">the search page</a>.</p>' +
          '</body></html>',
      })
      // Old Jekyll news permalinks (/news/Y/M/D/<slug>.html) referenced
      // from prose across the site -> redirect to the VP post URLs.
      if (opts.news?.length) {
        for (const n of opts.news as any[]) {
          const m = String(n.url || '').match(
            /^\/news\/_posts\/(\d{4})-(\d{2})-(\d{2})-(.+)\.html$/,
          )
          if (!m) continue
          const target = `news/${m[1]}/${m[2]}/${m[3]}/${m[4]}.html`
          if (Object.prototype.hasOwnProperty.call(bundle, target)) continue
          const dest = `https://training.galaxyproject.org/training-material${n.url}`
          this.emitFile({
            type: 'asset',
            fileName: target,
            source:
              '<!DOCTYPE html><html><head><meta charset="utf-8">' +
              `<meta http-equiv="refresh" content="0; url=${dest}">` +
              '<title>News — Galaxy Training</title></head><body>' +
              `<p>Moved to <a href="${dest}">the news post</a>.</p>` +
              '</body></html>',
          })
        }
      }

      // ---- Jekyll-generated feeds/pages (bundle emission) ----
      // Mirrors, by URL:
      //  * _plugins/feeds.rb generate_topic_feeds: per-topic Atom at
      //    topics/<topic>/feed.xml (+ feed.w.xml widget variant and
      //    feed.w.html XSLT-rendered widget page), items from the
      //    TopicFilter date bucket (tutorials, slides, recordings,
      //    workflows, events tagged with the topic).
      //  * _plugins/generator-workflows.rb + _layouts/workflow*.html:
      //    one page per .ga (workflows/<name>.html) and the
      //    workflows/index.html list table. Authored workflows/
      //    index.md files exist for every tutorial with workflows,
      //    but VitePress renders them empty (no workflow-list layout
      //    handling), so an existing bundle page without a <table>
      //    has its source replaced here; pages that already contain
      //    a table were built by other means and are left untouched,
      //    as is any other pre-existing bundle entry. VitePress
      //    renders authored pages to dist AFTER bundle generation,
      //    overwriting emitted assets at the same path, so list
      //    pages are additionally queued for a post-render overwrite
      //    by a short-lived detached watcher (see below).
      //  * _plugins/generator-recordings.rb + _layouts/recordings.html:
      //    recordings/index.html for every material (the Ruby
      //    generator emits it for all materials, recordings or not).
      // Authored source files are never modified; output is static
      // HTML (precedent: the slides decks emitted by gtnMdPlugin).
      const emitGenerated = () => {
        const siteUrl = 'https://training.galaxyproject.org/training-material'
        const data: any = scanSite(root)
        const gitDates: Record<string, { pub: string; mod: string }> = data.gitDates || {}
        const has = (fn: string) => Object.prototype.hasOwnProperty.call(bundle, fn)
        const emitNew = (fileName: string, source: string | Buffer) => {
          if (!has(fileName)) this.emitFile({ type: 'asset', fileName, source })
        }
        const esc = xmlEsc
        const stripTags = (s: any) =>
          String(s ?? '')
            // Titles sourced from .ga/fm data may carry HTML entities
            // (e.g. workflow name "CUT&amp;RUN"); Jekyll emitted them
            // unescaped so browsers rendered "&". Decode before the
            // esc() call sites re-escape, else we double-escape to
            // "&amp;amp;" (literal "&amp;" in page/feed titles).
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;|&apos;/g, "'")
            .replace(/&amp;/g, '&')
            .replace(/<[^>]*>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        const arrOf = (v: any): any[] => (Array.isArray(v) ? v : [])
        const strList = (v: any): string[] =>
          arrOf(v).map((x: any) => String(x)).filter(Boolean)
        const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
        const MONTHS_LONG = [
          'January', 'February', 'March', 'April', 'May', 'June',
          'July', 'August', 'September', 'October', 'November', 'December',
        ]
        const toYmd = (v: any): string => {
          if (v instanceof Date) return v.toISOString().slice(0, 10)
          const m = String(v ?? '').match(/^(\d{4}-\d{2}-\d{2})/)
          return m ? m[1] : ''
        }
        const fmtDay = (ymd: string): string => {
          const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/)
          return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : ymd
        }
        const fmtLong = (ymd: string): string => {
          const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/)
          return m ? `${Number(m[3])} ${MONTHS_LONG[Number(m[2]) - 1]} ${m[1]}` : ymd
        }
        const slugify = (s: string) =>
          s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
        const rfc3339 = (ymd: string) => `${ymd}T00:00:00+00:00`
        const fmCache = new Map<string, { fm: Record<string, any>; body: string }>()
        const readFm = (rel: string) => {
          if (!fmCache.has(rel)) {
            try {
              fmCache.set(rel, parseFrontmatter(fs.readFileSync(path.join(root, rel), 'utf8')))
            } catch {
              fmCache.set(rel, { fm: {}, body: '' })
            }
          }
          return fmCache.get(rel)!
        }
        // contributor helpers (mirror _plugins/gtn/contributors.rb)
        const byLowerId = new Map<string, string>()
        const byOrcid = new Map<string, string>()
        for (const [id, p] of Object.entries<any>(data.contributors || {})) {
          byLowerId.set(id.toLowerCase(), id)
          if (p?.orcid) byOrcid.set(String(p.orcid).replace(/^https:\/\/orcid\.org\//, ''), id)
        }
        const nameOf = (id: string): string => {
          const key = (data.contributors || {})[id] ? id : byLowerId.get(id.toLowerCase()) || ''
          return key ? String(data.contributors[key].name || key) : id
        }
        const idsOf = (v: any): string[] => {
          if (!Array.isArray(v)) return v === undefined || v === null ? [] : [String(v)]
          return v
            .map((x: any) => String(typeof x === 'object' && x !== null ? (x.userid ?? x.id ?? '') : x))
            .filter(Boolean)
        }
        const authorsOf = (fm: Record<string, any>): string[] =>
          'contributors' in fm ? idsOf(fm.contributors) : idsOf(fm.contributions?.authorship)
        const nonAuthorsOf = (fm: Record<string, any>): string[] => {
          if ('contributors' in fm || !fm.contributions) return []
          const out: string[] = []
          for (const [role, ids] of Object.entries<any>(fm.contributions)) {
            if (role === 'authorship' || role === 'funding') continue
            for (const id of idsOf(ids)) if (!out.includes(id)) out.push(id)
          }
          return out
        }
        const contribCats = (fm: Record<string, any>): string[] => {
          if (fm.contributions) {
            const out: string[] = []
            for (const [role, ids] of Object.entries<any>(fm.contributions))
              for (const id of idsOf(ids)) out.push(`contributions:${role}:${id}`)
            return out
          }
          if ('contributors' in fm)
            return idsOf(fm.contributors).map((id) => `contributions:authorship:${id}`)
          return []
        }
        // per-file git history (workflow Version History tables) and
        // modification counts from the committed git-mod cache
        // (mirrors obtain_modification_count / git_log in the Ruby)
        type Hist = { hash: string; unix: number; message: string }
        const ymdOfUnix = (u: number) => new Date(u * 1000).toISOString().slice(0, 10)
        const gitHistory = new Map<string, Hist[]>()
        const livePub = new Map<string, string>()
        const liveMod = new Map<string, string>()
        try {
          const out = execSync("git log --pretty='format:__C__%H %at %s' --name-only", {
            cwd: root,
            timeout: 120000,
            maxBuffer: 256 * 1024 * 1024,
          }).toString()
          let cur: Hist | null = null
          for (const line of out.split('\n')) {
            if (line.startsWith('__C__')) {
              const m = line.slice(5).match(/^(\S+) (\d+) ?(.*)$/)
              cur = m ? { hash: m[1], unix: Number(m[2]), message: m[3] || '' } : null
            } else if (line.trim() && cur) {
              const f = line.trim()
              const hit = gitHistory.get(f)
              if (hit) hit.push(cur)
              else gitHistory.set(f, [cur])
              const y = ymdOfUnix(cur.unix)
              if (!liveMod.has(f)) liveMod.set(f, y)
              livePub.set(f, y)
            }
          }
        } catch {}
        const modCounts = new Map<string, number>()
        const cacheMod = new Map<string, string>()
        try {
          const f = fs
            .readdirSync(path.join(root, 'metadata'))
            .filter((n) => n.startsWith('git-mod-') && n.endsWith('.txt'))
            .sort()[0]
          if (f) {
            let curUnix = 0
            for (const line of fs.readFileSync(path.join(root, 'metadata', f), 'utf8').split('\n')) {
              const t = line.trim()
              if (t.startsWith('GTN_GTN:')) {
                curUnix = Number(t.slice('GTN_GTN:'.length)) || 0
              } else if (t) {
                modCounts.set(t, (modCounts.get(t) || 0) + 1)
                if (curUnix && !cacheMod.has(t)) cacheMod.set(t, ymdOfUnix(curUnix))
              }
            }
          }
        } catch {}
        // Publication dates from the committed git-pub cache (mirrors
        // PublicationTimes.obtain_time; full-history dates even in a
        // shallow checkout where a live git log is truncated).
        const cachePub = new Map<string, string>()
        try {
          const f = fs
            .readdirSync(path.join(root, 'metadata'))
            .filter((n) => n.startsWith('git-pub-') && n.endsWith('.txt'))
            .sort()[0]
          if (f) {
            for (const block of fs
              .readFileSync(path.join(root, 'metadata', f), 'utf8')
              .split('GTN_GTN:')) {
              const lines = block.split('\n')
              const unix = Number(
                (lines.find((l) => /^\d+$/.test(l.trim())) || '').trim(),
              )
              if (!unix) continue
              for (const line of lines) {
                const m = line.match(/^A\t(.+)$/)
                if (m) cachePub.set(m[1].trim(), ymdOfUnix(unix))
              }
            }
          }
        } catch {}
        const pubOf = (rel: string) =>
          cachePub.get(rel) || livePub.get(rel) || gitDates[rel]?.pub || ''
        const modOf = (rel: string) =>
          cacheMod.get(rel) || liveMod.get(rel) || gitDates[rel]?.mod || ''
        const shortIdByPath = new Map<string, string>()
        try {
          const sl = parseYamlTolerant(
            fs.readFileSync(path.join(root, 'metadata/shortlinks.yaml'), 'utf8'),
          )
          for (const [id, target] of Object.entries<any>(sl?.id || {}))
            shortIdByPath.set(String(target), String(id))
        } catch {}
        const hubByKey = new Map<string, string>()
        try {
          const wh = parseYamlTolerant(
            fs.readFileSync(path.join(root, 'metadata/workflowhub.yml'), 'utf8'),
          )
          for (const [k, v] of Object.entries<any>(wh || {})) hubByKey.set(String(k), String(v))
        } catch {}
        // duration_to_human (mirrors _plugins/jekyll-duration.rb)
        const durationHuman = (v: any): string => {
          const m = String(v ?? '').match(/^T?(?:([0-9]*)[Hh])*(?:([0-9]*)[Mm])*(?:([0-9.]*)[Ss])*$/)
          if (!m) return String(v ?? '')
          const total =
            (parseInt(m[1] || '0', 10) || 0) * 3600 +
            (parseInt(m[2] || '0', 10) || 0) * 60 +
            (parseInt(m[3] || '0', 10) || 0)
          const hours = Math.floor(total / 3600)
          const minutes = Math.floor((total % 3600) / 60)
          const seconds = total % 60
          const parts: string[] = []
          if (hours > 0) parts.push(`${hours} ${hours === 1 ? 'hour' : 'hours'}`)
          if (minutes > 0) parts.push(`${minutes} minutes`)
          if (seconds > 0) parts.push(`${seconds} seconds`)
          return parts.join(' ')
        }
        // workflow (.ga) data
        const gaCache = new Map<string, any>()
        const readGa = (rel: string): any => {
          if (!gaCache.has(rel)) {
            try {
              gaCache.set(rel, JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8')))
            } catch {
              gaCache.set(rel, null)
            }
          }
          return gaCache.get(rel)
        }
        const wfInfo = (rel: string) => {
          const wf = readGa(rel)
          if (!wf) return null
          const dirRel = rel.slice(0, rel.lastIndexOf('/'))
          const base = rel.slice(rel.lastIndexOf('/') + 1).replace(/\.ga$/, '')
          let tests = false
          let results = false
          try {
            const rx = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\..+\\.json$`)
            for (const f of fs.readdirSync(path.join(root, dirRel))) {
              if (f.startsWith(`${base}-test`)) tests = true
              if (rx.test(f)) results = true
            }
          } catch {}
          const steps: any[] = Object.values(wf.steps || {})
          const toolList = (w: any, acc: string[] = []): string[] => {
            for (const s of Object.values<any>(w?.steps || {})) {
              if (s?.type === 'tool' && s.tool_id) acc.push(String(s.tool_id))
              else if (s?.type === 'subworkflow' && s.subworkflow) toolList(s.subworkflow, acc)
            }
            return acc
          }
          return {
            wf,
            base,
            dirRel,
            title: String(wf.name || base),
            tests,
            results,
            report: !!wf.report,
            comments: Array.isArray(wf.comments) && wf.comments.length > 0,
            subworkflows: steps.some((s: any) => s?.type === 'subworkflow'),
            tools: [...new Set(toolList(wf))].sort(),
            inputs: steps.filter((s: any) =>
              ['data_input', 'data_collection_input', 'parameter_input'].includes(s?.type),
            ),
            outputs: steps.filter(
              (s: any) => Array.isArray(s?.workflow_outputs) && s.workflow_outputs.length > 0,
            ),
          }
        }
        // mermaid graph (port of TopicFilter.mermaid)
        const mermaidSafe = (s: any) =>
          String(s ?? '')
            .replace(/\(/g, '')
            .replace(/\)/g, '')
            .replace(/\[/g, '')
            .replace(/\]/g, '')
            .replace(/"/g, '”')
            .replace(/'/g, '’')
        const uuidFrom = (seed: string): string => {
          const fnv = (str: string, h0: number) => {
            let h = h0
            for (let i = 0; i < str.length; i++) {
              h ^= str.charCodeAt(i)
              h = Math.imul(h, 16777619)
            }
            return h >>> 0
          }
          const hx = (n: number) => n.toString(16).padStart(8, '0')
          const raw = hx(fnv(seed, 2166136261)) + hx(fnv(seed + '#2', 2166136261)) + hx(fnv(seed + '#3', 2166136261)) + hx(fnv(seed + '#4', 2166136261))
          return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20, 32)}`
        }
        const mermaidOf = (wf: any, seed: string): string => {
          const statements: string[] = []
          for (const [id, step] of Object.entries<any>(wf?.steps || {})) {
            const label = mermaidSafe(step.label || step.name)
            if (step.type === 'data_collection_input')
              statements.push(`${id}["ℹ️ Input Collection\\n${label}"];`)
            else if (step.type === 'data_input')
              statements.push(`${id}["ℹ️ Input Dataset\\n${label}"];`)
            else if (step.type === 'parameter_input')
              statements.push(`${id}["ℹ️ Input Parameter\\n${label}"];`)
            else if (step.type === 'subworkflow')
              statements.push(`${id}["🛠️ Subworkflow\\n${label}"];`)
            else statements.push(`${id}["${label}"];`)
            if (step.type === 'data_collection_input' || step.type === 'data_input')
              statements.push(`style ${id} stroke:#2c3143,stroke-width:4px;`)
            else if (step.type === 'parameter_input')
              statements.push(`style ${id} fill:#ded,stroke:#393,stroke-width:4px;`)
            else if (step.type === 'subworkflow')
              statements.push(`style ${id} fill:#edd,stroke:#900,stroke-width:4px;`)
            for (const v of Object.values<any>(step.input_connections || {})) {
              for (const c of Array.isArray(v) ? v : [v])
                statements.push(`${c.id} -->|${mermaidSafe(c.output_name)}| ${id};`)
            }
            for (const wo of arrOf(step.workflow_outputs).filter((w: any) => w?.label != null)) {
              const uuid = String(wo.uuid || uuidFrom(`${seed}/${id}/${wo.label}`))
              statements.push(`${uuid}["Output\\n${mermaidSafe(wo.label)}"];`)
              statements.push(`${id} --> ${uuid};`)
              statements.push(`style ${uuid} stroke:#2c3143,stroke-width:4px;`)
            }
          }
          return 'flowchart TD\n' + statements.map((q) => `  ${q}`).join('\n')
        }
        const youtubeIframe = (id: string, title: string, cyoa: any) =>
          `<iframe credentialless allowfullscreen referrerpolicy="strict-origin-when-cross-origin" sandbox="allow-scripts allow-same-origin allow-popups" allow="accelerometer 'none'; ambient-light-sensor 'none'; autoplay 'none'; battery 'none'; bluetooth 'none'; browsing-topics 'none'; camera 'none'; ch-ua 'none'; display-capture 'none'; domain-agent 'none'; document-domain 'none'; encrypted-media 'none'; gyroscope; picture-in-picture" csp="sandbox allow-scripts allow-same-origin;" width="100%" height="100%" src="https://www.youtube${cyoa ? '' : '-nocookie'}.com/embed/${esc(id)}" title="${esc(title)}" frameborder="0" loading="lazy"></iframe>`
        const inlineMd = (t: string): string =>
          esc(t)
            .replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>')
            .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
            .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
            .replace(/`([^`]+)`/g, '<code>$1</code>')
        const mdParas = (t: string): string =>
          String(t)
            .split(/\n\s*\n/)
            .map((p) => p.trim())
            .filter(Boolean)
            .map((p) => `<p>${inlineMd(p.replace(/\n/g, ' '))}</p>`)
            .join('')
        const badge = (idRaw: any): string => {
          const id = String(idRaw)
          const key = (data.contributors || {})[id] ? id : byLowerId.get(id.toLowerCase()) || ''
          const person = key ? data.contributors[key] : null
          const name = person?.name ? String(person.name) : id
          let avatar = `https://avatars.githubusercontent.com/${id}?s=36`
          if (person?.avatarUrl) {
            const a = String(person.avatarUrl)
            avatar = /^https?:\/\//.test(a)
              ? a.replace(/\?s=72$/, '?s=36')
              : '/training-material/' + a.replace(/^\//, '')
          }
          return `<a href="/training-material/hall-of-fame/${esc(id)}/" class="contributor-badge-inline contributor-${esc(id)}"><img src="${esc(avatar)}" alt="${esc(name)} avatar" width="36" class="avatar" /> ${esc(name)}</a>`
        }
        // faqs/galaxy/workflows_import.md snippet, minimal rendering
        // (else-branch of the import_url conditional; icons via scan)
        const snippetHtml = (): string => {
          let body = readFm('faqs/galaxy/workflows_import.md').body
          body = body.replace(
            /\{%-?\s*if\s+include\.import_url\s*-?%\}[\s\S]*?\{%-?\s*else\s*-?%\}([\s\S]*?)\{%-?\s*endif\s*-?%\}/g,
            '$1',
          )
          body = body
            .replace(
              /\{%-?\s*include\s+_includes\/youtube\.html\s+id="([^"]+)"[^%]*%\}/g,
              (_m, id) => `\n\n<youtuberef:${id}>\n\n`,
            )
            .replace(/\{%-?\s*icon\s+([\w-]+)\s*-?%\}/g, (_m, name) => {
              const cls = (data.icons || {})[name]
              return cls ? `<i class="${esc(String(cls))}"></i>` : ''
            })
            .replace(/\{%[^%]*%\}/g, '')
          const out: string[] = []
          let inOl = false
          const closeOl = () => {
            if (inOl) {
              out.push('</ol>')
              inOl = false
            }
          }
          for (const raw of body.split('\n')) {
            const line = raw.trimEnd()
            const yt = line.match(/^<youtuberef:([^>]+)>$/)
            if (yt) {
              closeOl()
              out.push(`<p>${youtubeIframe(yt[1].trim(), '', false)}</p>`)
              continue
            }
            const li = line.match(/^\s*\d+\.\s+(.*)$/)
            if (li) {
              if (!inOl) {
                out.push('<ol>')
                inOl = true
              }
              out.push(`<li>${inlineMd(li[1])}`)
              continue
            }
            const sub = line.match(/^\s+-\s+(.*)$/)
            if (sub && inOl) {
              out.push(`<ul><li>${inlineMd(sub[1])}</li></ul></li>`)
              continue
            }
            if (!line.trim()) {
              closeOl()
              continue
            }
            closeOl()
            out.push(`<p>${inlineMd(line.trim())}</p>`)
          }
          closeOl()
          return `<blockquote class="hands_on"><div class="box-title hands_on-title" id="hands-on-importing-a-workflow"><i class="fas fa-pencil-alt"></i> Hands On: Importing a workflow</div>\n${out.join('\n')}\n</blockquote>`
        }
        const pageShell = (title: string, body: string, extraScripts = '') => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no">
<title>${esc(title)}</title>
<link rel="shortcut icon" href="/training-material/assets/images/GTN-60px.png" type="image/x-icon">
<link rel="stylesheet" href="/training-material/assets/css/bootstrap.min.css">
<link rel="stylesheet" href="/training-material/assets/css/vars.gen.css">
<link rel="stylesheet" href="/training-material/assets/css/themes.gen.css">
<link rel="stylesheet" href="/training-material/assets/fontawesome/css/all.min.css">
<style>
body{background:var(--background-color,#fff);color:var(--text-color,#212529)}
img{max-width:100%}
.visually-hidden{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
hgroup{margin-bottom:2rem;border-bottom:1px solid var(--border-light,#dee2e6)}
hgroup p{font-family:monospace;font-size:0.8rem}
.meta ul{padding-left:1em}
.recording-video iframe{width:100%;height:100%;min-height:300px;border:0}
.contributor-badge-inline img{width:36px;height:36px;border-radius:50%;vertical-align:middle}
pre.mermaid{background:transparent}
.show-when-galaxy-proxy-active{display:none!important}
.tutorial_tag{background:var(--color-darker,#6c757d);color:#fff;border-radius:.25em;padding:.1em .4em;display:inline-block;margin:.1em 0}
</style>
</head>
<body>
<div class="container" style="padding-top:1.5rem;padding-bottom:3rem">
${body}
</div>
${extraScripts}</body>
</html>
`
        for (const a of [
          'assets/css/bootstrap.min.css',
          'assets/css/vars.gen.css',
          'assets/css/themes.gen.css',
          'assets/fontawesome/css/all.min.css',
          'assets/fontawesome/webfonts/fa-solid-900.woff2',
          'assets/fontawesome/webfonts/fa-regular-400.woff2',
          'assets/fontawesome/webfonts/fa-brands-400.woff2',
          'assets/fontawesome/webfonts/fa-v4compatibility.woff2',
          'assets/js/mermaid@10.6.1.js',
          'assets/js/jquery.slim.min.js',
          'assets/js/bootstrap.min.js',
          'assets/images/galaxylogo.png',
          'assets/images/gtn-videolibrary-logo.png',
          'assets/images/ro-crate.png',
          'assets/images/workflowhub-icon.svg',
          'assets/images/GTN-60px.png',
          'feed.xslt.xml',
          'feed-widget.xslt.xml',
        ]) {
          if (has(a)) continue
          try {
            const src = path.join(root, a)
            if (fs.existsSync(src) && fs.statSync(src).isFile()) emitCopy(a, src)
          } catch {}
        }
        const ICON_FOR: Record<string, string> = {
          contributors: '🧑‍🏫',
          grants: '💰',
          organisations: '🏢',
          events: '📅',
          tutorials: '📚',
          slides: '🖼️',
          news: '📰',
          faqs: '❓',
          workflows: '🛠️',
          'learning-pathways': '🛤️',
          recordings: '🎥',
        }
        const todayStr = new Date().toISOString().slice(0, 10)
        const stripLiquid = (s: string): string =>
          s
            .replace(/\{%-?[\s\S]*?-?%\}/g, '')
            .replace(/\{\{[\s\S]*?\}\}/g, '')
            .replace(/\s+/g, ' ')
            .trim()
        const summaryOf = (fm: Record<string, any>, body: string): string => {
          if (fm.description) return stripTags(fm.description)
          const first = String(body || '').split('\n').find((l) => l.trim()) || ''
          return stripTags(
            first
              .replace(/^#{1,6}\s+/, '')
              .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
              .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
              .replace(/[*_`>]/g, ''),
          )
        }
        const widgetCss = (() => {
          try {
            const xslt = fs.readFileSync(path.join(root, 'feed-widget.xslt.xml'), 'utf8')
            return xslt.match(/<style type="text\/css">([\s\S]*?)<\/style>/)?.[1] || ''
          } catch {
            return ''
          }
        })()
        // Tutorials present on disk but absent from
        // data.tutorialsByTopic (scanSite excludes fm draft: true).
        // Jekyll's recordings/workflow generators and the feed
        // workflow bucket (Dir.glob topics/**/*.ga) include drafts;
        // its tutorial/slides/recordings feed buckets do not.
        const draftLitesFor = (topic: string): any[] => {
          const base = (data.tutorialsByTopic || {})[topic] || []
          const seen = new Set(base.map((t: any) => t.slug))
          const out: any[] = []
          let slugs: string[] = []
          try {
            slugs = fs.readdirSync(path.join(root, 'topics', topic, 'tutorials'))
          } catch {
            return out
          }
          for (const slug of slugs.sort()) {
            if (seen.has(slug)) continue
            const dirRel = `topics/${topic}/tutorials/${slug}`
            if (!fs.existsSync(path.join(root, dirRel, 'tutorial.md'))) continue
            const tutFm = readFm(`${dirRel}/tutorial.md`).fm
            let workflows: string[] = []
            try {
              workflows = fs
                .readdirSync(path.join(root, dirRel, 'workflows'))
                .filter((f) => f.endsWith('.ga'))
                .sort()
            } catch {}
            out.push({
              slug,
              topic,
              title: String(tutFm.title || slug),
              handsOn: true,
              slides: fs.existsSync(path.join(root, dirRel, 'slides.html')),
              workflows,
              link: `/topics/${topic}/tutorials/${slug}/tutorial.html`,
            })
          }
          return out
        }
        const allLitesFor = (topic: string): any[] => [
          ...((data.tutorialsByTopic || {})[topic] || []),
          ...draftLitesFor(topic),
        ]
        // ---- per-topic Atom feeds ----
        for (const topic of Object.keys(data.topics || {}).sort()) {
          // Synthetic tag topics (by_tag_*) have no feeds/pages in the
          // Jekyll build (their tutorial pages live under the real topics).
          if (data.topics[topic]?.tag_based || topic.startsWith('by_tag_')) continue
          const topicTitle = String(data.topics[topic].title || topic)
          const items: any[] = []
          const pushItem = (it: any) => {
            if (!it.date || it.date > todayStr) return
            items.push(it)
          }
          // scanSite's tutorialsByTopic excludes draft tutorials
          // (fm draft: true), but VitePress still renders their pages
          // and the Jekyll recordings/workflow generators (which
          // iterate list_all_materials without a draft rejection)
          // emitted recordings pages, workflow list+detail pages,
          // TRS endpoints and feed workflow entries for them.
          // Discover those on-disk tutorials here so this generator
          // covers the same set. Defined in the first topic iteration
          // scope but assigned per-topic via draftLitesFor below.
          const pushWorkflowFeedItems = (lite: any) => {
            const dirRel2 = `topics/${topic}/tutorials/${lite.slug}`
            for (const wfName of lite.workflows || []) {
              const rel = `${dirRel2}/workflows/${wfName}`
              const info = wfInfo(rel)
              if (!info) continue
              const auth: string[] = []
              for (const c of arrOf(info.wf.creator)) {
                const orcid = String(c?.identifier || '').replace(/^https:\/\/orcid\.org\//, '')
                auth.push((orcid && byOrcid.get(orcid)) || String(c?.name || ''))
              }
              const authClean = auth.filter(Boolean)
              pushItem({
                date: pubOf(rel),
                group: 'workflows',
                title: stripTags(info.wf.name || info.base),
                url: '/' + rel.replace(/\.ga$/, '.html'),
                summary: info.wf.annotation ? stripTags(info.wf.annotation) : '',
                tags: ['workflows', topic, ...strList(info.wf.tags)],
                authors: authClean,
                nonAuthors: [],
                cats: authClean.map((a) => `contributions:authorship:${a}`),
              })
            }
          }
          for (const lite of (data.tutorialsByTopic || {})[topic] || []) {
            const dirRel = `topics/${topic}/tutorials/${lite.slug}`
            const tutRel = `${dirRel}/tutorial.md`
            const sliRel = `${dirRel}/slides.html`
            const tut = lite.handsOn ? readFm(tutRel) : null
            const sli = lite.slides ? readFm(sliRel) : null
            const mainFm = tut?.fm || sli?.fm || {}
            const matTags = strList(mainFm.tags)
            if (lite.handsOn) {
              pushItem({
                date: pubOf(tutRel),
                group: 'tutorials',
                title: stripTags(lite.title || mainFm.title || lite.slug),
                url: lite.link,
                summary: lite.description || summaryOf(mainFm, tut?.body || ''),
                tags: [topic, ...matTags],
                authors: authorsOf(mainFm),
                nonAuthors: nonAuthorsOf(mainFm),
                cats: contribCats(mainFm),
              })
            }
            if (lite.slides) {
              pushItem({
                date: pubOf(sliRel),
                group: 'slides',
                title: stripTags(sli?.fm?.title || lite.title || lite.slug),
                url: `/${dirRel}/slides.html`,
                summary: summaryOf(sli?.fm || {}, sli?.body || ''),
                tags: [topic, ...matTags],
                authors: authorsOf(sli?.fm || {}),
                nonAuthors: nonAuthorsOf(sli?.fm || {}),
                cats: contribCats(sli?.fm || {}),
              })
            }
            const recAnchor = (d: string) => {
              const m = d.match(/^(\d{4})-(\d{2})-(\d{2})/)
              return m ? `${Number(m[3])}-${MONTHS_LONG[Number(m[2]) - 1].toLowerCase()}-${m[1]}` : ''
            }
            const pushRec = (rec: any, fmTitle: any, kind: 'tutorial' | 'slides') => {
              const d = toYmd(rec?.date)
              const auth = [...idsOf(rec?.speakers), ...idsOf(rec?.captions)]
              // Anchor must match recordingsPageHtml below: slides
              // recordings default to type Lecture ->
              // #lecture-recording-<date>, not #tutorial-recording-.
              // (The Ruby feed bucket always used tutorial-recording;
              // that anchor only resolved when a tutorial recording
              // shared the date.)
              const rtype = String(rec?.type || (kind === 'slides' ? 'Lecture' : 'Tutorial'))
              pushItem({
                date: d,
                group: 'recordings',
                title: `Recording of ${stripTags(fmTitle || lite.title || lite.slug)}`,
                url: `/${dirRel}/recordings/#${rtype.toLowerCase()}-recording-${slugify(fmtLong(d))}`,
                summary: `A ${rec?.length ?? ''} long recording is now available.`,
                tags: [topic, ...matTags],
                authors: auth,
                nonAuthors: [],
                cats: auth.map((a) => `contributions:authorship:${a}`),
              })
            }
            for (const rec of arrOf(tut?.fm?.recordings)) pushRec(rec, mainFm.title, 'tutorial')
            for (const rec of arrOf(sli?.fm?.recordings)) pushRec(rec, sli?.fm?.title, 'slides')
            for (const rec of arrOf(tut?.fm?.slide_recordings)) pushRec(rec, mainFm.title, 'slides')
            pushWorkflowFeedItems(lite)
            // translations (tutorial_XX.md / slides_XX.html lesson variants)
            try {
              for (const f of fs.readdirSync(path.join(root, dirRel))) {
                const isTut = /^tutorial_[A-Z_]+\.md$/.test(f)
                const isSli = /^slides(_[A-Z]+)+\.html$/.test(f)
                if (!isTut && !isSli) continue
                const pf = readFm(`${dirRel}/${f}`)
                if (pf.fm.draft === true || pf.fm.draft === 'true') continue
                pushItem({
                  date: pubOf(`${dirRel}/${f}`),
                  group: isTut ? 'tutorials' : 'slides',
                  title: stripTags(pf.fm.title || lite.title || lite.slug),
                  url: isTut
                    ? `/${dirRel}/${f.replace(/\.md$/, '.html')}`
                    : `/${dirRel}/${f}`,
                  summary: summaryOf(pf.fm, pf.body),
                  tags: [topic, ...matTags],
                  authors: authorsOf(pf.fm),
                  nonAuthors: nonAuthorsOf(pf.fm),
                  cats: contribCats(pf.fm),
                })
              }
            } catch {}
          }
          // Feed workflow entries come from Dir.glob('topics/**/*.ga')
          // in Ruby (no draft rejection): include draft tutorials'
          // workflows here, but not their tutorial/slides/recording
          // entries above (those buckets reject drafts).
          for (const lite of draftLitesFor(topic)) pushWorkflowFeedItems(lite)
          for (const ev of data.eventsAll || []) {
            if (!(ev.tags || []).includes(topic)) continue
            const rel = String(ev.url || '').replace(/^\//, '').replace(/\.html$/, '.md')
            const efm = readFm(rel).fm
            pushItem({
              date: pubOf(rel),
              group: 'events',
              title: stripTags(ev.title),
              url: ev.url,
              summary: ev.description ? stripTags(ev.description) : '',
              tags: ['event', ...strList(ev.tags)],
              authors: authorsOf(efm),
              nonAuthors: nonAuthorsOf(efm),
              cats: contribCats(efm),
            })
          }
          // FAQs under this topic (bucket tags are ['faqs', <path segment>])
          const pushFaq = (rel: string) => {
            try {
              // Ruby bucket rejects symlinked pages (shared FAQs)
              if (fs.lstatSync(path.join(root, rel)).isSymbolicLink()) return
            } catch {
              return
            }
            const pf = readFm(rel)
            if (String(pf.fm.layout || '') !== 'faq') return
            if (pf.fm.draft === true || pf.fm.draft === 'true') return
            pushItem({
              date: pubOf(rel),
              group: 'faqs',
              title: stripTags(pf.fm.title || rel),
              url: '/' + rel.replace(/\.md$/, '.html'),
              summary: summaryOf(pf.fm, pf.body),
              tags: ['faqs', topic],
              authors: authorsOf(pf.fm),
              nonAuthors: nonAuthorsOf(pf.fm),
              cats: contribCats(pf.fm),
            })
          }
          try {
            for (const f of fs.readdirSync(path.join(root, 'topics', topic, 'faqs')))
              if (f.endsWith('.md')) pushFaq(`topics/${topic}/faqs/${f}`)
          } catch {}
          for (const lite of (data.tutorialsByTopic || {})[topic] || []) {
            try {
              for (const f of fs.readdirSync(
                path.join(root, `topics/${topic}/tutorials/${lite.slug}/faqs`),
              ))
                if (f.endsWith('.md'))
                  pushFaq(`topics/${topic}/tutorials/${lite.slug}/faqs/${f}`)
            } catch {}
          }
          // news posts tagged with this topic. Use the scan's url
          // (the actual VitePress page path, /news/_posts/<date>-<slug>.html
          // — same URL the main feed.xml and news index link to). The
          // fabricated Jekyll permalink (/news/Y/M/D/<slug>.html)
          // 404s on the VitePress site.
          for (const n of data.newsAll || []) {
            if (!(n.tags || []).includes(topic)) continue
            pushItem({
              date: toYmd(n.date),
              group: 'news',
              title: stripTags(n.title),
              url: String(n.url || ''),
              summary: n.excerpt || '',
              tags: ['news', ...strList(n.tags)],
              authors: arrOf(n.authors).map(String),
              nonAuthors: [],
              cats: arrOf(n.authors).map((a: any) => `contributions:authorship:${String(a)}`),
            })
          }
          // learning pathways tagged with this topic
          for (const p of data.pathways || []) {
            const rel = `learning-pathways/${p.name}.md`
            const pf = readFm(rel)
            const ptags = strList(pf.fm.tags || (p as any).tags)
            if (!ptags.includes(topic)) continue
            pushItem({
              date: pubOf(rel),
              group: 'learning-pathways',
              title: stripTags(pf.fm.title || p.title || p.name),
              url: `/learning-pathways/${p.name}.html`,
              summary: pf.fm.description
                ? stripTags(pf.fm.description)
                : stripTags((p as any).description || ''),
              tags: ['learning-pathway', ...ptags],
              authors: authorsOf(pf.fm),
              nonAuthors: nonAuthorsOf(pf.fm),
              cats: contribCats(pf.fm),
            })
          }
          items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
          items.reverse()
          for (const it of items) {
            it.summary = stripLiquid(it.summary || '')
            it.title = stripLiquid(it.title || '')
          }
          if (!items.length) continue
          const selfUrl = `${siteUrl}/topics/${topic}/feed.xml`
          const entryXml = (it: any) => {
            const link = siteUrl + it.url
            const catLines = [...new Set(it.tags)].map(
              (t) => `    <category term="${esc(t)}"/>`,
            )
            const personXml = (arr: string[], tag: string) =>
              arr.map((id) => {
                const uri = id.includes(' ')
                  ? ''
                  : `\n      <uri>${esc(siteUrl)}/hall-of-fame/${esc(id)}/</uri>`
                return `    <${tag}>\n      <name>${esc(nameOf(id))}</name>${uri}\n    </${tag}>`
              })
            const contribLines = (it.cats || []).map(
              (c: string) => `    <category term="${esc(c)}"/>`,
            )
            return `  <entry>
    <title>${esc(`${ICON_FOR[it.group] || ''} ${it.title}`)}</title>
    <link href="${esc(link)}"/>
    <id>${esc(link)}</id>
    <updated>${rfc3339(it.date)}</updated>
${catLines.join('\n')}
    <summary>${esc(it.summary || '')}</summary>
${[...personXml(it.authors, 'author'), ...personXml(it.nonAuthors, 'contributor')].join('\n')}
${contribLines.join('\n')}
  </entry>`
          }
          const feedDoc = (piHref: string) => `<?xml version="1.0" encoding="UTF-8"?>
<?xml-stylesheet type="text/xml" href="${esc(piHref)}"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <generator uri="https://jekyllrb.com/">Jekyll</generator>
  <link href="${esc(selfUrl)}" rel="self"/>
  <link rel="alternate" href="${esc(`${siteUrl}/topics/${topic}/`)}"/>
  <updated>${rfc3339(items[0].date)}</updated>
  <id>${esc(selfUrl)}</id>
  <title>${esc(topicTitle)}</title>
  <subtitle>Recently added tutorials, slides, FAQs, and events in the ${esc(topic)} topic</subtitle>
  <logo>${esc(siteUrl)}/assets/images/GTN-60px.png</logo>
${items.map(entryXml).join('\n')}
</feed>
`
          emitNew(`topics/${topic}/feed.xml`, feedDoc(`${siteUrl}/feed.xslt.xml`))
          emitNew(`topics/${topic}/feed.w.xml`, feedDoc(`${siteUrl}/feed-widget.xslt.xml`))
          const widgetEntry = (it: any) => {
            const link = `${siteUrl}${it.url}?utm_source=embed&utm_medium=rss-widget&utm_campaign=rss`
            const authors =
              it.authors.length && it.authors.some((a: string) => nameOf(a) !== 'GTN')
                ? `<span class="authors"><i>By: </i>${it.authors.map((a: string) => `<a href="${esc(siteUrl)}/hall-of-fame/${esc(a)}/">${esc(nameOf(a))}</a>`).join(', ')}</span>`
                : ''
            return `<div class="entry" data-has-link="true" id="${esc(siteUrl + it.url)}">
<h2><a target="_blank" href="${esc(link)}">${esc(`${ICON_FOR[it.group] || ''} ${it.title}`)}</a></h2>
<div class="meta">${authors}<time datetime="${esc(rfc3339(it.date))}">${esc(rfc3339(it.date))}</time></div>
<p class="summary">${esc(it.summary || '')}</p>
<small>Published: ${esc(rfc3339(it.date))} <br/>Tags: ${[...new Set(it.tags)].map(esc).join(', ')}</small>
<a target="_blank" class="cover" href="${esc(link)}"></a>
</div>`
          }
          const widgetHtml = `<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8"></meta>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1"></meta>
<title>${esc(topicTitle)} • GTN News </title>
<link rel="icon" type="image/png" href="${esc(siteUrl)}/assets/images/GTN-60px.png"></link>
<link href="https://fonts.googleapis.com/css2?family=Recursive:slnt,wght,CASL,CRSV,MONO@-15..0,300..800,0..1,0..1,1&amp;display=swap" rel="stylesheet"/>
<style type="text/css">${widgetCss}</style>
</head>
<body>
<header><hgroup><h1><a class="head_link" target="_blank" href="${esc(`${siteUrl}/topics/${topic}/`)}?utm_source=embed&amp;utm_medium=rss-widget&amp;utm_campaign=rss">${esc(topicTitle)}</a></h1><p>Recently added tutorials, slides, FAQs, and events in the ${esc(topic)} topic</p></hgroup><a class="head_link" target="_blank" href="https://training.galaxyproject.org?utm_source=embed&amp;utm_medium=rss-widget&amp;utm_campaign=rss"><img width="30px" alt="gtn logo" src="${esc(siteUrl)}/assets/images/GTN-60px.png"></img></a></header>
<main>
${items.map(widgetEntry).join('\n')}
</main>
<footer><a target="_blank" href="https://training.galaxyproject.org/training-material/news/2024/06/04/gtn-standards-rss.html?utm_source=embed&amp;utm_medium=rss-widget&amp;utm_campaign=rss">GTN RSS</a> • <a target="_blank" href="https://spdx.org/licenses/CC-BY-4.0">CC-BY 4.0</a> • <a target="_blank" href="https://training.galaxyproject.org/training-material/faqs/gtn/fair_training.html?utm_source=embed&amp;utm_medium=rss-widget&amp;utm_campaign=rss">FAIR</a> • <a target="_blank" href="${esc(selfUrl)}?utm_source=embed&amp;utm_medium=rss-widget&amp;utm_campaign=rss">🔗</a></footer>
<script data-domain="training.galaxyproject.org" src="https://plausible.galaxyproject.eu/js/plausible.js"></script>
</body>
</html>
`
          emitNew(`topics/${topic}/feed.w.html`, widgetHtml)
        }
        // ---- workflow pages / lists and recordings pages ----
        const pendingLists: { file: string; html: string }[] = []
        const tagStyle = (tag: string) => {
          // scan's colourTagHex mirrors the primary colour of
          // _plugins/colour-tags.rb colour_tag; darker/dimmed in the
          // Ruby version are shades of it, approximated here with the
          // primary colour.
          const primary = colourTagHex(tag)
          return `--color-primary: ${primary}; --color-darker: ${primary}; --color-dimmed: ${primary};`
        }
        const servers: any[] = data.serversFull || []
        const workflowPageHtml = (
          topic: string,
          lite: any,
          wfName: string,
          info: any,
          totalCount: number,
        ) => {
          const wf = info.wf
          const rel = `${info.dirRel}/${wfName}`
          const wfid = `${topic}-${lite.slug}`
          const wfname = info.base.toLowerCase().replace(/[^a-z0-9]/g, '-')
          const trs = `${siteUrl}/api/ga4gh/trs/v2/tools/${wfid}/versions/${wfname}`
          const version = modCounts.get(rel) || 0
          const creators = arrOf(wf.creator)
            .map((c: any) => String(c?.name || ''))
            .filter(Boolean)
          const hubId = hubByKey.get(`${topic}/${lite.slug}/${wfname}`)
          const shortId = shortIdByPath.get('/' + rel.replace(/\.ga$/, '.html'))
          const hist = gitHistory.get(rel) || []
          const pad = (n: number) => String(n).padStart(2, '0')
          const histRows = hist
            .map((c, i) => {
              const d = new Date(c.unix * 1000)
              const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
              return `<tr><td>${hist.length - i}</td><td><a href="https://github.com/galaxyproject/training-material/commit/${esc(c.hash)}">${esc(c.hash.slice(0, 9))}</a></td><td>${esc(when)}</td><td>${esc(c.message)}</td></tr>`
            })
            .join('\n')
          const features: string[] = []
          // NB: no Tests bullet — the Ruby sets top-level workflow.tests
          // but workflow.html checks workflow.features.tests (never set),
          // so that bullet never renders upstream.
          if (info.report)
            features.push(
              `<li>Includes a <a href="/training-material/faqs/galaxy/workflows_report_view.html">Galaxy Workflow Report</a></li>`,
            )
          if (info.comments)
            features.push(
              `<li>Uses <a href="https://galaxyproject.org/news/2024-04-26-workflows-workflows-workflows/#-workflow-comments">Galaxy Workflow Comments</a></li>`,
            )
          if (info.subworkflows)
            features.push(
              `<li>Uses <a href="/training-material/topics/galaxy-interface/tutorials/workflow-editor/tutorial.html#embedding-a-workflow-within-a-workflow">subworkflows</a></li>`,
            )
          const license = wf.license ? String(wf.license) : ''
          const body = `<section>
<hgroup><h1 data-toc-skip>${esc(stripTags(info.title))}</h1><p>${esc(wfid)}/${esc(wfname)}</p></hgroup>
${wf.annotation ? `<p>${esc(String(wf.annotation))}</p>` : ''}
<div class="row">
<div class="col-md-3 meta">
${creators.length ? `<b>Author(s)</b><br/>${creators.map(esc).join(', ')}<br/>` : ''}
<i class="fas fa-code-commit" aria-hidden="true"></i><span class="visually-hidden">version</span> <b>Version</b><br/>${version}<br/>
<i class="far fa-calendar" aria-hidden="true"></i><span class="visually-hidden">last_modification</span> <b>Last updated</b><br/>${esc(fmtDay(modOf(rel)))}<br/>
<i class="fas fa-balance-scale" aria-hidden="true"></i><span class="visually-hidden">license</span> <b>License</b><br/>${license ? `<a href="https://spdx.org/licenses/${esc(license)}">${esc(license)}</a>` : `None Specified, defaults to <a href="https://spdx.org/licenses/CC-BY-4.0">CC-BY-4.0</a>`}<br/>
${arrOf(wf.tags).length ? `<i class="fas fa-tags" aria-hidden="true"></i><span class="visually-hidden">galaxy-tags</span> <b>Tags</b><br/>${arrOf(wf.tags).map((t: any) => `<div class="label label-default tutorial_tag" style="${esc(tagStyle(String(t)))}">${esc(String(t))}</div>`).join(' ')}</br>` : ''}
<b>Features</b>
<ul>
${features.join('\n')}
</ul>
<hr/>
<b>Tutorial</b><br/>
<i class="fas fa-pencil-alt" aria-hidden="true"></i><span class="visually-hidden">hands_on</span> <a href="../tutorial.html">${esc(stripTags(lite.title))}</a></br>
${totalCount > 1 ? `<i class="fas fa-sitemap" aria-hidden="true"></i><span class="visually-hidden">workflow</span> <a href="index.html">Other workflows associated with this material</a>` : ''}
<hr/>
<b>Workflow Testing</b><br/>
Tests: ${info.tests ? '✅' : '❌'} <br/>
Results: ${info.results ? '' : 'Not yet automated'}
<hr/>
<b>FAIRness</b><br/>
<i class="fas fa-fingerprint" aria-hidden="true"></i><span class="visually-hidden">purl</span> <b><abbr title="Persistent URL">PURL</abbr></b><br/>
${shortId ? `<a href="https://gxy.io/GTN:${esc(shortId)}">https://gxy.io/GTN:${esc(shortId)}</a><br/>` : ''}
<a style="margin-bottom: 0.2rem" href="/training-material/api/workflows/${esc(topic)}/${esc(lite.slug)}/${esc(wfname)}/rocrate.zip" class="btn btn-secondary"><img src="/training-material/assets/images/ro-crate.png" style="height: 32px" alt="RO-Crate logo with flask"/> Download Workflow RO-Crate</a>
${hubId ? `<a style="margin-bottom: 0.2rem" href="https://workflowhub.eu/workflows/${esc(hubId)}" class="btn btn-secondary"><img src="/training-material/assets/images/workflowhub-icon.svg" style="height: 32px" alt="Workflowhub cloud with gears logo"/> View on WorkflowHub</a>` : ''}
</div>
<div class="col-md-9">
<span tabindex="0" role="button" class="workflow show-when-galaxy-proxy-active" data-workflow="${esc(trs)}">Launch in Tutorial Mode</span>
<a href="/training-material/faqs/galaxy/tutorial_mode.html" class="show-when-galaxy-proxy-active"><i class="fas fa-question-circle" aria-hidden="true"></i></a>
<br/>
<span class="dropdown">
<button class="btn btn-primary dropdown-toggle" type="button" data-toggle="dropdown" aria-expanded="false"><img src="/training-material/assets/images/galaxylogo.png" style="height: 16px" alt="galaxy logo"/> Run Workflow in Galaxy</button>
<ul class="dropdown-menu">
${servers.map((s: any) => `<li class="dropdown-item"><a href="${esc(s.url)}/workflows/trs_import?run_form=true&amp;trs_url=${esc(trs)}">${esc(s.human || s.name)}</a></li>`).join('\n')}
<li class="dropdown-item hide-when-galaxy-proxy-active"><a href="https://my.galaxy.training/?path=/workflows/trs_import%3Frun_form=true%26trs_url=${encodeURIComponent(trs)}">Import to another server (≥23.0+ only!)</a></li>
</ul>
</span>
<a class="btn btn-primary" href="/training-material/${esc(rel)}"><i class="fas fa-download" aria-hidden="true"></i><span class="visually-hidden">galaxy-download</span> Download</a>
<pre class="mermaid">${esc(mermaidOf(wf, rel))}</pre>
<h2>Inputs</h2>
<table class="table table-striped"><thead><tr><th>Input</th><th>Label</th></tr></thead><tbody>
${info.inputs.map((s: any) => `<tr><td>${esc(String(s?.name || ''))}</td><td>${esc(String(s?.label || ''))}</td></tr>`).join('\n')}
</tbody></table>
<h2>Outputs</h2>
<table class="table table-striped"><thead><tr><th>From</th><th>Output</th><th>Label</th></tr></thead><tbody>
${info.outputs.map((s: any) => `<tr><td>${esc(String(s?.tool_id || ''))}</td><td>${esc(String(s?.name || ''))}</td><td>${esc(String(s?.label || ''))}</td></tr>`).join('\n')}
</tbody></table>
<h2>Tools</h2>
<table class="table table-striped"><thead><tr><th>Tool</th><th>Links</th></tr></thead><tbody>
${info.tools.map((t: string) => `<tr><td><a href="https://my.galaxy.training/?path=?tool_id=${esc(t)}">${esc(t)}</a></td><td></td></tr>`).join('\n')}
</tbody></table>
<p>To use these workflows in Galaxy you can either click the links to download the workflows, or you can right-click and copy the link to the workflow which can be used in the Galaxy form to import workflows.</p>
<h2>Importing into Galaxy</h2>
<p>Below are the instructions for importing these workflows directly into your Galaxy server of choice to start using them!</p>
${snippetHtml()}
<h2>Version History</h2>
<table class="table table-striped"><thead><tr><th>Version</th><th>Commit</th><th>Time</th><th>Comments</th></tr></thead><tbody>
${histRows}
</tbody></table>
<h2>For Admins</h2>
<h3>Installing the workflow tools</h3>
<pre>
wget ${esc(siteUrl)}/${esc(rel)} -O workflow.ga
workflow-to-tools -w workflow.ga -o tools.yaml
shed-tools install -g GALAXY -a API_KEY -t tools.yaml
workflow-install -g GALAXY -a API_KEY -w workflow.ga --publish-workflows
</pre>
</div>
</div>
</section>`
          const scripts = `<script src="/training-material/assets/js/jquery.slim.min.js"></script>
<script src="/training-material/assets/js/bootstrap.min.js"></script>
<script src="/training-material/assets/js/mermaid@10.6.1.js"></script>
<script>mermaid.initialize({startOnLoad:true});</script>
`
          return pageShell(
            `${stripTags(info.title)} / ${stripTags(lite.title)} / ${String(data.topics[topic]?.title || topic)}`,
            body,
            scripts,
          )
        }
        const workflowListHtml = (
          topic: string,
          lite: any,
          infos: { name: string; info: any }[],
        ) => {
          const rows = infos
            .map(({ name, info }) => {
              const rel = `${info.dirRel}/${name}`
              const license = info.wf.license ? String(info.wf.license) : ''
              return `<tr><td><a href="${esc(siteUrl)}/${esc(rel.replace(/\.ga$/, '.html'))}">${esc(stripTags(info.title))}</a></td><td>${esc(fmtDay(modOf(rel)))}</td><td>${modCounts.get(rel) || 0}</td><td>${license ? `<a href="https://spdx.org/licenses/${esc(license)}">${esc(license)}</a>` : `<a href="https://spdx.org/licenses/CC-BY-4.0">CC-BY-4.0</a>`}</td><td>${info.tests ? ' ✅ ' : ' ❌ '}</td><td>${info.report ? ' ✅ ' : ' ❌ '}</td><td>${info.comments ? ' ✅ ' : ' ❌ '}</td></tr>`
            })
            .join('\n')
          const body = `<section>
<h1 data-toc-skip>Workflows</h1>
<p>These workflows are associated with <a href="../tutorial.html">${esc(stripTags(lite.title))}</a></p>
<table class="table table-striped">
<thead><tr><th>Workflow</th><th>Updated</th><th>Version</th><th>License</th><th>Tests</th><th>Reports</th><th>Comments</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</section>`
          return pageShell(
            `Workflows / ${stripTags(lite.title)} / ${String(data.topics[topic]?.title || topic)}`,
            body,
          )
        }
        const recordingsPageHtml = (topic: string, lite: any) => {
          const dirRel = `topics/${topic}/tutorials/${lite.slug}`
          const tut = lite.handsOn ? readFm(`${dirRel}/tutorial.md`) : null
          const sli = lite.slides ? readFm(`${dirRel}/slides.html`) : null
          const title = stripTags(lite.title || tut?.fm?.title || lite.slug)
          const merged: { rec: any; kind: 'tutorial' | 'slides' }[] = []
          const seen = new Set<string>()
          const addRec = (rec: any, kind: 'tutorial' | 'slides') => {
            const key = `${rec?.youtube_id || ''}|${toYmd(rec?.date)}|${rec?.type || ''}`
            if (seen.has(key)) return
            seen.add(key)
            merged.push({ rec, kind })
          }
          for (const r of arrOf(tut?.fm?.recordings)) addRec(r, 'tutorial')
          for (const r of arrOf(tut?.fm?.slide_recordings)) addRec(r, 'slides')
          for (const r of arrOf(sli?.fm?.recordings)) addRec(r, 'slides')
          merged.sort((a, b) => {
            const da = toYmd(a.rec?.date)
            const db = toYmd(b.rec?.date)
            return da < db ? 1 : da > db ? -1 : 0
          })
          const recHtml = merged
            .map(({ rec, kind }) => {
              const ymd = toYmd(rec?.date)
              const rtype = String(rec?.type || (kind === 'slides' ? 'Lecture' : 'Tutorial'))
              const isPlaylist = String(rec?.youtube_id || '').includes('videoseries')
              const heading = `${rtype} ${isPlaylist ? 'Playlist' : 'Recording'} - ${fmtLong(ymd)}`
              const anchor = `${rtype.toLowerCase()}-recording-${slugify(fmtLong(ymd))}`
              const am = ymd.match(/^(\d{4})-(\d{2})-(\d{2})/)
              const archiveDate = am
                ? new Date(Date.UTC(Number(am[1]), Number(am[2]), 1)).toISOString().slice(0, 10)
                : ymd
              const archiveUrl = `https://training.galaxyproject.org/archive/${archiveDate}/topics/${topic}/tutorials/${lite.slug}/${kind === 'slides' ? 'slides' : 'tutorial'}.html`
              const speakers = arrOf(rec?.speakers)
              const captioners = arrOf(rec?.captioners)
              return `<h2 id="${esc(anchor)}"> ${esc(heading)} </h2>
<div class="row recording">
<div class="col-md-6 recording-video">
${youtubeIframe(String(rec?.youtube_id || ''), '', rec?.cyoa)}
</div>
<div class="col-md-6 recording-metadata">
<table class="table table-striped">
<tbody>
<tr><th colspan="2" style="text-align: center"> About this Recording </th></tr>
${rec?.description ? `<tr><td><strong>Description</strong></td><td>${mdParas(String(rec.description))}</td></tr>` : ''}
${rec?.type ? `<tr><td><strong>Type</strong></td><td>${esc(String(rec.type))}</td></tr>` : ''}
<tr><td><strong>Speaker${speakers.length > 1 ? 's' : ''}</strong></td><td>${speakers.map(badge).join(' ')}</td></tr>
<tr><td><strong>Captioner${captioners.length > 1 ? 's' : ''}</strong></td><td>${captioners.map(badge).join(' ')}</td></tr>
<tr><td><strong>Length</strong></td><td>${esc(durationHuman(rec?.length))}</td></tr>
<tr><td><strong>Created</strong></td><td>${esc(fmtLong(ymd))}</td></tr>
<tr><td><strong>Archive</strong></td><td><a href="${esc(archiveUrl)}">View ${kind === 'slides' ? 'slides' : 'tutorial'} at time of recording</a></td></tr>
<tr><td><strong>License</strong></td><td><a href="https://creativecommons.org/licenses/by/4.0/">CC-BY</a></td></tr>
${rec?.cyoa ? `<tr><td><strong>Note</strong></td><td>This is a <b>Choose-your-own-adventure</b> video. This means the recording consists of multiple videos, and you will be able to choose your next video at the end of each segment.</td></tr>` : ''}
</tbody>
</table>
</div>
</div>
<br><br>`
            })
            .join('\n')
          const body = `<section class="tutorial">
<h1 data-toc-skip>Recordings - ${esc(title)} </h1>
<div class="row">
<div class="col-md-10">
<p>This is a collection of recordings from various training events where the <b>${esc(title)}</b> tutorial was taught by members of the GTN community. The tutorial may have changed after the recording was made; below each video you will find a link to the tutorial as it appeared at the time of recording.</p>
<p><b>Want to add your own recording?</b> We would love to have it to our library!</p>
<a class="btn btn-info" href="/training-material/faqs/gtn/recordings_add.html">Add your Recording!</a>
</div>
<div class="col-md-2">
<img src="/training-material/assets/images/gtn-videolibrary-logo.png" style="float: right" alt="GTN video library logo" />
</div>
</div>
${recHtml}
</section>`
          return pageShell(
            `Recordings for ${title} / ${title} / ${String(data.topics[topic]?.title || topic)}`,
            body,
          )
        }
        // GA4GH TRS endpoints + RO-Crate zip per workflow, mirroring
        // _plugins/api.rb (TRS) + _plugins/gtn/ro-crate.rb. Workflow
        // pages link both (trs_url for Galaxy import; rocrate.zip
        // download button); neither was emitted, so both 404'd on the
        // new site while resolving on the old. Files are emitted with
        // .json keys exactly as the Ruby generator wrote them: the
        // extensionless version URL cannot coexist on disk with the
        // {wfname}/GALAXY/ directory (file-vs-directory collision,
        // which fails the Rolldown write), and old hosting served
        // the extensionless URL from the .json file ($uri.json
        // fallback; direct .json URLs 404 there). Plain static
        // servers without that fallback only resolve the .json form.
        // Deviation: no graph.png sketch in the crate (Ruby renders
        // it via Graphviz `dot`, unavailable in this build env), so
        // the crate omits graph.png hasPart/image references.
        const emitTrsAndCrate = (topic: string, lite: any, wfName: string, info: any, rel: string) => {
          const wf = info.wf
          const wfid = `${topic}-${lite.slug}`
          const wfname = info.base.toLowerCase().replace(/[^a-z0-9]/g, '-')
          const trsBase = `api/ga4gh/trs/v2/tools/${wfid}/versions/${wfname}`
          const blob = JSON.stringify({
            id: wfname,
            url: `${siteUrl}/topics/${topic}/tutorials/${lite.slug}/tutorial.html`,
            name: 'v1',
            author: [],
            descriptor_type: ['GALAXY'],
          })
          emitNew(`${trsBase}.json`, blob)
          let gaText = ''
          try {
            gaText = fs.readFileSync(path.join(root, rel), 'utf8')
          } catch {}
          const descriptor = JSON.stringify({ content: gaText, checksum: [], url: null })
          emitNew(`${trsBase}/GALAXY/descriptor.json`, descriptor)
          // RO-Crate
          const tutFm = readFm(`topics/${topic}/tutorials/${lite.slug}/tutorial.md`).fm
          const creators = arrOf(wf.creator)
          const creatorId = (c: any, i: number): string => {
            const id = String(c?.identifier || '')
            if (id) return /^https?:\/\//.test(id) ? id : `https://orcid.org/${id.replace(/^https:\/\/orcid\.org\//, '')}`
            return `#creator-${wfname}-${i}`
          }
          const name2md = (id: string) =>
            `[${nameOf(id)}](https://training.galaxyproject.org/training-material/hall-of-fame/${id}/)`
          const contribLines: string[] = []
          const pushContrib = (label: string, parts: string[]) => {
            const clean = parts.filter(Boolean)
            if (clean.length) contribLines.push(`**${label}**: ${clean.join(', ')}`)
          }
          pushContrib('Workflow Author(s)', creators.map((c: any) => String(c?.name || '')))
          pushContrib('Tutorial Author(s)', authorsOf(tutFm).map(name2md))
          pushContrib('Tutorial Contributor(s)', nonAuthorsOf(tutFm).map(name2md))
          pushContrib('Funder(s)', idsOf(tutFm.contributions?.funding).map(name2md))
          const featureLines: string[] = []
          if (info.tests)
            featureLines.push('* Includes [Galaxy Workflow Tests](https://training.galaxyproject.org/training-material/faqs/gtn/gtn_workflow_testing.html)')
          if (info.report)
            featureLines.push('* Includes a [Galaxy Workflow Report](https://training.galaxyproject.org/training-material/faqs/galaxy/workflows_report_view.html)')
          if (info.comments)
            featureLines.push('* Uses [Galaxy Workflow Comments](https://galaxyproject.org/news/2024-04-26-workflows-workflows-workflows/#-workflow-comments)')
          if (info.subworkflows)
            featureLines.push('* Uses [subworkflows](https://training.galaxyproject.org/training-material/topics/galaxy-interface/tutorials/workflow-editor/tutorial.html#embedding-a-workflow-within-a-workflow)')
          const description = [
            String(wf.annotation || ''),
            '',
            '## Associated Tutorial',
            '',
            `This workflows is part of the tutorial [${stripTags(lite.title)}](${siteUrl}/topics/${topic}/tutorials/${lite.slug}/tutorial.html), available in the [GTN](https://training.galaxyproject.org)`,
            ...(featureLines.length ? ['', '## Features', '', ...featureLines] : []),
            ...(contribLines.length ? ['', '## Thanks to...', '', contribLines.join('\n\n')] : []),
          ].join('\n').trim()
          const wfurlid = `${siteUrl}/${rel.replace(/\.ga$/, '.html')}`
          const modYmd = modOf(rel)
          const crate: any = {
            '@context': ['https://w3id.org/ro/crate/1.1/context'],
            '@graph': [
              {
                '@id': 'ro-crate-metadata.json',
                '@type': 'CreativeWork',
                about: { '@id': wfurlid },
                conformsTo: { '@id': 'https://w3id.org/ro/crate/1.1' },
              },
              {
                '@id': wfurlid,
                '@type': 'Dataset',
                name: String(wf.name || info.base),
                description,
                version: `${modCounts.get(rel) || 0}.0`,
                license: wf.license ? `https://spdx.org/licenses/${wf.license}` : 'https://spdx.org/licenses/CC-BY-4.0',
                datePublished: modYmd ? `${modYmd}T00:00:00.000+00:00` : '',
                mainEntity: { '@id': `${wfname}.ga` },
                hasPart: [{ '@id': `${wfname}.ga` }],
              },
              {
                '@id': `${wfname}.ga`,
                '@type': ['File', 'SoftwareSourceCode', 'ComputationalWorkflow'],
                author: creators.map((c: any, i: number) => ({ '@id': creatorId(c, i) })),
                name: String(wf.name || info.base),
                programmingLanguage: { '@id': 'https://w3id.org/workflowhub/workflow-ro-crate#galaxy' },
              },
              {
                '@id': 'https://w3id.org/workflowhub/workflow-ro-crate#galaxy',
                '@type': 'ComputerLanguage',
                identifier: { '@id': 'https://galaxyproject.org/' },
                name: 'Galaxy',
                url: { '@id': 'https://galaxyproject.org/' },
                version: '23.1',
              },
              ...creators.map((c: any, i: number) => ({
                '@id': creatorId(c, i),
                '@type': String(c?.class || 'Person'),
                name: String(c?.name || ''),
              })),
            ],
          }
          const modGa: any = JSON.parse(JSON.stringify(wf))
          const cap = (t: string) => {
            const s = t.replace(/^\^name:/i, '')
            return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s
          }
          modGa.tags = [...new Set([...arrOf(modGa.tags).map((t: any) => cap(String(t))), 'GTN', 'Galaxy'])]
          delete modGa.creator
          const zip = zipStore([
            { name: 'ro-crate-metadata.json', data: Buffer.from(JSON.stringify(crate, null, 2) + '\n', 'utf8') },
            { name: `${wfname}.ga`, data: Buffer.from(JSON.stringify(modGa, null, 2) + '\n', 'utf8') },
          ])
          emitNew(`api/workflows/${topic}/${lite.slug}/${wfname}/rocrate.zip`, zip)
        }
        for (const topic of Object.keys(data.topics || {}).sort()) {
          // Synthetic tag topics (by_tag_*) have no feeds/pages in the
          // Jekyll build (their tutorial pages live under the real topics).
          if (data.topics[topic]?.tag_based || topic.startsWith('by_tag_')) continue
          // allLitesFor includes draft tutorials (see draftLitesFor):
          // Jekyll emitted recordings + workflow pages for every
          // material regardless of draft.
          for (const lite of allLitesFor(topic)) {
            try {
              emitNew(
                `topics/${topic}/tutorials/${lite.slug}/recordings/index.html`,
                recordingsPageHtml(topic, lite),
              )
            } catch (e) {
              console.warn(`[gtn] recordings page failed for ${topic}/${lite.slug}:`, e)
            }
            const wfNames: string[] = lite.workflows || []
            if (!wfNames.length) continue
            const infos: { name: string; info: any }[] = []
            for (const wfName of wfNames) {
              const rel = `topics/${topic}/tutorials/${lite.slug}/workflows/${wfName}`
              const info = wfInfo(rel)
              if (!info) continue
              infos.push({ name: wfName, info })
              try {
                emitNew(
                  rel.replace(/\.ga$/, '.html'),
                  workflowPageHtml(topic, lite, wfName, info, wfNames.length),
                )
              } catch (e) {
                console.warn(`[gtn] workflow page failed for ${rel}:`, e)
              }
              try {
                emitTrsAndCrate(topic, lite, wfName, info, rel)
              } catch (e) {
                console.warn(`[gtn] TRS/RO-Crate emission failed for ${rel}:`, e)
              }
            }
            if (!infos.length) continue
            try {
              const listRel = `topics/${topic}/tutorials/${lite.slug}/workflows/index.html`
              const html = workflowListHtml(topic, lite, infos)
              const existing = bundle[listRel]
              if (existing) {
                const src = existing.source ? String(existing.source) : ''
                if (!src.includes('<table')) existing.source = html
              } else {
                this.emitFile({ type: 'asset', fileName: listRel, source: html })
              }
              // VitePress renders the authored page to this same path
              // after bundle generation, overwriting the emitted
              // asset; queue the post-render overwrite (watcher below).
              pendingLists.push({ file: listRel, html })
            } catch (e) {
              console.warn(`[gtn] workflow list page failed for ${topic}/${lite.slug}:`, e)
            }
          }
        }
        // Post-render overwrite for workflow list pages: VitePress
        // writes authored pages to dist after generateBundle runs,
        // clobbering the assets emitted above at the same paths.
        // A detached watcher replaces each list page once stable,
        // unless the rendered page already contains a <table>
        // (built by other means). Bounded by a 15-minute deadline;
        // manifest/script live in the gitignored .generated dir.
        if (pendingLists.length) {
          try {
            const genDir = path.join(root, '.vitepress', '.generated')
            fs.mkdirSync(genDir, { recursive: true })
            const manifestPath = path.join(genDir, 'gtn-workflow-lists.json')
            fs.writeFileSync(
              manifestPath,
              JSON.stringify({
                outDir: path.join(root, '.vitepress', 'dist'),
                lists: pendingLists,
              }),
            )
            const watcherPath = path.join(genDir, 'gtn-workflow-lists-watcher.mjs')
            // Gate on hashmap.json: VitePress writes it only after
            // every page has been rendered, i.e. after the authored
            // pages have overwritten the emitted assets. Requiring
            // it to be newer than the manifest (written just before
            // spawn) distinguishes this build from a previous one.
            fs.writeFileSync(
              watcherPath,
              [
                "import * as fs from 'node:fs'",
                "import * as path from 'node:path'",
                'const manifestPath = process.argv[2]',
                'const manifest = JSON.parse(fs.readFileSync(manifestPath, \'utf8\'))',
                'const manifestMtime = fs.statSync(manifestPath).mtimeMs',
                'const hashmap = path.join(manifest.outDir, \'hashmap.json\')',
                'const deadline = Date.now() + 15 * 60 * 1000',
                'const tick = () => {',
                '  let fresh = false',
                '  try { fresh = fs.statSync(hashmap).mtimeMs > manifestMtime } catch {}',
                '  if (!fresh) {',
                '    if (Date.now() > deadline) process.exit(0)',
                '    return',
                '  }',
                '  for (const l of manifest.lists) {',
                '    const dest = path.join(manifest.outDir, l.file)',
                '    try {',
                "      const cur = fs.readFileSync(dest, 'utf8')",
                "      if (!cur.includes('<table')) fs.writeFileSync(dest, l.html)",
                '    } catch {}',
                '  }',
                '  process.exit(0)',
                '}',
                'setInterval(tick, 500)',
                '',
              ].join('\n'),
            )
            const child = spawn(process.execPath, [watcherPath, manifestPath], {
              detached: true,
              stdio: 'ignore',
            })
            child.unref()
          } catch (e) {
            console.warn('[gtn] workflow-list post-render watcher not started:', e)
          }
        }
      }
      try {
        emitGenerated()
      } catch (e) {
        console.error('[gtn] Jekyll-generated pages/feeds emission failed:', e)
        if (strict) throw e
      }
    },
  }
}

/** Build a full remark deck document (mirrors base_slides.html). */
function buildSlidesDeck(
  fm: Record<string, any>,
  body: string,
  relSlash: string,
  data: ReturnType<typeof scanSite>,
): string {
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const topicName =
    fm.topic_name || relSlash.split('/')[1] || ''
  const slug = relSlash.split('/').slice(-2, -1)[0] || ''
  const langSuffix = relSlash.match(/slides((?:_[A-Z]+)*)\.html$/)?.[1] || ''
  const authorIds = ((fm.contributions?.authorship || fm.contributors || []) as any[]).map(
    (x: any) => String(typeof x === 'object' ? x?.userid ?? x?.id ?? '' : x),
  )
  const authorBadges = authorIds
    .map((id) => {
      if (!id) return ''
      const person =
        (data.contributors as any)[id] ||
        Object.values(data.contributors as any).find(
          (c: any) => String(c?.id || '').toLowerCase() === id.toLowerCase(),
        )
      if (!person) return esc(id)
      const pid = String(person.id || id)
      const name = String(person.name || pid)
      const orcidImg = person.orcid
        ? `<img src="/training-material/assets/images/orcid.png" alt="orcid logo" width="36" height="36"/>`
        : ''
      return `<a href="/training-material/hall-of-fame/${esc(pid)}/" class="contributor-badge contributor-${esc(pid)}">${orcidImg}<img src="${esc(String(person.avatarUrl || '/training-material/assets/images/avatar.png'))}" alt="${esc(name)}"/>${esc(name)}</a>`
    })
    .filter(Boolean)
  const authorLine = authorBadges.length
    ? `<div class="contributors-line">${authorBadges.join(' ')}</div>`
    : ''
  const listSlide = (heading: string, items: any[] | undefined, icon: string) =>
    items?.length
      ? `### ${icon} ${heading}\n\n${items.map((x) => `- ${x}`).join('\n')}\n\n---\n`
      : ''
  const reqs: string[] = []
  const pushReqs = (list: any) => {
    if (!Array.isArray(list)) return
    for (const r of list) {
      if (typeof r === 'string') reqs.push(`- ${r}`)
      else if (r?.type === 'internal' && r.topic_name) {
        if (!r.tutorials?.length)
          reqs.push(
            `- [${(data.topics as any)[r.topic_name]?.title || r.topic_name}](/training-material/topics/${r.topic_name}/)`,
          )
        else
          for (const t of r.tutorials)
            reqs.push(
              `- [${r.topic_name} / ${t}](/training-material/topics/${r.topic_name}/tutorials/${t}/tutorial.html)`,
            )
      } else if (r?.title) reqs.push(`- [${r.title}](${r.url || '#'})`)
    }
  }
  pushReqs((data.topics as any)[topicName]?.requirements)
  pushReqs(fm.requirements)

  const escapedBody = body
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  // Drop leading/trailing slide separators left by frontmatter/includes so
  // assembly below cannot produce empty slides from doubled `---` lines.
  const cleanBody = escapedBody
    .replace(/^\s*(?:---[ \t]*\n\s*)+/, '\n')
    .replace(/(?:\s*---[ \t]*)+\s*$/, '\n')
  const hasBody = cleanBody.trim().length > 0
  const hasPreBody = Boolean(
    reqs.length || fm.questions?.length || fm.objectives?.length,
  )
  const bodySep = hasBody && !hasPreBody ? '---\n\n' : ''
  const keySep = hasBody || !hasPreBody ? '---\n\n' : ''

  const rawTitle = String(fm.title || slug)
  const titleParts = rawTitle
    .split(/<br\s*\/?>/gi)
    .map((part) => part.replace(/<[^>]*>/g, '').trim())
    .filter(Boolean)
  const titleText = titleParts.join(' ').replace(/\s+/g, ' ').trim()
  // <br> in fm.title -> one <h1> with <br/>s (markdown `# line` would
  // demote every part after the first to body text, as upstream Jekyll
  // renders the whole title inside a single <h1>).
  const titleHeading = `<h1>${titleParts.map(esc).join('<br/>')}</h1>`
  const footnoteParts: string[] = []
  if (fm.short_id)
    footnoteParts.push(
      `<i class="fa fa-fingerprint"></i><abbr title="Persistent URL">PURL</abbr>: <a href="https://gxy.io/GTN:${esc(String(fm.short_id))}">gxy.io/GTN:${esc(String(fm.short_id))}</a>`,
    )
  if (fm.video)
    footnoteParts.push(
      `<i class="fa fa-video"></i> <a href="/training-material/videos/watch.html?v=/${topicName}/tutorials/${slug}/slides${langSuffix}">Video slides</a>`,
    )
  footnoteParts.push(
    `<i class="fa fa-file-alt"></i> <a href="slides-plain${langSuffix}.html">Plain-text slides</a>`,
  )
  footnoteParts.push(
    `Human authored (<a href="/training-material/AI-policy.html">GTN AI Policy</a>)`,
  )
  const footnoteLine = footnoteParts.filter(Boolean).join(' | ')

  // Deck logo mirrors base_slides.html: fm.logo "GTN" (or unset) uses the
  // site GTN logo, any other value is a path/URL; fm.small_logo overrides
  // the footer logo, which otherwise falls back to GTN-60px for GTN decks.
  const logoRaw = String(fm.logo || 'GTN').trim()
  const logoUrl = (p: string) =>
    /^https?:\/\//.test(p) ? p : `/training-material/${p.replace(/^\//, '')}`
  const coverLogo =
    logoRaw === 'GTN' ? '/training-material/assets/images/GTNLogo1000.png' : logoUrl(logoRaw)
  const smallLogo = fm.small_logo
    ? logoUrl(String(fm.small_logo))
    : logoRaw === 'GTN'
      ? '/training-material/assets/images/GTN-60px.png'
      : coverLogo
  const logoAlt = logoRaw === 'GTN' ? 'Galaxy Training Network' : 'page logo'
  // No .inverse rule exists in themes/slides.gen.css or remark's built-in
  // styles, so scope one to the first (title) slide container only; remark
  // propagates the layout slide's class to every slide.
  return `<!DOCTYPE html>
<html lang="${esc(String(fm.lang || 'en'))}">
<head>
<meta charset="utf-8">
<meta http-equiv="x-ua-compatible" content="ie=edge">
<meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no">
<title>${esc(titleText)}</title>
<link rel="shortcut icon" href="/training-material/favicon.ico" type="image/x-icon">
<link rel="stylesheet" href="/training-material/assets/fontawesome/css/all.min.css">
<link rel="stylesheet" href="/training-material/assets/css/vars.gen.css">
<link rel="stylesheet" href="/training-material/assets/css/themes.gen.css">
<link rel="stylesheet" href="/training-material/assets/css/slides.gen.css">
<style>
body.remark-container a{color:var(--hyperlink)}
body.remark-container :not(pre)>code{color:var(--text-color-inline-code);background-color:var(--background-color-inline-code)}
body.remark-container .contributor-badge{margin:.2em}
body.remark-container .contributor-badge img{width:2em;height:2em;flex:none;object-fit:cover}
.remark-slide-container:nth-child(1) .remark-slide-content.inverse{background:#272822;color:#cccccc}
.remark-slide-container:nth-child(1) .remark-slide-content.inverse h1,.remark-slide-container:nth-child(1) .remark-slide-content.inverse h2{color:#f3f3f3}
.remark-slide-container:nth-child(1) .remark-slide-content.inverse a{color:#77bbff}
.remark-slide-container:nth-child(1) .remark-slide-content.inverse .footnote{color:#aaaaaa}
.remark-slide-container:nth-child(1) .remark-slide-content.inverse img.cover-logo{background:#ffffff!important;border-radius:.5em;padding:.4em .8em}
/* Portrait phones: remark scales the 1210x681 slide to viewport width
   (0.32x at 390px), so base type rendered at ~6px and footnotes at
   ~5px. Counter-scale inside the slide (design px) and reclaim the
   4em side padding; header/footer chrome gets the same bump. Title
   slide footnotes flow after the badges instead of sitting absolute
   (bottom:2em/4em inline) where the larger type overlapped the h1. */
@media (max-width:640px) and (orientation:portrait){
body.remark-container .remark-slide-content{font-size:30px;padding:24px 40px;overflow-y:auto}
body.remark-container h1{font-size:58px}
body.remark-container h2{font-size:50px}
body.remark-container h3{font-size:40px}
body.remark-container p,body.remark-container li{line-height:1.35}
body.remark-container .remark-code{font-size:22px}
body.remark-container img{max-width:100%;max-height:500px}
body.remark-container img.cover-logo{max-height:5.2em}
body.remark-container .footnote{font-size:25px;line-height:1.35;width:94%;left:3%}
body.remark-container .my-header span{font-size:28px;top:14px;left:22px}
body.remark-container .my-header a{padding:6px 8px}
body.remark-container .my-footer img{height:68px!important}
body.remark-container .remark-slide-number{font-size:26px}
body.remark-container .remark-slide-container:nth-child(1) .remark-slide-content h1{font-size:52px}
body.remark-container .remark-slide-container:nth-child(1) .remark-slide-content img.cover-logo{max-height:4.4em}
body.remark-container .remark-slide-container:nth-child(1) .contributors-line{margin-bottom:.4rem}
body.remark-container .remark-slide-container:nth-child(1) .remark-slide-content .footnote{position:static!important;width:auto;font-size:21px;line-height:1.3;margin-top:.45em}
}
</style>
<meta name="theme-color" content="#2c3143">
</head>
<body data-brightness="auto" data-contrast="auto" data-baseurl="/training-material">
<textarea id="source">
name: inverse
layout: true
class: center, middle, inverse

<div class="my-header"><span>
<a href="/training-material/topics/${topicName}" title="Return to topic page"><i class="fa fa-level-up" aria-hidden="true"></i></a>
<a href="https://github.com/galaxyproject/training-material/edit/main/topics/${topicName}/tutorials/${slug}/slides${langSuffix}.html"><i class="fa fa-pencil" aria-hidden="true"></i></a>
</span></div>

<div class="my-footer"><span>
<img src="${smallLogo}" alt="${logoAlt}" style="height: 40px;"/>
</span></div>

---
class: center, middle, inverse

<img src="${coverLogo}" alt="${logoAlt}" class="cover-logo"/>
<br/>

${titleHeading}

<br/>
<br/>

${authorLine}

<div class="footnote" style="bottom: 4em;">
  ${footnoteLine}
</div>

<div class="footnote" style="bottom: 2em;">
    <strong>Tip: </strong>press <kbd>P</kbd> to view the presenter notes | <i class="fa fa-arrows"></i> Use arrow keys to move between slides
</div>

???
Presenter notes contain extra information which might be useful if you intend to use these slides for teaching.

Press \`P\` again to switch presenter notes off

Press \`C\` to create a new window where the same presentation will be displayed.
This window is linked to the main window. Changing slides on one will cause the
slide to change on the other.

Useful when presenting.

${reqs.length ? `---\n\n## Requirements\n\nBefore diving into this slide deck, we recommend you to have a look at:\n\n${reqs.join('\n')}\n\n---\n` : ''}${listSlide('Questions', fm.questions, '')}${listSlide('Objectives', fm.objectives, '')}${bodySep}${cleanBody}

${keySep}${listSlide('Key points', fm.key_points, '')}
## Thank You!

This material is the result of a collaborative work. Thanks to the [Galaxy Training Network](https://training.galaxyproject.org) and all the contributors!

${authorLine}

<div style="display: flex;flex-direction: row;align-items: center;justify-content: center;">
<img src="${coverLogo}" alt="${logoAlt}" style="height: 100px;"/>
</div>

Tutorial Content is licensed under <a rel="license" href="https://spdx.org/licenses/${esc(String(fm.license || 'CC-BY-4.0'))}">${esc(String(fm.license || 'Creative Commons Attribution 4.0 International License'))}</a>.<br/>
${fm.copyright ? esc(String(fm.copyright)) : ''}
</textarea>
<script src="/training-material/assets/js/remark-latest.min.js"></script>
<script src="/training-material/assets/js/clipboard.min.js"></script>
<script>
  var slideshow = remark.create({navigation: {scroll: false}, ratio: '16:9'});
  var hljs = remark.highlighter.engine;
  var snippets = document.querySelectorAll('code.remark-code');
  [].forEach.call(snippets,function(snippet){
    snippet.firstChild.insertAdjacentHTML('beforebegin','<button class="btn btn-light" data-clipboard-snippet><i class="fa fa-copy"></i>&nbsp;Copy</button>');
  });
  var clipboardSnippets = new ClipboardJS('[data-clipboard-snippet]',{
    target: function(trigger){ return trigger.parentElement; }
  });
</script>
</body>
</html>
`
}

/** Render one slides source file to a deck HTML string. */
function renderDeckForFile(
  root: string,
  plugin: { absRefs: Set<string> },
  relSlash: string,
): string | null {
  const file = path.join(root, relSlash)
  let code: string
  try {
    code = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
  const data = scanSite(root)
  code = dedupeFrontmatter(code)
  const { fm, body } = parseFrontmatter(code)
  if (!fm.url) fm.url = '/' + relSlash
  setPageDir(fm)
  const ctx: Ctx = {
    fm,
    vars: {},
    includeParams: {},
    fileDir: path.dirname(file),
    citedKeys: [],
    servers: (data as any).serversFull,
  }
  let expanded = expandLiquid(
    replaceGtnStatsSnippetPlain(body, data),
    ctx,
    data,
    root,
    0,
    plugin.absRefs,
  )
  // Resolve relative asset URLs against the slides file location and
  // register them for copying (decks are static HTML, no asset imports).
  // Root-relative URLs re-gain the /training-material base that
  // expandLiquid strips (remark decks get no VitePress base rewriting).
  const dirSlash = relSlash.slice(0, relSlash.lastIndexOf('/') + 1)
  const resolveRel = (target: string): string => {
    if (/^(https?:)?\/\//.test(target) || target.startsWith('#') || target.startsWith('data:')) return target
    if (target.startsWith('/training-material/')) return target
    if (target.startsWith('/')) return '/training-material' + target
    const joined = path.posix.normalize(dirSlash + target.split(/[?#]/)[0])
    const suffix = target.slice(target.split(/[?#]/)[0].length)
    plugin.absRefs.add(joined)
    return '/training-material/' + joined + suffix
  }
  expanded = expanded
    .replace(/(!\[[^\]]*\]\()([^)\s]+)/g, (_m, pre, url) => pre + resolveRel(url))
    .replace(/(src|href)="([^"]+)"/g, (_m, attr, url) =>
      /^(https?:)?\/\//.test(url) || url.startsWith('#')
        ? _m
        : `${attr}="${resolveRel(url)}"`,
    )
  for (const a of [
    'assets/js/remark-latest.min.js',
    'assets/js/clipboard.min.js',
    'assets/css/slides.gen.css',
    'assets/css/themes.gen.css',
    'assets/css/vars.gen.css',
    'assets/fontawesome/css/all.min.css',
    'assets/images/GTNLogo1000.png',
    'assets/images/GTN-60px.png',
  ]) plugin.absRefs.add(a)
  for (const p of [fm.logo, fm.small_logo]) {
    const s = String(p || '').trim()
    if (s && s !== 'GTN' && !/^https?:\/\//.test(s)) plugin.absRefs.add(s.replace(/^\//, ''))
  }
  expanded = prefixDeckBaseLinks(expanded)
  return buildSlidesDeck(fm, expanded, relSlash, data)
}
