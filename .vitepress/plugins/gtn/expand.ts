// Liquid expansion: snippets/includes/tags/vars/loops into markdown.
import * as fs from 'node:fs'
import * as path from 'node:path'
import { BASE } from './types.ts'
import {
  evalCond,
  evalExpr,
  resolveVar,
  resolveCollection,
  str,
  formatInTextCitation,
  formatBibliographyEntry,
  sortBibKeys,
  bibExternalUrl,
} from './liquid.ts'
import { boxify } from './boxes.ts'
import {
  stripResidualQuotes,
  escapeUnknownTags,
  restoreRawRegions,
  stripCommentsOutsideFences,
  fixMustaches,
  escapeScriptsOutsideFences,
  unwrapMarkdownDivs,
  stripImageTitleTags,
  dedentHtmlTables,
  dedentIndentedHtml,
  balanceHtml,
  dropDivPreTags,
  unescapeQuotes,
  dedentGtnBoxBodies,
  normalizeFenceIndent,
  separateGtnBoxes,
  expandAbbreviations,
  escapeBraceBlocks,
  fenceMask,
} from './sanitize.ts'
import { parseFrontmatter } from '../../gtn-scan.ts'
import type { scanSite } from '../../gtn-scan.ts'
import type { Ctx } from './types.ts'

/** Jekyll `{% assign x = site['icon-tag'] | group_icons %}` (gtn.rb):
 *  groups the _config.yml icon-tag map by CSS class, inverted to
 *  [names[], class] pairs so `icon[0]` is the aliases array and
 *  `icon[0][0]` the first alias, as in Liquid. liquid.ts has no
 *  site[...] bracket access or group_icons filter, so expandable
 *  assigns of this one pattern are resolved here from scanSite. */
function groupIcons(data: ReturnType<typeof scanSite>): [string[], string][] {
  const byClass = new Map<string, string[]>()
  for (const [name, cls] of Object.entries(data.icons || {})) {
    const list = byClass.get(String(cls)) || []
    list.push(name)
    byClass.set(String(cls), list)
  }
  return [...byClass.entries()].map(([cls, names]) => [names, cls] as [string[], string])
}

interface ForBlock {
  start: number
  bodyStart: number
  bodyEnd: number
  end: number
  varName: string
  expr: string
}

/** First balanced outermost {% for %}...{% endfor %} block (nesting
 *  aware, unlike the old non-greedy regex which truncated an outer
 *  loop at the first inner {% endfor %}). Null when none balances. */
function findForBlock(text: string): ForBlock | null {
  const re = /\{%-?\s*for\s+(\w+)\s+in\s+([^%]+?)\s*-?%\}|\{%-?\s*endfor\s*-?%\}/g
  let depth = 0
  let open: { start: number; bodyStart: number; varName: string; expr: string } | null = null
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m[1] !== undefined && m[2] !== undefined) {
      if (depth === 0) open = { start: m.index, bodyStart: m.index + m[0].length, varName: m[1], expr: m[2] }
      depth++
    } else {
      depth--
      if (depth === 0 && open) return { ...open, bodyEnd: m.index, end: m.index + m[0].length }
      if (depth < 0) {
        depth = 0
        open = null
      }
    }
  }
  return null
}

/** {% icon name %} / {% icon_var var-or-expr %}: bracket expressions
 *  (icon[0][0]) and plain vars resolve against current ctx.vars so
 *  per-iteration loop vars work; fm fallback kept from legacy pass. */
