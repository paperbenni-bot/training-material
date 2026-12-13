import * as fs from 'node:fs'
import * as path from 'node:path'
import { execSync } from 'node:child_process'
import { compile as sassCompile } from 'sass'
import { stringify as stringifyYaml } from 'yaml'
import { scanSite, parseFrontmatter, onlyTopics } from './gtn-scan.ts'
import { expandLiquid } from './plugins/gtn/expand.ts'
import {
  dedupeFrontmatter,
  formatBibliographyEntry,
  bibSortKey,
  bibFirstAuthorShort,
  bibEntryYear,
  bibDoi,
} from './plugins/gtn/liquid.ts'
import type { Ctx } from './plugins/gtn/types.ts'
import { balanceHtml, fenceMask } from './plugins/gtn/sanitize.ts'

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Generate hall-of-fame/<id>/index.md contributor pages (gitignored).
 *  Mirrors _plugins/author-page.rb output locations, which emits a page
 *  for EVERY contributor (not only tutorial authors) — generating only
 *  for byContributor ids left ~360 contributor links (author badges,
 *  funder fallbacks, chips) pointing at 404s. */
function generateContributorPages(root: string, data: ReturnType<typeof scanSite>) {
  const base = path.join(root, 'hall-of-fame')
  fs.mkdirSync(base, { recursive: true })
  const wanted = new Set<string>()
  for (const id of Object.keys(data.contributors)) {
    if (/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) wanted.add(id)
  }
  // Remove stale generated dirs only (idempotent: unchanged files are
  // not rewritten, so the dev watcher does not restart-loop).
  try {
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (e.isDirectory() && !wanted.has(e.name)) {
        fs.rmSync(path.join(base, e.name), { recursive: true, force: true })
      }
    }
  } catch {}

  // scanSite's byContributor excludes draft tutorials
  // (fm draft: true), but Jekyll's author-page generator pushes
  // every tutorial_hands_on page regardless of draft, and
  // VitePress renders draft tutorial pages. Append any on-disk
  // tutorial.md entries missing from byContributor (deduped by
  // link) so hall-of-fame lists match the old site.
  const extraByContributor = new Map<string, { title: string; link: string }[]>()
  {
    const knownLinks = new Map<string, Set<string>>()
    for (const [cid, list] of Object.entries(data.byContributor || {})) {
      knownLinks.set(cid, new Set(list.map((t: any) => t.link)))
    }
    const pushExtra = (rawId: string, entry: { title: string; link: string }) => {
      const id = String(rawId || '').trim()
      if (!id) return
      const key =
        id in data.contributors
          ? id
          : Object.keys(data.contributors).find((k) => k.toLowerCase() === id.toLowerCase())
      if (!key) return
      if (!knownLinks.has(key)) knownLinks.set(key, new Set())
      if (knownLinks.get(key)!.has(entry.link)) return
      knownLinks.get(key)!.add(entry.link)
      const arr = extraByContributor.get(key) || []
      arr.push(entry)
      extraByContributor.set(key, arr)
    }
    try {
      const onlyT = onlyTopics()
      for (const topic of fs.readdirSync(path.join(root, 'topics')).sort()) {
        // Subset builds: scanSite filters byContributor to the only
        // topics; keep hall lists consistent (no links to excluded
        // topics' pages, which are srcExcluded from subset dists).
        if (onlyT && !onlyT.includes(topic)) continue
        let slugs: string[] = []
        try {
          slugs = fs.readdirSync(path.join(root, 'topics', topic, 'tutorials'))
        } catch {
          continue
        }
        for (const slug of slugs.sort()) {
          const rel = `topics/${topic}/tutorials/${slug}/tutorial.md`
          let fm: Record<string, any>
          try {
            fm = parseFrontmatter(dedupeFrontmatter(fs.readFileSync(path.join(root, rel), 'utf8'))).fm
          } catch {
            continue
          }
          const raw: any[] =
            (fm.contributors as any[]) || (fm.contributions?.authorship as any[]) || []
          const entry = {
            title: plainTitle(fm, slug),
            link: `/training-material/topics/${topic}/tutorials/${slug}/tutorial.html`,
          }
          for (const x of raw) {
            const cid = String(
              typeof x === 'object' && x !== null ? (x as any).userid ?? (x as any).id ?? '' : x,
            )
            pushExtra(cid, entry)
          }
        }
      }
    } catch {}
  }

  for (const id of Object.keys(data.contributors)) {
    const c = data.contributors[id]
    if (!c) continue
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) continue
    const tuts = [...(data.byContributor[id] || []), ...(extraByContributor.get(id) || [])]
    const avatar = c.avatarUrl.replace('?s=72', '?s=120')
    const links: string[] = []
    if (c.github) links.push(`- GitHub: [${esc(id)}](https://github.com/${id})`)
    if (c.orcid) links.push(`- ORCID: [${esc(c.orcid)}](https://orcid.org/${esc(c.orcid)})`)
    if (c.url) links.push(`- Website: [${esc(c.url)}](${c.url})`)
    const tutList = [...tuts]
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((t) => `- [${t.title.replace(/[\[\]]/g, '')}](${t.link})`)
      .join('\n')
    const md = `---
title: ${JSON.stringify(c.name)}
description: ${JSON.stringify(`Contributor page for ${c.name}`)}
---

# ${esc(c.name)}

<img src="${avatar}" alt="${esc(c.name)} avatar" width="120" />

${c.bio ? `${c.bio}\n` : ''}
${links.length ? links.join('\n') + '\n' : ''}
## Tutorials (${tuts.length})

${tutList}
`
    const dir = path.join(base, id)
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, 'index.md')
    let existing = ''
    try {
      existing = fs.readFileSync(target, 'utf8')
    } catch {}
    if (existing !== md) fs.writeFileSync(target, md)
  }
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function writeIfChanged(file: string, content: string) {
  let existing = ''
  try {
    existing = fs.readFileSync(file, 'utf8')
  } catch {}
  if (existing !== content) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
}

