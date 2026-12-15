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
  // Org/grant pages live in the same directory; keep their dirs.
  for (const f of data.funders || []) if ((f as any).hasPage) wanted.add(f.id)
  // Remove stale generated dirs only (idempotent: unchanged files are
  // not rewritten, so the dev watcher does not restart-loop).
  try {
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (e.isDirectory() && !wanted.has(e.name)) {
        fs.rmSync(path.join(base, e.name), { recursive: true, force: true })
      }
    }
  } catch {}

  // Full sections mirroring _layouts/contributor_index.html, from
  // the scan's contributorMaterials (author-page.rb pusher: all
  // contribution roles, drafts included, grouped by material with
  // raw-count headings). Subset builds stay consistent because the
  // scan only indexes included topics' tutorials/slides/FAQs.
  const ACT_ICONS: Record<string, [string, string]> = {
    authorship: ['✍️', 'This person wrote the bulk of the training material'],
    translation: ['🌐', 'This person did the translation and localisation of this text'],
    editing: ['📝', 'This person edited the text'],
    infrastructure: ['🖥', 'This person managed and provided infrastructure'],
    testing: ['⚙️', 'This person tested the tutorial'],
    reviewing: ['🧐', 'This person reviewed this material for accuracy and correctness'],
    ux: ['✨', 'This person contributed UX or Design improvements'],
    funding: ['💵', 'These individuals or organisations provided funding support'],
    data: ['🖥', 'This person generated some of the underlying data'],
    maintainer: ['⚒', 'These individuals or organisations are responsible for maintaining this resource'],
    captioner: ['💬', 'These individuals or organisations are responsible for hand curating the captions of a video'],
    speaker: ['🗣', 'These individuals produced a video recording of a training material'],
    organisers: ['🎪', 'These individuals or organisations were responsible for organising an event'],
    instructors: ['🧑‍🏫', 'These individuals taught at an event'],
  }
  const actIcons = (acts: string[]) =>
    acts
      .map((a) => {
        const hit = ACT_ICONS[a]
        return hit ? `<abbr title="${esc(hit[1])}">${hit[0]}</abbr>` : esc(a)
      })
      .join(' ')
  const storyByUser = new Map(
    ((data as any).philosophyStories || []).map((s: any) => [String(s.username).toLowerCase(), s]),
  )
  const orgName = (oid: string) =>
    (data.funders || []).find((f: any) => f.id === oid)?.name ||
    (data.contributors as any)[oid]?.name ||
    oid
  const topicTitle = (t?: string) => (t ? (data.topics as any)[t]?.title || t : '')

  for (const id of Object.keys(data.contributors)) {
    const c = data.contributors[id]
    if (!c) continue
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) continue
    const cm: any = (data.contributorMaterials as any)[id] || {
      tutorials: [], slides: [], pathways: [], faqs: [], events: [], videos: [], news: [],
      editors: [], counts: { tutorials: 0, slides: 0, pathways: 0, faqs: 0, events: 0, videos: 0, news: 0, editors: 0 },
    }
    const counts = cm.counts
    const avatar = c.avatarUrl.replace('?s=72', '?s=120')
    const parts: string[] = []
    parts.push(`# ${esc(c.name)}`)
    parts.push(`<img src="${avatar}" alt="${esc(c.name)} avatar" width="120" />`)
    if ((c as any).inMemoriam) {
      parts.push(`> **In Memoriam**\n>\n> ${(c as any).inMemoriam}`)
    }
    if (c.bio) parts.push(c.bio)
    const affil = (ids: string[] | undefined, heading: string) => {
      if (!ids?.length) return
      parts.push(`## ${heading}\n\n${ids.map((o) => `- ${esc(orgName(o))}`).join('\n')}`)
    }
    affil((c as any).affiliations, 'Affiliations')
    affil((c as any).formerAffiliations, 'Former Affiliations')
    parts.push(
      `## Contributions\n\nThe following list includes only slides and tutorials where the individual or organisation has been added to the contributor list. This may not include the sum total of their contributions to the training materials (e.g. GTN css or design, tutorial datasets, workflow development, etc.) unless described by a news post.`,
    )
    if (counts.editors > 0) {
      const items = cm.editors
        .map((e: any) =>
          e.layout === 'learning-pathway'
            ? `- Learning Pathway: [${e.title.replace(/[\[\]]/g, '')}](${e.link})`
            : `- Topic: [${e.title.replace(/[\[\]]/g, '')}](${e.link})`,
        )
        .join('\n')
      parts.push(
        `### ${counts.editors} Editorial Role${counts.editors > 1 ? 's' : ''}\n\nThis contributor has taken on additional responsibilities as an editor for the following topics. They are responsible for ensuring that the content is up to date, accurate, and follows GTN best practices.\n\n${items}`,
      )
    }
    const section = (
      heading: string,
      count: number,
      items: any[],
      withTopic: boolean,
    ) => {
      if (!items.length || !count) return
      const list = items
        .map((t: any) => {
          const prefix =
            withTopic && t.topic
              ? `[${topicTitle(t.topic).replace(/[\[\]]/g, '')}](/training-material/topics/${t.topic}/) / `
              : ''
          const icons = t.activities?.length ? ` ${actIcons(t.activities)}` : ''
          return `- ${prefix}[${String(t.title).replace(/[\[\]]/g, '')}](${t.link})${icons}`
        })
        .join('\n')
      parts.push(`### ${heading}\n\n${list}`)
    }
    section(`${counts.tutorials} Tutorial${counts.tutorials === 1 ? '' : 's'}`, counts.tutorials, cm.tutorials, true)
    section(`${counts.slides} Slide${counts.slides === 1 ? '' : 's'}`, counts.slides, cm.slides, true)
    section(
      `${counts.pathways} Learning Pathway${counts.pathways === 1 ? '' : 's'}`,
      counts.pathways,
      cm.pathways,
      false,
    )
    section(`${counts.faqs} FAQ${counts.faqs === 1 ? '' : 's'}`, counts.faqs, cm.faqs, true)
    section(
      `${counts.videos} Video Recording${counts.videos === 1 ? '' : 's'}`,
      counts.videos,
      cm.videos,
      true,
    )
    section(`${counts.events} Event${counts.events === 1 ? '' : 's'}`, counts.events, cm.events, false)

    // "Your Contributor Card" counts line (counts_fmt upstream).
    const countLabels: [number, string][] = [
      [counts.tutorials, 'Tutorials'],
      [counts.slides, 'Slides'],
      [counts.pathways, 'Learning pathways'],
      [counts.faqs, 'FAQs'],
      [counts.videos, 'Video recordings'],
      [counts.events, 'Events'],
      [counts.news, 'News'],
    ]
    const cardCounts = countLabels
      .filter(([n]) => n > 0)
      .sort((a, b) => b[0] - a[0])
      .map(([n, label]) => `${n} ${label}`)
    if (counts.editors > 0) cardCounts.push('Editorial Board')
    const maintainerTitles = cm.editors
      .filter((e: any) => e.layout !== 'learning-pathway')
      .map((e: any) => e.title)
    parts.push(
      `### Your Contributor Card\n\n![${esc(c.name)} avatar](${avatar}) ${esc((c as any).short_name || c.name)}\n\n${
        maintainerTitles.length
          ? `Editorial board member for ${maintainerTitles.join(', ')}\n\n`
          : ''
      }${cardCounts.join(' · ')}\n\nGTN contributor since ${(c as any).joined || ''}`,
    )

    // GitHub activity (metadata/github.yml via the scan).
    if ((c as any).github !== false) {
      const gh: any = ((data as any).githubByAuthor || {})[id]
      const prLi = (p: any) =>
        `- ${p.author && p.author.toLowerCase() !== id.toLowerCase() ? `<img src="https://github.com/${esc(p.author)}.png?s=20" alt="${esc(p.author)}" width="20" /> ` : ''}[${
          String(p.title).replace(/[\[\]]/g, '')
        }](${p.url})${p.labels?.length ? ` (${p.labels.slice(0, 5).join(', ')})` : ''}`
      const ghParts = [
        `### GitHub Activity\n\n[Issues Reported](https://github.com/galaxyproject/training-material/issues?q=+is%3Aissue+author%3A${id})`,
      ]
      if (gh?.prsCount > 0) {
        ghParts.push(
          `#### ${gh.prsCount} Merged Pull Requests\n\nSee all of the [Pull Requests](https://github.com/galaxyproject/training-material/pulls?q=is%3Apr+author%3A${id}) and [Commits](https://github.com/galaxyproject/training-material/commits?author=${id}) by ${esc(c.name)}.\n\n${(gh.prsRecent || []).map(prLi).join('\n')}`,
        )
      }
      if (gh?.reviewsCount > 0) {
        ghParts.push(
          `#### Reviewed ${gh.reviewsCount} PRs\n\nWe love our community reviewing each other's work!\n\n${(gh.reviewsRecent || []).map(prLi).join('\n')}`,
        )
      }
      parts.push(ghParts.join('\n\n'))
    }

    if (cm.news?.length) {
      const items = cm.news
        .map((n: any) => `- [${String(n.title).replace(/[\[\]]/g, '')}](${n.link})${n.date ? ` (${n.date})` : ''}`)
        .join('\n')
      parts.push(`### News\n\n${items}`)
    }

    // External links (upstream sidebar, rendered inline here).
    const ext: string[] = []
    const story = storyByUser.get(id.toLowerCase())
    if (story) {
      ext.push(
        `- [Training Philosophy](/training-material/topics/teaching/tutorials/experiences/tutorial.html#${esc(story.username)})`,
      )
    }
    if ((c as any).ror) ext.push(`- ROR: [${esc((c as any).ror)}](https://ror.org/${esc((c as any).ror)})`)
    if ((c as any).github !== false)
      ext.push(`- GitHub: [${esc(id)}](https://github.com/${id})`)
    if (c.url) ext.push(`- Website: [${esc(c.url)}](${c.url})`)
    if (c.email) ext.push(`- [${esc(c.email)}](mailto:${esc(c.email)})`)
    if ((c as any).matrix) ext.push(`- Matrix: [${esc((c as any).matrix)}](https://matrix.to/#/@${esc((c as any).matrix)})`)
    if ((c as any).fediverse) ext.push(`- Fediverse: [${esc((c as any).fediverse)}](${esc((c as any).fediverse)})`)
    if ((c as any).bluesky) ext.push(`- BlueSky: [${esc((c as any).bluesky)}](https://bsky.app/profile/${esc((c as any).bluesky)})`)
    if ((c as any).twitter) ext.push(`- Twitter: [${esc((c as any).twitter)}](https://twitter.com/${esc((c as any).twitter)})`)
    if ((c as any).linkedin) ext.push(`- LinkedIn: [${esc((c as any).linkedin)}](https://www.linkedin.com/in/${esc((c as any).linkedin)})`)
    if (c.orcid) ext.push(`- ORCID: [${esc(c.orcid)}](https://orcid.org/${esc(c.orcid)})`)
    if ((c as any).elixirNode)
      ext.push(`- ![ELIXIR node](/training-material/assets/images/elixir/elixir-${esc((c as any).elixirNode)}.svg)`)
    if (ext.length) parts.push(`## External Links\n\n${ext.join('\n')}`)

    const md = `---\ntitle: ${JSON.stringify(`GTN Contributor: ${c.name}`)}\ndescription: ${JSON.stringify(`Contributor page for ${c.name}`)}\n---\n\n${parts.join('\n\n')}\n`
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
    if (atSlideStart && propRe.test(line)) {
      // Remark slide names become fragment anchors on plain pages
      // (old _plugins/plaintext-slides.rb: ^name:\s*([^ ]+)\s*$ ->
      // <span id="<name>">...), so [x](#start)-style links resolve.
      const nm = line.match(/^name:\s*([^\s]+)\s*$/)
      if (nm) {
        const anchor = nm[1].replace(/"/g, '&quot;')
        if (out.length && out[out.length - 1].trim() !== '') out.push('')
        out.push(
          `<p><span id="${anchor}"><i class="fas fa-link" aria-hidden="true"></i> ${anchor} </span></p>`,
        )
        out.push('')
        seenContent = true
        atSlideStart = false
      }
      continue
    }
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
      // Preserve the remark slide-name anchors emitted by
      // cleanSlidesBody (old plaintext-slides.rb span structure);
      // p/span are otherwise stripped here and the id would be lost.
      if (
        /^\s*<p><span id="[^"]+">(?:<i\b[^>]*><\/i>\s*)?.*<\/span><\/p>\s*$/.test(line)
      )
        return line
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