function renderIconTag(nameRaw: string, ariaFlag: string | undefined, ctx: Ctx, data: ReturnType<typeof scanSite>): string {
  let name = String(nameRaw).replace(/^["']|["']$/g, '')
  const bracket = name.match(/^([\w.]+)((?:\[\d+\])+)$/)
  if (bracket && ctx.vars[bracket[1]] !== undefined) {
    let v: any = ctx.vars[bracket[1]]
    for (const idx of bracket[2].match(/\d+/g) || []) v = Array.isArray(v) ? v[Number(idx)] : undefined
    if (typeof v === 'string' && v) name = v
  } else if (typeof ctx.vars[name] === 'string' && ctx.vars[name]) {
    name = ctx.vars[name] as string
  }
  if (ctx.fm[name] !== undefined && !data.icons[name]) name = String(ctx.fm[name])
  const cls = data.icons[name]
  const aria = !ariaFlag
  if (!cls) return `<span class="gtn-icon-missing">[icon:${name}]</span>`
  const hidden = aria ? `<span class="visually-hidden">${name}</span>` : ''
  const classAttr = cls.startsWith('ai') ? `ai ${cls}` : cls
  return `<i class="${classAttr}" aria-hidden="true"></i>${hidden}`
}

const ICON_TAG_RE = /\{%\s*icon(?:_var)?\s+([^\s%]+)(\s+aria=false)?\s*%\}/g

function renderForIterations(
  varName: string,
  expr: string,
  inner: string,
  ctx: Ctx,
  data: ReturnType<typeof scanSite>,
): string {
  const coll = resolveCollection(String(expr).trim(), ctx)
  if (!coll) return processForBlocks(inner, ctx, data) // unwrap once, still expand nested loops
  const prev = ctx.vars[varName]
  const prevLoop = ctx.vars['forloop']
  const rendered = coll
    .map((item, i) => {
      ctx.vars[varName] = item
      ctx.vars['forloop'] = { index: i + 1, last: i === coll.length - 1 }
      let body = inner
      // Nested loops first (they see this iteration's vars, incl. forloop).
      body = processForBlocks(body, ctx, data)
      body = body.replace(/\{\{\s*forloop\.index\s*\}\}/g, String(i + 1))
      body = body.replace(
        /\{%\s*(?:assign|set)\s+([\w.]+)\s*=\s*([^%]+?)%\}/g,
        (_mm, name, e) => {
          const v = evalExpr(String(e), ctx)
          if (v !== undefined) ctx.vars[name] = v
          return ''
        },
      )
      body = body.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_mm, e2) => resolveVar(String(e2), ctx))
      // forloop.last/first conditionals (evalCond cannot see dotted vars)
      body = body.replace(
        /\{%-?\s*(if|unless)\s+forloop\.(last|first)\s*-?%\}([\s\S]*?)\{%-?\s*end\1\s*-?%\}/g,
        (_mm, kind, which, innerBody) => {
          const yes = which === 'last' ? i === coll.length - 1 : i === 0
          const chosen = kind === 'unless' ? !yes : yes
          const elseSplit = String(innerBody).split(/\{%-?\s*else\s*-?%\}/)
          return chosen ? elseSplit[0] : elseSplit[1] || ''
        },
      )
      // simple conditionals inside the loop body
      body = body.replace(
        /\{%-?\s*(if|unless)\s+([^%]*?)-?%\}([\s\S]*?)\{%-?\s*end\1\s*-?%\}/g,
        (_mm, kind, cond, innerBody) => {
          const elseSplit = innerBody.split(/\{%-?\s*else\s*-?%\}/)
          let keep = evalCond(cond, ctx)
          if (kind === 'unless') keep = keep === null ? null : !keep
          if (keep === null) return elseSplit.join('')
          return keep ? elseSplit[0] : elseSplit[1] || ''
        },
      )
      // icon tags referencing loop vars (icon[0][0] etc.) resolve now,
      // while this iteration's vars are live.
      body = body.replace(ICON_TAG_RE, (_mm, nameRaw, ariaFlag) => renderIconTag(String(nameRaw), ariaFlag, ctx, data))
      return body
    })
    .join('\n')
  if (prev === undefined) delete ctx.vars[varName]
  else ctx.vars[varName] = prev
  if (prevLoop === undefined) delete ctx.vars['forloop']
  else ctx.vars['forloop'] = prevLoop
  return rendered
}