/** Generated by-tag pages (tags/<slug>/) and tag_based topic indexes,
 *  mirroring _plugins/by-tag-pages.rb + SyntheticTopicGenerator. */
function generateTagPages(root: string, data: ReturnType<typeof scanSite>) {
  for (const topic of Object.values(data.topics)) {
    if (topic.name.startsWith('by_tag_') && topic.hidden) {
      const tag = topic.name.slice('by_tag_'.length)
      writeIfChanged(
        path.join(root, 'tags', slugify(tag), 'index.md'),
        `---\nlayout: topic\ntopic_name: ${JSON.stringify(topic.name)}\ntitle: ${JSON.stringify(topic.title || tag)}\n---\n`,
      )
      writeIfChanged(
        path.join(root, 'tags', slugify(tag), 'embed.md'),
        `---\nlayout: topic-embed\ntopic_name: ${JSON.stringify(topic.name)}\ntitle: ${JSON.stringify(topic.title || tag)}\n---\n`,
      )
    } else if (topic.tag_based) {
      const idx = path.join(root, 'topics', topic.name, 'index.md')
      if (!fs.existsSync(idx)) {
        writeIfChanged(
          idx,
          `---\nlayout: topic\ntopic_name: ${JSON.stringify(topic.name)}\ntitle: ${JSON.stringify(topic.title)}\n---\n`,
        )
      }
    }
  }
}

function plainTitle(fm: Record<string, any>, slug: string): string {
  const t = String(fm.title || slug)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
  return t || slug
}

/** Unwrap remark container classes (`.image-55[ ... ]`, `.pull-left[ ... ]`)
 *  keeping the inner markdown. Bracket-stack based so nested containers,
 *  markdown links/images inside containers, and multi-line images (alt
 *  text spanning lines) all unwrap correctly. Fenced/inline code is
 *  copied verbatim (its brackets are literal). */
