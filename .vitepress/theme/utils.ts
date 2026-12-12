// Shared helpers for theme components (dates, requirements resolution).

export function fmtDate(d: string, opts?: Intl.DateTimeFormatOptions): string {
  if (!d) return ''
  return new Date(d.slice(0, 10) + 'T00:00:00').toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...opts,
  })
}

export function fmtRange(start?: string, end?: string): string {
  if (!start) return ''
  const s = fmtDate(start)
  const e = end ? fmtDate(end) : ''
  return e && e !== s ? `${s} – ${e}` : s
}

export function parseMinutes(t: any): number {
  if (!t) return 0
  const s = String(t)
  const h = s.match(/(\d+)\s*h/i)
  const m = s.match(/(\d+)\s*m(?!s)/i)
  const plain = s.match(/^\s*(\d+)\s*$/)
  if (plain && !h && !m) return Number(plain[1])
  return (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0)
}

export function fmtDuration(mins: number): string {
  if (mins >= 60) return `${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ''}`
  return `${mins}m`
}

/**
 * Render an authored frontmatter string as HTML (for v-html): markdown
 * links become anchors, a small set of inline tags authored in fm
 * (br/em/strong/code/i/b and safe <a>) passes through, <button> becomes a
 * styled span, everything else is escaped; event-handler attributes and
 * javascript: URLs are always stripped. Mirrors what Jekyll's templates
 * effectively did with fm strings like description/key_points.
 */
export function fmHtml(s: any): string {
  if (s == null) return ''
  const held: string[] = []
  const hold = (html: string) => {
    held.push(html)
    return `\u0001${held.length - 1}\u0001`
  }
  let t = String(s)
  // <a href="...">text</a> (authored) -> hold with sanitized href
  t = t.replace(/<a\b[^>]*href\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, text) => {
    const h = String(href).trim()
    if (/^(javascript|data|vbscript):/i.test(h)) return hold(String(text))
    return hold(`<a href="${h.replace(/"/g, '&quot;')}">${String(text).replace(/</g, '&lt;')}</a>`)
  })
  // <button ...>text</button> -> styled span (drop onclick etc.)
  t = t.replace(/<button\b[^>]*>([\s\S]*?)<\/button>/gi, (_m, text) =>
    hold(`<span class="gtn-btn gtn-btn-alt">${String(text).replace(/</g, '&lt;')}</span>`),
  )
  t = t.replace(/<br\s*\/?>/gi, () => hold('<br>'))
  t = t.replace(/<(\/?)(em|strong|code|i|b)(\s[^>]*)?>/gi, (_m, slash, tag) =>
    hold(slash ? `</${tag}>` : `<${tag}>`),
  )
  const esc = t
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  const linked = esc.replace(
    /\[([^\]]*)\]\(([^)\s]+)\)/g,
    (_m, text, url) =>
      /^(javascript|data|vbscript):/i.test(String(url))
        ? text
        : `<a href="${String(url).replace(/"/g, '&quot;')}">${text}</a>`,
  )
  return linked.replace(/\u0001(\d+)\u0001/g, (_m, i) => held[Number(i)])
}

/**
 * Canonical hall-of-fame page URL for a contributor id, or undefined
 * when the id is not a known contributor (e.g. a funder organisation
 * with no page) — callers must not fall back to a guessed
 * `/hall-of-fame/<id>.html` URL, which 404s. Pages are generated for
 * every contributor in CONTRIBUTORS.yaml (see generate-data.ts);
 * the id is canonicalised to the contributor record's case.
 */
export function hallOfFameLink(gtn: any, id: string): string | undefined {
  const contributors = gtn?.contributors || {}
  const hit =
    contributors[id] ||
    Object.values(contributors).find(
      (c: any) => String(c?.id || '').toLowerCase() === String(id).toLowerCase(),
    )
  return hit ? `/training-material/hall-of-fame/${(hit as any).id}/` : undefined
}

/** Slides decks are static files, not VitePress pages: the SPA router
 *  intercepts plain .html clicks and 404s on them, so deck links must
 *  carry target="_blank" to be left to the browser. */
export function isDeckLink(href: string | undefined): boolean {
  return !!href && /\/slides(_[A-Z]+)*\.html(?:[?#]|$)/.test(href)
}

export interface ResolvedRequirement {
  label: string
  href?: string
}

/** Resolve GTN internal/external training requirement entries to links. */
export function resolveRequirements(list: any, gtn: any): ResolvedRequirement[] {
  const out: ResolvedRequirement[] = []
  if (!Array.isArray(list)) return out
  for (const r of list) {
    if (typeof r === 'string') {
      out.push({ label: r })
    } else if (r?.type === 'internal' && r.topic_name) {
      if (!r.tutorials?.length) {
        out.push({
          label: gtn.topics?.[r.topic_name]?.title || r.topic_name,
          href: `/training-material/topics/${r.topic_name}/`,
        })
      } else {
        for (const t of r.tutorials) {
          const slug = String(t)
          const lite = (gtn.tutorialsByTopic?.[r.topic_name] || []).find(
            (x: any) => x.slug === slug,
          )
          out.push({
            label: lite?.title || gtn.tutorialTitles?.[`${r.topic_name}/${slug}`] || slug,
            href: lite?.absLink
              ? lite.absLink
              : `/training-material/topics/${r.topic_name}/tutorials/${slug}/tutorial.html`,
          })
        }
      }
    } else if (r?.type === 'none') {
      if (r.title) out.push({ label: String(r.title) })
    } else if (r?.title) {
      out.push({ label: String(r.title), href: r.url })
    }
  }
  return out
}