function processForBlocks(text: string, ctx: Ctx, data: ReturnType<typeof scanSite>): string {
  let guard = 0
  for (;;) {
    const fb = findForBlock(text)
    if (!fb || ++guard > 1000) break
    const rendered = renderForIterations(fb.varName, fb.expr, text.slice(fb.bodyStart, fb.bodyEnd), ctx, data)
    text = text.slice(0, fb.start) + rendered + text.slice(fb.end)
  }
  // Legacy fallback for unbalanced leftovers (old non-greedy matching).
  if (/\{%\s*for\s+\w+\s+in\s+[^%]+?%\}[\s\S]*?\{%\s*endfor\s*%\}/.test(text)) {
    text = text.replace(
      /\{%\s*for\s+(\w+)\s+in\s+([^%]+?)%\}([\s\S]*?)\{%\s*endfor\s*%\}/g,
      (_m, v, e, inner) => renderForIterations(String(v), String(e), String(inner), ctx, data),
    )
  }
  return text
}

export function expandLiquid(
  text: string,
  ctx: Ctx,
  data: ReturnType<typeof scanSite>,
  root: string,
  depth: number,
  absRefs: Set<string>,
): string {
  if (depth > 6) return text

  // Protect {% raw %}...{% endraw %} regions the way Jekyll would.
  // Restored before boxify() so authored `>` prefixes dedent normally.
  const rawRegions: string[] = []
  text = text.replace(/\{%\s*raw\s*%\}([\s\S]*?)\{%\s*endraw\s*%\}/g, (_m, inner) => {
    rawRegions.push(inner)
    return `\u0001RAW${rawRegions.length - 1}\u0002`
  })

  // {% comment %}...{% endcomment %}
  text = text.replace(/\{%\s*comment\s*%\}[\s\S]*?\{%\s*endcomment\s*%\}/g, '')

  // Protect {% for %} blocks (nesting-aware): their inner assigns must
  // be evaluated per-iteration by the loop handler below, not by the
  // global passes. Unbalanced leftovers keep the legacy regex protect.
  const forBlocks: string[] = []
  for (let guard = 0; guard < 1000; guard++) {
    const fb = findForBlock(text)
    if (!fb) break
    forBlocks.push(text.slice(fb.start, fb.end))
    text = text.slice(0, fb.start) + `\u0004FOR${forBlocks.length - 1}\u0005` + text.slice(fb.end)
  }
  text = text.replace(/\{%\s*for\s+[\s\S]*?\{%\s*endfor\s*%\}/g, (m) => {
    forBlocks.push(m)
    return `\u0004FOR${forBlocks.length - 1}\u0005`
  })

  // {% assign x = ... %} / {% set x = ... %}
  text = text.replace(/\{%\s*(?:assign|set)\s+([\w.]+)\s*=\s*([^%]+)%\}/g, (_m, name, expr) => {
    const e = String(expr).trim()
    const v = /^(?:site\[['"]icon-tag['"]\]|site\.icon-tag)\s*\|\s*group_icons$/.test(e)
      ? groupIcons(data)
      : evalExpr(e, ctx)
    if (v !== undefined) ctx.vars[name] = v
    return ''
  })

  // {% capture x %}...{% endcapture %} — evaluate vars/ifs/filter
  // expressions inside the captured text right away, so stored values
  // are final strings (chains like {{ site.baseurl }}{{ page.url }}).
  text = text.replace(/\{%\s*capture\s+(\w+)\s*%\}([\s\S]*?)\{%\s*endcapture\s*%\}/g, (_m, name, inner) => {
    let v = String(inner)
    for (let i = 0; i < 4; i++) {
      const m = v.match(/\{%-?\s*(if|unless)\s+([^%]*?)-?%\}([\s\S]*?)\{%-?\s*end\1\s*-?%\}/)
      if (!m) break
      const elseSplit = m[3].split(/\{%-?\s*else\s*-?%\}/)
      let keep = evalCond(m[2], ctx)
      if (m[1] === 'unless') keep = keep === null ? null : !keep
      const chosen = keep === null ? elseSplit.join('') : keep ? elseSplit[0] : elseSplit[1] || ''
      v = v.replace(m[0], chosen)
    }
    v = v.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_mm, e) => resolveVar(String(e), ctx))
    ctx.vars[name] = v
    return ''
  })

  // {% if %}...{% endif %} (non-nested simple pass, repeated)
  for (let i = 0; i < 8; i++) {
    const m = text.match(/\{%-?\s*(if|unless)\s+([^%]*?)-?%\}([\s\S]*?)\{%-?\s*end\1\s*-?%\}/)
    if (!m) break
    const [, kind, cond, innerRaw] = m
    const inner = innerRaw.replace(/\{%-?\s*else\s*-?%\}([\s\S]*)/, (_mm: string, elsePart: string) => {
      return `\u0003ELSE\u0003${elsePart}` // marker handled below
    })
    const elseIdx = inner.indexOf('\u0003ELSE\u0003')
    const thenPart = elseIdx >= 0 ? inner.slice(0, elseIdx) : inner
    const elsePart = elseIdx >= 0 ? inner.slice(elseIdx + '\u0003ELSE\u0003'.length) : ''
    let keep = evalCond(cond, ctx)
    if (kind === 'unless') keep = keep === null ? null : !keep
    const chosen = keep === null ? thenPart + elsePart : keep ? thenPart : elsePart
    text = text.replace(m[0], () => chosen)
  }

  text = text.replace(/\u0004FOR(\d+)\u0005/g, (_m, i) => forBlocks[Number(i)])

  // {% for item in expr %}...{% endfor %} (nested loops supported)
  text = processForBlocks(text, ctx, data)

  // {% snippet path key="val" ... %}
  text = text.replace(/\{%\s*snippet\s+([^\s%]+)([^%]*?)%\}/g, function (m, file, paramsRaw, offset, whole) {
    const rendered = renderSnippet(String(file), String(paramsRaw), ctx, data, root, depth, absRefs)
    // If the tag sits inside a blockquote (the usual GTN case: snippet
    // inside a hands-on box), every continuation line needs its own
    // `>` prefix or the outer box gather in boxify() breaks.
    const lineStart = whole.lastIndexOf('\n', (offset as number) - 1) + 1
    const prefix = whole.slice(lineStart, offset as number)
    const levels = (prefix.match(/>/g) || []).length
    if (levels > 0) {
      // Lift every continuation line by the tag line's quote depth.
      // Depth-1 (snippet in hands-on box) -> +1; depth-2 -> +2.
      const lift = '> '.repeat(levels)
      const lines = rendered.split('\n')
      return lines.map((l, i) => (i === 0 ? l : `${lift}${l}`)).join('\n')
    }
    return rendered
  })

  // {% include path %} (plain .md inlined; .html -> placeholder)
  text = text.replace(/\{%\s*include\s+([^\s%]+)[^%]*?%\}/g, (_m, file) => {
    const p = resolveExisting(root, ctx, String(file))
    if (!p) return `<!-- include not found: ${file} -->`
    if (p.endsWith('.html')) return `<!-- include (html, skipped in POC): ${file} -->`
    const raw = fs.readFileSync(p, 'utf8')
    const sub = parseFrontmatter(raw)
    return expandLiquid(sub.body, ctx, data, root, depth + 1, absRefs)
  })

  // {% icon name [aria=false] %} / {% icon_var var %}
  text = text.replace(ICON_TAG_RE, (_m, nameRaw, ariaFlag) => renderIconTag(String(nameRaw), ariaFlag, ctx, data))

  // {% tool [Name](id/version) %} / {% tool Name %}
  const renderToolSpan = (title: string, idRaw: string) => {
    const id = idRaw.replace(/[{}]/g, '')
    const version = id.includes('/') ? id.split('/').pop() : ''
    const ver = version ? ` (<i class="fas fa-cubes" aria-hidden="true"></i> Galaxy version ${version})` : ''
    return `<span class="tool" data-tool="${id}" title="${title} tool"><i class="fas fa-wrench" aria-hidden="true"></i> <strong>${title}</strong>${ver}</span>`
  }
  text = text.replace(/\{%\s*tool\s+([^%]+?)%\}/g, (_m, inner) => {
    const t = String(inner).trim().match(/\[(.*)\]\((.*)\)/)
    if (!t) return `<span class="tool"><strong>${String(inner).trim()}</strong></span>`
    return renderToolSpan(t[1], t[2])
  })
  // Lenient fallback: authored `{% tool [Name](id)` missing the
  // closing `%}` (htmd-analysis) — Jekyll's tool tag still expands
  // these; without this the literal tag text leaks into the page.
  text = text.replace(/\{%\s*tool\s+\[([^\]]*)\]\(([^)]*)\)(?!\s*%\})/g, (_m, title, idRaw) =>
    renderToolSpan(String(title), String(idRaw)),
  )

  // {% workflow [Title](url) %}
  text = text.replace(/\{%\s*workflow\s+([^%]+?)%\}/g, (_m, inner) => {
    const t = String(inner).trim().match(/\[(.*)\]\((.*)\)/)
    if (!t) return ''
    return `<span class="workflow" data-workflow="${t[2]}"><strong>${t[1]}</strong> <i class="fas fa-share-alt" aria-hidden="true"></i></span>`
  })

  // {% cite key %} / {% cite_url key %} / {% bibliography %}
  // In-text form mirrors the old CiteProc author-short rendering
  // ("Cowman <i>et al.</i> 1988"); slides layouts linked to the
  // DOI/URL instead of the on-page #key anchor (jekyll-scholar.rb).
  text = text.replace(/\{%\s*cite_url\s+([^\s%]+)\s*%\}/g, (_m, key) => {
    const e = data.bib[String(key)]
    return bibExternalUrl(e) || `#${key}`
  })
  text = text.replace(/\{%\s*cite\s+([^\s%]+)\s*%\}/g, (_m, key) => {
    ctx.citedKeys.push(String(key))
    const e = data.bib[String(key)]
    if (!e) return `<span class="citation">@${key}</span>`
    const layout = String(ctx.fm.layout || ctx.fm.gtn_layout || '')
    const external = ['tutorial_slides', 'base_slides', 'introduction_slides'].includes(layout)
    return formatInTextCitation(e, String(key), { external })
  })
  text = text.replace(/\{%\s*bibliography[^%]*?%\}/g, () => {
    const keys = [...new Set(ctx.citedKeys)].filter((k) => data.bib[k])
    if (!keys.length) {
      return '<div class="gtn-bibliography">References are listed inline with each citation.</div>'
    }
    const items = sortBibKeys(keys, data.bib as any)
      .map((k) => {
        const id = String(k).replace(/"/g, '&quot;')
        return `<li id="${id}">${formatBibliographyEntry(data.bib[k], k)}</li>`
      })
      .join('\n')
    return `<ol class="bibliography">\n${items}\n</ol>`
  })

  // {% link path.md %} (GTN overrides Jekyll's with absolute /training-material/)
  text = text.replace(/\{%\s*link\s+([^\s%]+)\s*%\}/g, (_m, p) =>
    BASE + String(p).replace(/\.md$/, '.html').replace(/^\//, ''),
  )

  // Remaining one-off tags: drop, keep surrounding text.
  text = text.replace(/\{%-?\s*(file_exists|color_picker|dump_search_view|icon_var)[^%]*?-?%\}/g, '')
  text = text.replace(/\{%-?\s*[a-z_]+[^%]*?-?%\}/gi, '')

  // {{ var }} substitutions.
  text = text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m, expr) => resolveVar(String(expr), ctx))

  // +TERM+ abbreviations from page frontmatter.
  if (ctx.fm.abbreviations) {
    const map: Record<string, string> = {}
    const ab = ctx.fm.abbreviations
    if (Array.isArray(ab)) {
      for (const x of ab) {
        if (Array.isArray(x)) map[String(x[0])] = String(x[1] ?? '')
        else if (x && typeof x === 'object') {
          const k = String((x as any).term || (x as any).abbreviation || '')
          if (k) map[k] = String((x as any).definition || (x as any).def || '')
        }
      }
    } else if (typeof ab === 'object') {
      for (const [k, v] of Object.entries(ab)) map[k] = String(v)
    }
    if (Object.keys(map).length) text = expandAbbreviations(text, map)
  }

  // Absolute-URL markdown images stay markdown syntax: the
  // gtn-abs-resolve Vite plugin maps "/training-material/..." imports
  // back to repo files (or stubs when sparse).

  // Collect absolute asset references for the build copy step.
  for (const m of text.matchAll(/\/training-material\/([^\s"'()<>]+)/g)) {
    absRefs.add(m[1])
  }

  // HTML comments are invisible when rendered; multi-line ones (often
  // wrapping raw/fenced examples) break markdown-it block parsing.
  text = stripCommentsOutsideFences(text)
  text = unwrapMarkdownDivs(text)
  text = dedentHtmlTables(text)
  text = dedentIndentedHtml(text)
  text = stripImageTitleTags(text)
  text = unescapeQuotes(text)

  // Agenda TOC: replace {:toc} markers with a generated heading list
  // (kramdown toc_levels 1..2), dropping the authored "1. TOC" item.
  if (text.includes('{:toc}')) {
    const lines0 = text.split('\n')
    const mask0 = fenceMask(lines0)
    const heads: { level: number; title: string }[] = []
    lines0.forEach((l, idx) => {
      if (mask0.has(idx)) return
      const hm = l.match(/^(#{1,2})\s+(.+?)\s*$/) || l.match(/^>\s*(#{1,2})\s+(.+?)\s*$/)
      if (hm) {
        const title = hm[2].replace(/<[^>]*>/g, '').replace(/[*_`]/g, '').trim()
        if (title) heads.push({ level: hm[1].length, title })
      }
    })
    if (heads.length) {
      const slug = (s: string) =>
        s.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-')
      const tocList = heads
        .map((h) => `${'  '.repeat(h.level - 1)}- [${h.title}](#${slug(h.title)})`)
        .join('\n')
      text = text
        .replace(/^\s*(?:>\s?)*1\.\s*TOC\s*\n/gm, '')
        // Line-local prefix capture ([ \t], not \s): a \s-crossing match
        // can start on a preceding blank `>` line and bake embedded
        // newlines into the prefix, blank-separating TOC items and
        // breaking boxify's agenda gather.
        .replace(/^([ \t]*(?:>[ \t]?)*)\{:toc\}[ \t]*$/gm, (_m, prefix) =>
          tocList
            .split('\n')
            .map((l) => prefix + l)
            .join('\n'),
        )
    } else {
      // No level 1-2 headings (stub tutorials): kramdown still consumes
      // the placeholder and emits an empty TOC — never leak '1. TOC'.
      text = text
        .replace(/^\s*(?:>\s?)*1\.\s*TOC\s*\n/gm, '')
        .replace(/^[ \t]*(?:>[ \t]?)*\{:toc\}[ \t]*\n?/gm, '')
    }
  }

  // Kramdown boxes -> <GtnBox>.
  text = boxify(text)
  text = separateGtnBoxes(text)
  text = normalizeFenceIndent(text)

  // Restore raw regions after boxify (so example IALs inside raw blocks
  // cannot form spurious boxes), dedenting each restored line by the
  // authored levels above the placeholder's final quote depth.
  text = restoreRawRegions(text, rawRegions)
  text = stripResidualQuotes(text)
  text = escapeUnknownTags(text)

  // VitePress re-adds the base to root-relative links; avoid doubling
  // on links we produced with the /training-material/ prefix.
  text = text.replace(/(\]\(|href=")\/training-material\//g, '$1/')

  // kramdown image width IAL -> plain HTML img (VitePress alpha's
  // Vue compiler chokes on {: width="40%"}). Parse dest/title apart
  // (src may carry a quoted title) and escape attribute values.
  text = text.replace(/!\[([^\]]*)\]\(([^)]*)\)\{:([^}]*)\}/g, (m, alt, dest, ial) => {
    const ialS = String(ial)
    const wm = ialS.match(/width\s*=\s*"([^"]+)"|width\s*=\s*'([^']+)'/)
    const sm = ialS.match(/style\s*=\s*"([^"]*)"|style\s*=\s*'([^']*)'/)
    const classes = [...ialS.matchAll(/\.([\w-]+)/g)].map((x) => x[1])
    if (!wm && !sm && !classes.length) return m
    const dm = String(dest).trim().match(/^(\S+)(?:\s+(?:"([^"]*)"|'([^']*)'|\((.*)\)))?$/s)
    if (!dm) return m
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const title = dm[2] || dm[3] || dm[4]
    const styles = [sm ? sm[1] || sm[2] : '', wm ? `width:${wm[1] || wm[2]}` : '']
      .filter(Boolean)
      .join('; ')
    return `<img src="${esc(dm[1])}" alt="${esc(String(alt))}"${title ? ` title="${esc(title)}"` : ''}${classes.length ? ` class="${esc(classes.join(' '))}"` : ''}${styles ? ` style="${esc(styles)}"` : ''} />`
  })
  // Link IAL with classes/style (e.g. [text](url){: .btn.btn-success}):
  // emit a real anchor carrying the classes (CSS maps Bootstrap-era
  // class names onto VP button styles).
  text = text.replace(/(?<!!)\[([^\]]+)\]\(([^)]*)\)\{:([^}]*)\}/g, (m, label, dest, ial) => {
    const ialS = String(ial)
    const classes = [...ialS.matchAll(/\.([\w-]+)/g)].map((x) => x[1])
    const sm = ialS.match(/style\s*=\s*"([^"]*)"|style\s*=\s*'([^']*)'/)
    if (!classes.length && !sm) return m
    const dm = String(dest).trim().match(/^(\S+)(?:\s+(?:"([^"]*)"|'([^']*)'|\((.*)\)))?$/s)
    if (!dm) return m
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    const title = dm[2] || dm[3] || dm[4]
    const style = sm ? sm[1] || sm[2] : ''
    return `<a href="${esc(dm[1])}"${title ? ` title="${esc(title)}"` : ''}${classes.length ? ` class="${esc(classes.join(' '))}"` : ''}${style ? ` style="${esc(style)}"` : ''}>${String(label).replace(/</g, '&lt;').replace(/>/g, '&gt;')}</a>`
  })
  // IAL leftover cleanup (non-blockquote attrs like {:toc}, header
  // attrs, image attrs): box IALs were already consumed by boxify().
  text = text.replace(/\{:[^}]*\}/g, '')

  // Inline <script> blocks in legacy pages break Vue SFC parsing
  // (only one <script> allowed). Escape them outside code fences;
  // the widgets on those utility pages are follow-up work.
  text = escapeScriptsOutsideFences(text)

  // Escape any surviving {{ }} so Vue doesn't try to interpolate:
  // entities inside tags/attributes, interpolation trick in text.
  text = escapeBraceBlocks(text)
  text = fixMustaches(text)

  // Repair pass for authored HTML that crosses markdown boundaries
  // (gated to known-pathological files; see plugins/gtn/index.ts).
  // dropDivPreTags can re-expose >=4-column remnants as indented code,
  // so re-dedent afterwards in relaxed (inline-start) mode.
  if (ctx.repair) {
    text = balanceHtml(dropDivPreTags(dedentGtnBoxBodies(text)))
    // Two passes: dedenting one chunk can expose a following chunk
    // whose first line was previously <4 columns (now blank-bounded
    // remnants at >=4 columns).
    text = dedentIndentedHtml(dedentIndentedHtml(text, true), true)
  }

  return text
}

export function resolveExisting(root: string, ctx: Ctx, file: string): string | null {
  const candidates = [
    path.join(root, file),
    path.join(ctx.fileDir, file),
    path.join(root, '_includes', file),
  ]
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  return null
}

export function renderSnippet(
  file: string,
  paramsRaw: string,
  ctx: Ctx,
  data: ReturnType<typeof scanSite>,
  root: string,
  depth: number,
  absRefs: Set<string>,
): string {
  const p = resolveExisting(root, ctx, file)
  if (!p) return `> [!WARNING]\n> Snippet not found: \`${file}\` (sparse checkout? add \`faqs/\` to sparse patterns)\n`
  const raw = fs.readFileSync(p, 'utf8')
  const { fm: sfm, body } = parseFrontmatter(raw)

  const params: Record<string, string> = {}
  for (const m of paramsRaw.matchAll(/(\w+)="([^"]*)"/g)) params[m[1]] = m[2]
  for (const m of paramsRaw.matchAll(/(\w+)='([^']*)'/g)) params[m[1]] = m[2]
  for (const m of paramsRaw.matchAll(/(\w+)=([^\s%]+)/g)) {
    if (!(m[1] in params)) params[m[1]] = m[2]
  }
  for (const k of Object.keys(params)) {
    if (ctx.vars[params[k]] !== undefined) params[k] = String(ctx.vars[params[k]])
  }

  let inner = body
  for (const [k, v] of Object.entries(params)) {
    inner = inner.replace(new RegExp(`\\{\\{\\s*include\\.${k}\\s*\\}\\}`, 'g'), v)
    inner = inner.replace(new RegExp(`\\{%-?\\s*if\\s+include\\.${k}\\s*-?%\\}`, 'g'), v ? '{% if page.title %}' : '{% if page.__never__ %}')
  }
  // Bodies also test include.<name> for params the caller did not
  // pass; Jekyll treats those as falsy. Mark unpassed if/unless
  // conditions likewise, or the if-pass keeps both branches and
  // leaks empty markdown (e.g. `**{{ include.x }}**` -> `****`,
  // both arms of `**Continue**{% else %}**Import**`).
  inner = inner.replace(/\{%-?\s*(if|unless)\s+include\.([\w-]+)\s*-?%\}/g, (_m, kind, name) => {
    if (String(name) in params) return _m
    return kind === 'if' ? '{% if page.__never__ %}' : '{% if page.title %}'
  })

  // `page.__never__` markers above must evaluate false, not unknown
  // (evalCond yields null for undefined, which keeps both branches).
  const subCtx: Ctx = {
    ...ctx,
    fm: { ...ctx.fm, __never__: false },
    includeParams: { ...ctx.includeParams, ...params },
  }
  const rendered = expandLiquid(inner, subCtx, data, root, depth + 1, absRefs)

  const boxType = params.box_type || (sfm.box_type as string | undefined)
  const title = params.override_title || (sfm.title as string | undefined)
  if (!boxType || boxType === 'none') return rendered
  const label = data.boxLabels[boxType] || boxType
  const heading = title || label
  // Blockquote form (like authored boxes): boxify() converts it, at
  // whatever nesting depth the snippet callback lifted it to.
  const quoted = rendered
    .split('\n')
    .map((l) => (l.trim() ? `> ${l}` : '>'))
    .join('\n')
  return `> <${boxType}-title>${heading}</${boxType}-title>\n${quoted}\n{: .${boxType}}\n`
}