function unwrapRemarkContainers(text: string): string {
  const fenceRe = /^\s*(`{3,}|~{3,})/
  const stack: string[] = []
  const out: string[] = []
  let fence: string | null = null
  for (const line of text.split('\n')) {
    if (fence) {
      out.push(line)
      const m = line.match(fenceRe)
      if (m && m[1][0] === fence) fence = null
      continue
    }
    let res = ''
    let i = 0
    while (i < line.length) {
      const ch = line[i]
      if (ch === '\\' && i + 1 < line.length) {
        res += ch + line[i + 1]
        i += 2
        continue
      }
      if (ch === '`') {
        const end = line.indexOf('`', i + 1)
        if (end === -1) {
          res += ch
          i++
          continue
        }
        res += line.slice(i, end + 1)
        i = end + 1
        continue
      }
      if (ch === '.' && !/[A-Za-z0-9_-]/.test(res[res.length - 1] || '')) {
        const m = /^\.(?:[A-Za-z][\w-]*\.)*[A-Za-z][\w-]*\[/.exec(line.slice(i))
        if (m) {
          stack.push('container')
          i += m[0].length
          continue
        }
      }
      if (ch === '[') stack.push('bracket')
      else if (ch === ']') {
        if (stack[stack.length - 1] === 'container') {
          stack.pop()
          i++
          continue
        }
        if (stack[stack.length - 1] === 'bracket') stack.pop()
      }
      res += ch
      i++
    }
    out.push(res)
    const fm = res.match(fenceRe)
    if (fm) fence = fm[1][0]
  }
  return out.join('\n')
}

/** Plain-reading cleanup of an expanded deck body: strip one leading
 *  slide separator, drop remark slide-property lines (`class: ...`,
 *  `name: ...`, ...) at slide starts, and convert `???` speaker notes
 *  (until the next `---`, next slide heading, or EOF) into
 *  `**Speaker Notes:** ...` paragraphs. Fenced code passes through. */