/** Generate hall-of-fame/<id>/index.md pages for organisations and
 *  grants, mirroring author-page.rb (Gtn::Contributors.list merges
 *  contributors+grants+organisations, rejecting gtn-halloffame "no")
 *  rendered by _layouts/contributor_index.html with the org/grant
 *  entity: bio, Members/Former Members (persons' affiliations
 *  inverted in the scan), Contributions (funding pushes), card,
 *  GitHub activity, News, External Links. fm carries
 *  contributor/contributor_kind keys (upstream layout is
 *  contributor_index for persons and orgs alike; person pages keep
 *  their existing fm shape). */
function generateFunderPages(root: string, data: ReturnType<typeof scanSite>) {
  const base = path.join(root, 'hall-of-fame')
  const ICONS: Record<string, string> = {
    authorship: '✍️', editing: '📝', reviewing: '🧐', translation: '🌐',
    infrastructure: '🖥', testing: '⚙️', ux: '✨', funding: '💵', data: '🖥',
    maintainer: '⚒', captioner: '💬', speaker: '🗣', organisers: '🎪', instructors: '🧑‍🏫',
  }
  const fundingUrl = (f: any): string => {
    if (!f.fundingId) return ''
    switch (f.fundingDatabase) {
      case 'cordis': return `https://cordis.europa.eu/project/id/${f.fundingId}`
      case 'erasmusplus': return `https://erasmus-plus.ec.europa.eu/projects/search/details/${f.fundingId}`
      case 'ukri': return `https://gtr.ukri.org/projects?ref=${f.fundingId}`
      case 'highergov': return `https://www.highergov.com/contract/${f.fundingId}/`
      case 'dfg': return `https://gepris-extern.dfg.de/gepris/projekt/${f.fundingId}?language=en`
      case 'anr': return `https://anr.fr/${f.fundingId}`
      default: return String(f.fundingId)
    }
  }
  for (const f of data.funders || []) {
    if (!(f as any).hasPage) continue
    const fullName = (f as any).fullName || f.name
    const cm: any = (data.contributorMaterials as any)[f.id] || {
      tutorials: [], slides: [], pathways: [], faqs: [], events: [], videos: [], news: [],
      editors: [], counts: { tutorials: 0, slides: 0, pathways: 0, faqs: 0, events: 0, videos: 0, news: 0, editors: 0 },
    }
    const counts = cm.counts
    const parts: string[] = [`# ${esc(fullName)}`]
    const avatar = String(f.avatar || '').replace('?s=170', '?s=200')
    if (avatar) parts.push(`<img src="${avatar}" alt="${esc(fullName)} avatar" width="200" />`)
    if ((f as any).bio) parts.push(String((f as any).bio))
    const memberList = (ids: string[] | undefined, heading: string, blurb: string) => {
      if (!ids?.length) return
      const items = ids
        .map((mid) => {
          const p: any = (data.contributors as any)[mid]
          const label = esc(p?.name || mid)
          return p?.hasPage
            ? `- [${label}](/training-material/hall-of-fame/${mid}/)`
            : `- ${label}`
        })
        .join('\n')
      parts.push(`## ${heading}\n\n${blurb}\n\n${items}`)
    }
    memberList(
      (f as any).members,
      'Members',
      'These GTN contributors have noted that they are affiliated in some way with this organisation. This list is non-exhaustive, and randomly ordered.',
    )
    memberList(
      (f as any).formerMembers,
      'Former Members',
      'These individuals have noted that they previously were affiliated in some way with this organisation. This list is non-exhaustive.',
    )
    parts.push(
      `## Contributions\n\nThe following list includes only slides and tutorials where the individual or organisation has been added to the contributor list. This may not include the sum total of their contributions to the training materials (e.g. GTN css or design, tutorial datasets, workflow development, etc.) unless described by a news post.`,
    )
    const section = (heading: string, count: number, items: any[], withTopic: boolean) => {
      if (!items.length || !count) return
      const list = items
        .map((t: any) => {
          const prefix =
            withTopic && t.topic
              ? `[${String((data.topics as any)[t.topic]?.title || t.topic).replace(/[\[\]]/g, '')}](/training-material/topics/${t.topic}/) / `
              : ''
          const icons = (t.activities || []).map((a: string) => ICONS[a] || esc(a)).join(' ')
          return `- ${prefix}[${String(t.title).replace(/[\[\]]/g, '')}](${t.link})${icons ? ` ${icons}` : ''}`
        })
        .join('\n')
      parts.push(`### ${heading}\n\n${list}`)
    }
    section(`${counts.tutorials} Tutorial${counts.tutorials === 1 ? '' : 's'}`, counts.tutorials, cm.tutorials, true)
    section(`${counts.slides} Slide${counts.slides === 1 ? '' : 's'}`, counts.slides, cm.slides, true)
    section(`${counts.pathways} Learning Pathway${counts.pathways === 1 ? '' : 's'}`, counts.pathways, cm.pathways, false)
    section(`${counts.faqs} FAQ${counts.faqs === 1 ? '' : 's'}`, counts.faqs, cm.faqs, true)
    section(`${counts.videos} Video Recording${counts.videos === 1 ? '' : 's'}`, counts.videos, cm.videos, true)
    section(`${counts.events} Event${counts.events === 1 ? '' : 's'}`, counts.events, cm.events, false)
    const countLabels: [number, string][] = [
      [counts.tutorials, 'Tutorials'], [counts.slides, 'Slides'],
      [counts.pathways, 'Learning pathways'], [counts.faqs, 'FAQs'],
      [counts.videos, 'Video recordings'], [counts.events, 'Events'], [counts.news, 'News'],
    ]
    const cardCounts = countLabels
      .filter(([n]) => n > 0)
      .sort((a, b) => b[0] - a[0])
      .map(([n, label]) => `${n} ${label}`)
    parts.push(
      `### Your Contributor Card\n\n${esc((f as any).shortName || f.name)}\n\n${cardCounts.join(' · ')}\n\nGTN contributor since ${(f as any).joined || ''}`,
    )
    if ((f as any).github !== false) {
      const gh: any = ((data as any).githubByAuthor || {})[f.id]
      const prLi = (p: any) =>
        `- [${String(p.title).replace(/[\[\]]/g, '')}](${p.url})${p.labels?.length ? ` (${p.labels.slice(0, 5).join(', ')})` : ''}`
      const ghParts = [
        `### GitHub Activity\n\n[Issues Reported](https://github.com/galaxyproject/training-material/issues?q=+is%3Aissue+author%3A${f.id})`,
      ]
      if (gh?.prsCount > 0) {
        ghParts.push(
          `#### ${gh.prsCount} Merged Pull Requests\n\nSee all of the [Pull Requests](https://github.com/galaxyproject/training-material/pulls?q=is%3Apr+author%3A${f.id}) and [Commits](https://github.com/galaxyproject/training-material/commits?author=${f.id}) by ${esc(fullName)}.\n\n${(gh.prsRecent || []).map(prLi).join('\n')}`,
        )
      }
      if (gh?.reviewsCount > 0) {
        ghParts.push(
          `#### Reviewed ${gh.reviewsCount} PRs\n\nWe love our community reviewing each other's work!\n\n${(gh.reviewsRecent || []).map(prLi).join('\n')}`,
        )
      }
      parts.push(ghParts.join('\n\n'))
    }
    if (cm.news?.length) {
      const items = cm.news
        .map((n: any) => `- [${String(n.title).replace(/[\[\]]/g, '')}](${n.link})${n.date ? ` (${n.date})` : ''}`)
        .join('\n')
      parts.push(`### News\n\n${items}`)
    }
    const ext: string[] = []
    if ((f as any).ror) ext.push(`- ROR: [${esc((f as any).ror)}](https://ror.org/${esc((f as any).ror)})`)
    if ((f as any).github !== false) ext.push(`- GitHub: [${esc(f.id)}](https://github.com/${f.id})`)
    if (f.url) ext.push(`- Website: [${esc(f.url)}](${f.url})`)
    if ((f as any).fundingId) {
      const fu = fundingUrl(f)
      const display = esc((f as any).fundingIdDisplay || (f as any).fundingId)
      ext.push(
        `- Funding information${(f as any).funderName ? ` — Funding body: ${esc((f as any).funderName)}` : ''} — Grant ID: ${fu && fu !== display ? `[${display}](${fu})` : display}`,
      )
    }
    if ((f as any).email) ext.push(`- [${esc((f as any).email)}](mailto:${esc((f as any).email)})`)
    if (ext.length) parts.push(`## External Links\n\n${ext.join('\n')}`)
    const md = `---\ntitle: ${JSON.stringify(`GTN Contributor: ${fullName}`)}\ndescription: ${JSON.stringify(`Contributor page for ${fullName}`)}\ncontributor: ${JSON.stringify(f.id)}\ncontributor_kind: ${JSON.stringify(f.kind)}\n---\n\n${parts.join('\n\n')}\n`
    const dir = path.join(base, f.id)
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, 'index.md')
    let existing = ''
    try { existing = fs.readFileSync(target, 'utf8') } catch {}
    if (existing !== md) fs.writeFileSync(target, md)
  }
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
      affiliations: c.affiliations,
      formerAffiliations: c.formerAffiliations,
      matrix: c.matrix,
      twitter: c.twitter,
      linkedin: c.linkedin,
      fediverse: c.fediverse,
      bluesky: c.bluesky,
      ror: c.ror,
      elixirNode: c.elixirNode,
      inMemoriam: c.inMemoriam,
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
    hasPage: (f as any).hasPage,
    fullName: (f as any).fullName,
    joined: (f as any).joined,
    github: (f as any).github,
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

  // Sparse/subset detection for the Layout banner: env subset
  // (GTN_ONLY_TOPIC), sparse-checkout patterns, or topics present in
  // git but missing on disk. Full production builds match none.
  const computeSparseInfo = () => {
    const only = onlyTopics()
    let allTopics: string[] = []
    try {
      allTopics = execSync('git ls-tree -d --name-only HEAD:topics/', {
        cwd: root,
        encoding: 'utf8',
      })
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
    } catch {}
    const diskTopics = () => {
      try {
        return fs
          .readdirSync(path.join(root, 'topics'), { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
      } catch {
        return [] as string[]
      }
    }
    if (!allTopics.length) allTopics = diskTopics()
    const onDisk = diskTopics()
    let sparseFile = false
    try {
      const sp = execSync('git rev-parse --git-path info/sparse-checkout', {
        cwd: root,
        encoding: 'utf8',
      }).trim()
      sparseFile = fs.readFileSync(path.resolve(root, sp), 'utf8').trim().length > 0
    } catch {}
    const included = only ?? allTopics.filter((t) => onDisk.includes(t))
    const missing = allTopics.filter((t) => !included.includes(t))
    return {
      sparse: !!only || sparseFile || missing.length > 0,
      included,
      missing,
      missingCount: missing.length,
    }
  }

  const json = JSON.stringify({
    topics,
    tutorialsByTopic,
    contributors,
    byContributor: data.byContributor,
    philosophyStories: data.philosophyStories,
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
    sparseInfo: computeSparseInfo(),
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
  generateFunderPages(root, data)
  generateTagPages(root, data)
  generateSlidesPlain(root, data)
  generateSlideCss(root)
  return data
}