function cleanSlidesBody(text: string): string {
  const fenceRe = /^\s*(`{3,}|~{3,})/
  const propRe =
    /^(name|class|layout|count|template|exclude|backgroundImage|backgroundPosition|backgroundRepeat|backgroundSize):/
  const out: string[] = []
  let fence: string | null = null
  let inNotes = false
  let notes: string[] = []
  let seenContent = false
  let strippedLeading = false
  let atSlideStart = true

  const flushNotes = () => {
    const raw = notes
    notes = []
    let start = 0
    let end = raw.length
    while (start < end && raw[start].trim() === '') start++
    while (end > start && raw[end - 1].trim() === '') end--
    if (start >= end) return
    const kept = raw.slice(start, end)
    const structured = kept.some((l) =>
      /^\s*(```|~~~|[-*+]\s|\d+\.\s|>\s|\|)/.test(l),
    )
    let bodyLines: string[]
    if (structured) {
      bodyLines = [...kept]
      if (/^\s*(```|~~~)/.test(bodyLines[0])) bodyLines.unshift('**Speaker Notes:**')
      else bodyLines[0] = `**Speaker Notes:** ${bodyLines[0].trim()}`
    } else {
      bodyLines = [
        `**Speaker Notes:** ${kept.map((l) => l.trim()).filter(Boolean).join(' ')}`,
      ]
    }
    if (out.length && out[out.length - 1].trim() !== '') out.push('')
    out.push(...bodyLines)
  }

  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    const fenceM = line.match(fenceRe)
    if (fence) {
      if (inNotes) notes.push(line)
      else out.push(line)
      if (fenceM && fenceM[1][0] === fence) fence = null
      continue
    }
    if (inNotes) {
      if (trimmed === '???') {
        flushNotes()
        notes = []
        continue
      }
      if (trimmed === '---' || /^#{1,6}\s/.test(trimmed)) {
        flushNotes()
        inNotes = false
        if (trimmed === '---') {
          out.push(line)
          atSlideStart = true
        } else {
          out.push(line)
          atSlideStart = false
        }
        seenContent = true
        continue
      }
      notes.push(line)
      if (fenceM) fence = fenceM[1][0]
      continue
    }
    if (!seenContent && trimmed === '') continue
    if (!seenContent && trimmed === '---' && !strippedLeading) {
      strippedLeading = true
      continue
    }
    if (trimmed === '???') {
      inNotes = true
      notes = []
      seenContent = true
      atSlideStart = false
      continue
    }
    if (atSlideStart && propRe.test(line)) continue
    if (fenceM) fence = fenceM[1][0]
    out.push(line)
    if (trimmed === '---') atSlideStart = true
    else if (trimmed !== '') atSlideStart = false
    if (trimmed !== '') seenContent = true
  }
  if (inNotes) flushNotes()
  return out.join('\n')
}

const PLAIN_ALLOWED_TAGS = new Set([
  'a', 'img', 'br', 'em', 'strong', 'code', 'i', 'b', 'sup', 'sub', 'mark',
  'small', 'u', 's',
])

/** Vue-template safety for the plain body: strip every HTML tag outside
 *  the allowlist (div/span/table/p/samp/...; inner text kept), normalize
 *  `</br>` to `<br>`, and delete invalid end tags (`</␣…`, `<␣/…`).
 *  Fence- and inline-code-aware (fenceMask from sanitize.ts). */
function stripNonAllowlistTags(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines, false)
  return lines
    .map((line, idx) => {
      if (mask.has(idx)) return line
      return line
        .split(/(`[^`\n]*`)/g)
        .map((part, pid) => {
          if (pid % 2 === 1) return part
          let out = part.replace(/<\/br\s*>/gi, '<br>')
          out = out.replace(/<\s+\/[^>]*>?|<\/\s[^>]*>?/g, '')
          out = out.replace(
            /<\/?([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)>/g,
            (m, name) => (PLAIN_ALLOWED_TAGS.has(String(name).toLowerCase()) ? m : ''),
          )
          return out
        })
        .join('')
    })
    .join('\n')
}

/** balanceHtml auto-closes phrasing tags at end of line; on markdown
 *  table rows that lands the closer after the trailing `|` cell
 *  delimiter, so the rendered cell closes with the tag still open
 *  (Vue: "Element is missing end tag"). Move trailing closers that
 *  follow the final pipe to before it. Fence-aware. */
function relocateTableClosers(text: string): string {
  const lines = text.split('\n')
  const mask = fenceMask(lines, false)
  return lines
    .map((line, idx) => {
      if (mask.has(idx) || !/^\s*\|/.test(line)) return line
      const m = line.match(/^(.*\|)\s*((?:<\/[a-zA-Z][\w-]*>\s*)+)$/)
      if (!m) return line
      return m[1].slice(0, -1) + m[2].trim() + '|'
    })
    .join('\n')
}

/** Strip deck-chrome HTML (empty icon tags), convert <img> tags to
 *  markdown images, and resolve relative asset URLs against the deck
 *  directory to absolute /training-material/... paths (mirroring the
 *  deck transform in plugins/gtn/index.ts). Non-allowlisted tags are
 *  stripped afterwards by stripNonAllowlistTags. */
function plainifySlidesBody(text: string, relSlash: string): string {
  const dirSlash = relSlash.slice(0, relSlash.lastIndexOf('/') + 1)
  const resolveRel = (target: string): string => {
    if (
      !target ||
      target.startsWith('#') ||
      target.startsWith('data:') ||
      /^(https?:)?\/\//.test(target)
    )
      return target
    if (target.startsWith('/training-material/')) return target
    if (target.startsWith('/')) return '/training-material' + target
    const base = target.split(/[?#]/)[0]
    const suffix = target.slice(base.length)
    return '/training-material/' + path.posix.normalize(dirSlash + base) + suffix
  }
  const fenceRe = /^\s*(`{3,}|~{3,})/
  const out: string[] = []
  let fence: string | null = null
  for (const line of text.split('\n')) {
    const fenceM = line.match(fenceRe)
    if (fence) {
      out.push(line)
      if (fenceM && fenceM[1][0] === fence) fence = null
      continue
    }
    if (fenceM) {
      fence = fenceM[1][0]
      out.push(line)
      continue
    }
    let l = line
    l = l.replace(/<img\b[^>]*>/gi, (m) => {
      const attr = (name: string) => {
        const mm = m.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'))
        return mm ? (mm[1] ?? mm[2] ?? '') : ''
      }
      const src = attr('src')
      if (!src) return m
      const alt = attr('alt').replace(/[\[\]]/g, '')
      const title = attr('title').replace(/"/g, '')
      return `![${alt}](${resolveRel(src)}${title ? ` "${title}"` : ''})`
    })
    l = l.replace(/<i\b[^>]*><\/i>/gi, '')
    out.push(l)
  }
  // Resolve URLs outside fenced code only (fence contents are literal
  // examples, e.g. a snippet showing a relative src=).
  const resolveChunk = (chunk: string) =>
    chunk
      // Authored image-typos targeting a page (`![alt](…/slides.html)`):
      // as an <img> VitePress tries to import the .html asset and fails.
      // Demote to a plain link (the authored intent in context).
      .replace(
        /!\[([^\]]*)\]\(([^)\s]+\.(?:html?|md)(?:[?#][^)\s]*)?)(\s+(?:"[^"]*"|'[^']*'))?\)/g,
        (_m, alt, url) => `[${alt}](${resolveRel(url)})`,
      )
      .replace(/(!\[[^\]]*\]\()([^)\s]+)/g, (_m, pre, url) => pre + resolveRel(url))
      .replace(/(src|href)="([^"]+)"/g, (_m, attrName, url) =>
        /^(https?:)?\/\//.test(url) || url.startsWith('#')
          ? _m
          : `${attrName}="${resolveRel(url)}"`,
      )
  const parts: string[] = []
  let chunk: string[] = []
  let inFence = false
  const flushChunk = () => {
    if (chunk.length) parts.push(resolveChunk(chunk.join('\n')))
    chunk = []
  }
  for (const line of out) {
    const fenceM = line.match(fenceRe)
    if (fenceM && (!inFence || fenceM[1][0] === fence)) {
      if (!inFence) {
        flushChunk()
        inFence = true
        fence = fenceM[1][0]
      } else {
        parts.push(line)
        inFence = false
        fence = null
        continue
      }
    }
    if (inFence) parts.push(line)
    else chunk.push(line)
  }
  flushChunk()
  return parts.join('\n')
}

/** Generate readable plain-text pages (slides-plain*.md, gitignored)
 *  next to every authored slides*.html remark deck, mirroring the old
 *  Jekyll slides-plain layout. */
function generateSlidesPlain(root: string, data: ReturnType<typeof scanSite>) {
  const files: string[] = []
  const walk = (dir: string) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/^slides(_[A-Z]+)*\.html$/.test(e.name)) files.push(p)
    }
  }
  walk(path.join(root, 'topics'))
  files.sort()

  for (const file of files) {
    try {
      const relSlash = path.relative(root, file).split(path.sep).join('/')
      const slug = relSlash.split('/').slice(-2, -1)[0] || ''
      const code = dedupeFrontmatter(fs.readFileSync(file, 'utf8'))
      const { fm, body } = parseFrontmatter(code)
      if (!fm.url) fm.url = '/' + relSlash
      const ctx: Ctx = {
        fm,
        vars: {},
        includeParams: {},
        fileDir: path.dirname(file),
        citedKeys: [],
        servers: data.serversFull,
      }
      // The gtn_stats snippet's site.* collections are not modelled by
      // expandLiquid (renders all-zero tiles); emit the scan totals as
      // plain text here (the Vue <StatsDashboard/> used on md pages
      // cannot render inside a generated plain page's source body).
      const statsBody = body.replace(
        /\{%\s*snippet\s+faqs\/gtn\/gtn_stats\.md\b[^%]*?%\}/g,
        `**Galaxy Training Network in numbers:** ${data.totals.tutorials} tutorials · ${data.totals.topics} topics · ${data.totals.contributors} contributors`,
      )
      const expanded = expandLiquid(statsBody, ctx, data, root, 0, new Set<string>())
      const plainBody = relocateTableClosers(
        balanceHtml(
          stripNonAllowlistTags(
            plainifySlidesBody(cleanSlidesBody(unwrapRemarkContainers(expanded)), relSlash),
          ),
        ),
      ).trim()
      const title = plainTitle(fm, slug)

      const rawAuthors: any[] = (() => {
        const v = fm.contributions?.authorship || fm.contributors
        if (!v) return []
        return Array.isArray(v) ? v : [v]
      })()
      const authors = rawAuthors
        .map((x: any) => {
          const id = String(typeof x === 'object' ? x?.userid ?? x?.id ?? '' : x).trim()
          if (!id) return null
          const key =
            data.contributors[id] && id in data.contributors
              ? id
              : Object.keys(data.contributors).find(
                  (k) => k.toLowerCase() === id.toLowerCase(),
                )
          const canonical = key ? data.contributors[key] : undefined
          const name = (canonical?.name || id).replace(/[\[\]]/g, '')
          return {
            name,
            href: canonical ? `/training-material/hall-of-fame/${key}/` : undefined,
          }
        })
        .filter(Boolean) as { name: string; href?: string }[]

      const listSection = (heading: string, items: any[] | undefined) => {
        if (!Array.isArray(items) || !items.length) return ''
        const list = items
          .map((x) => String(x).replace(/\s*\n\s*/g, ' ').trim())
          .filter(Boolean)
          .map((x) => `- ${x}`)
          .join('\n')
        return list ? `\n## ${heading}\n\n${list}\n` : ''
      }

      let md = `---\ntitle: ${JSON.stringify(title)}\n---\n\n# ${title}\n`
      if (authors.length) {
        md += `\n## Contributors\n\n${authors
          .map((a) => (a.href ? `- [${a.name}](${a.href})` : `- ${a.name}`))
          .join('\n')}\n`
      }
      md += listSection('Questions', fm.questions)
      md += listSection('Objectives', fm.objectives)
      if (plainBody) md += `\n${plainBody}\n`
      md += listSection('Key points', fm.key_points)
      md += `\n## Thank You!\n\nThis material is the result of a collaborative work. Thanks to the Galaxy Training Network and all the contributors!\n`
      if (authors.length) md += `\n${authors.map((a) => a.name).join(', ')}\n`

      const suffix = path.basename(file).replace(/\.html$/, '').slice('slides'.length)
      writeIfChanged(path.join(path.dirname(file), `slides-plain${suffix}.md`), md)
    } catch {}
  }
}

/** Compile GTN slide stylesheets (slides.scss/themes.scss) to plain
 *  CSS next to their sources for the remark decks. */
function generateSlideCss(root: string) {
  for (const name of ['slides', 'themes']) {
    try {
      const src = path.join(root, 'assets/css', `${name}.scss`)
      const out = path.join(root, 'assets/css', `${name}.gen.css`)
      const css = sassCompile(src, { loadPaths: [path.join(root, 'assets/css')] }).css
      writeIfChanged(out, css)
    } catch {}
  }
  // CSS variables from main.scss :root blocks (full compile fails on
  // legacy imports; deck styles only need the custom properties).
  try {
    const main = fs.readFileSync(path.join(root, 'assets/css/main.scss'), 'utf8')
    const blocks: string[] = []
    let idx = 0
    for (;;) {
      const start = main.indexOf(':root', idx)
      if (start === -1) break
      const open = main.indexOf('{', start)
      if (open === -1) break
      let depth = 0
      let end = open
      for (; end < main.length; end++) {
        if (main[end] === '{') depth++
        else if (main[end] === '}') {
          depth--
          if (depth === 0) break
        }
      }
      blocks.push(main.slice(start, end + 1))
      idx = end + 1
    }
    const cleaned = blocks
      .join('\n')
      .split('\n')
      .filter((l) => !l.trim().startsWith('//'))
      .map((l) => l.replace(/\s*\/\/.*$/, ''))
      .join('\n')
    writeIfChanged(path.join(root, 'assets/css/vars.gen.css'), cleaned + '\n')
  } catch {}
}

/** Write the JSON blob theme components import. Regenerated at config load. */
export function generateData(root: string) {
  const data = scanSite(root)
  const outDir = path.join(root, '.vitepress', '.generated')
  fs.mkdirSync(outDir, { recursive: true })

  // Bibliography for the References footer: legacy compact fields
  // (t/a/y/d/u, with `a` now the first author's short name) plus the
  // preformatted full CSL entry (`h`, mirroring the old Jekyll
  // bibliography rendering) and its sort key (`s`, year-then-author).
  const bib: Record<
    string,
    { t: string; a: string; y: string; d?: string; u?: string; h: string; s: string }
  > = {}
  for (const [k, e] of Object.entries(data.bib)) {
    bib[k] = {
      t: String(e.title || k).replace(/[{}]/g, ''),
      a: bibFirstAuthorShort(e),
      y: bibEntryYear(e),
      d: bibDoi(e) || undefined,
      u: e.url || undefined,
      h: formatBibliographyEntry(e, k),
      s: bibSortKey(e),
    }
  }

  // Explicit whitelist for tutorial records: components consume these
  // canonical fields (absLink/slidesLink/plainLink/faqLink/
  // recordingsLink/workflowLinks computed in gtn-scan.ts) instead of
  // rebuilding URLs from listing topic + slug.
  const tutorialsByTopic: Record<string, any[]> = {}
  for (const [topicName, list] of Object.entries(data.tutorialsByTopic)) {
    tutorialsByTopic[topicName] = list.map((t: any) => ({
      slug: t.slug,
      topic: t.topic,
      title: t.title,
      subtopic: t.subtopic,
      priority: t.priority,
      level: t.level,
      time_estimation: t.time_estimation,
      description: t.description,
      tags: t.tags,
      slides: t.slides,
      handsOn: t.handsOn,
      zenodo: t.zenodo,
      objectives: t.objectives,
      recordings: t.recordings,
      workflows: t.workflows,
      tours: t.tours,
      hasContributions: t.hasContributions,
      hasRequirements: t.hasRequirements,
      hasFollowUp: t.hasFollowUp,
      hasNotebook: t.hasNotebook,
      hasZenodo: t.hasZenodo,
      funding: t.funding,
      link: t.link,
      absLink: t.absLink,
      slidesLink: t.slidesLink,
      plainLink: t.plainLink,
      faqLink: t.faqLink,
      recordingsLink: t.recordingsLink,
      workflowLinks: t.workflowLinks,
    }))
  }

  // Explicit whitelists for the other scan records, so every field
  // (incl. TopicMeta.draft/materialsByYear/cumulativeByYear,
  // ContributorMeta.email/hasPage, Funder.kind and the EventItem
  // program-tutorial refs) is emitted deliberately.
  const topics: Record<string, any> = {}
  for (const [name, t] of Object.entries(data.topics)) {
    topics[name] = {
      name: t.name,
      title: t.title,
      summary: t.summary,
      docker_image: t.docker_image,
      type: t.type,
      topic_type: t.topic_type,
      has_references: t.has_references,
      tag_based: t.tag_based,
      hidden: t.hidden,
      gitter: t.gitter,
      toc: t.toc,
      learning_path_cta: t.learning_path_cta,
      learning_path_ctas: t.learning_path_ctas,
      community_ctas: t.community_ctas,
      references_list: t.references_list,
      subtopics: t.subtopics,
      requirements: t.requirements,
      editorial_board: t.editorial_board,
      draft: t.draft,
      materialsByYear: t.materialsByYear,
      cumulativeByYear: t.cumulativeByYear,
    }
  }
  const contributors: Record<string, any> = {}
  for (const [id, c] of Object.entries(data.contributors)) {
    contributors[id] = {
      id: c.id,
      name: c.name,
      orcid: c.orcid,
      url: c.url,
      email: c.email,
      hasPage: c.hasPage,
      github: c.github,
      avatarUrl: c.avatarUrl,
      bio: c.bio,
      joined: c.joined,
      lat: c.lat,
      lon: c.lon,
      contactForTraining: c.contactForTraining,
      halloffame: c.halloffame,
    }
  }
  const funders = data.funders.map((f) => ({
    id: f.id,
    name: f.name,
    url: f.url,
    avatar: f.avatar,
    statement: f.statement,
    kind: f.kind,
  }))
  const mapEvent = (e: any) => ({
    title: e.title,
    dateStart: e.dateStart,
    dateEnd: e.dateEnd,
    location: e.location,
    external: e.external,
    url: e.url,
    description: e.description,
    tags: e.tags,
    topics: e.topics,
    tutorialSlugs: e.tutorialSlugs,
    tutorialRefs: e.tutorialRefs,
  })

  const json = JSON.stringify({
    topics,
    tutorialsByTopic,
    contributors,
    byContributor: data.byContributor,
    news: data.news,
    newsAll: data.newsAll,
    events: data.events.map(mapEvent),
    eventsAll: data.eventsAll.map(mapEvent),
    funders,
    supportedServersByPath: data.supportedServersByPath,
    feedbackResponsesByPath: data.feedbackResponsesByPath,
    eventsForTutorial: data.eventsForTutorial,
    servers: data.servers,
    pathways: data.pathways,
    totals: data.totals,
    reviewersByPath: data.reviewersByPath,
    gitDates: data.gitDates,
    ratingsByPath: data.ratingsByPath,
    tutorialTitles: data.tutorialTitles,
    tagColors: data.tagColors,
    tagPageSlugs: Object.keys(data.topics)
      .filter((n) => n.startsWith('by_tag_'))
      .map((n) => slugify(n.slice('by_tag_'.length))),
    icons: data.icons,
    boxLabels: data.boxLabels,
    contributorsGeojson: {
      type: 'FeatureCollection',
      features: Object.values(data.contributors)
        .filter((c) => typeof c.lat === 'number' && typeof c.lon === 'number')
        .map((c) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
          properties: {
            name: c.name,
            url: `/training-material/hall-of-fame/${c.id}/`,
            joined: c.joined || '',
            orcid: c.orcid || null,
            id: c.id,
            contact_for_training: !!c.contactForTraining,
          },
        })),
    },
    meta: {
      gitShort: (() => {
        try {
          return execSync('git rev-parse --short HEAD', { cwd: root }).toString().trim()
        } catch {
          return ''
        }
      })(),
      whatIsPathway: data.whatIsPathway,
    },
    bib,
  })
  fs.writeFileSync(path.join(outDir, 'gtn-data.json'), json)
  generateContributorPages(root, data)
  generateTagPages(root, data)
  generateSlidesPlain(root, data)
  generateSlideCss(root)
  return data
}
