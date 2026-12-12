import { describe, test, expect } from 'bun:test'
import {
  fenceMask,
  fenceBoundaries,
  stripImageTitleTags,
  escapeBraceBlocks,
  balanceHtml,
} from './sanitize.ts'
import { boxify } from './boxes.ts'
import { evalExpr } from './liquid.ts'
import { expandLiquid } from './expand.ts'
import { colourTagHex } from '../../gtn-scan.ts'
import type { Ctx } from './types.ts'

const ctx = (over: Partial<Ctx> = {}): Ctx => ({
  fm: {},
  vars: {},
  includeParams: {},
  fileDir: '/tmp',
  citedKeys: [],
  ...over,
})

describe('fenceMask', () => {
  test('basic open/close', () => {
    const lines = ['a', '```py', 'code', '```', 'b']
    const mask = fenceMask(lines)
    expect([...mask].sort()).toEqual([1, 2, 3])
    expect([...fenceBoundaries(lines)].sort()).toEqual([1, 3])
  })

  test('info-string fence line is not a closer', () => {
    const lines = ['````md', '```bash', 'x', '```', 'y', '````', 'z']
    const mask = fenceMask(lines)
    expect(mask.has(1)).toBe(true) // ```bash inside ```` fence = content
    expect(mask.has(5)).toBe(true) // ```` closer
    expect(mask.has(6)).toBe(false)
  })

  test('single-line fence does not toggle state', () => {
    const lines = ['a', '```code```', 'b']
    const mask = fenceMask(lines)
    expect(mask.has(1)).toBe(true)
    expect(mask.has(2)).toBe(false)
  })

  test('quoted fences ignored when quotedIsFence=false', () => {
    const lines = ['> ```bash', '> code', '> ```', 'after']
    const mask = fenceMask(lines, false)
    expect(mask.has(3)).toBe(false)
    const mask2 = fenceMask(lines, true)
    expect(mask2.has(1)).toBe(true)
  })
})

describe('stripImageTitleTags', () => {
  test('strips tags inside titles, keeps text', () => {
    const s = '![alt](img.png "<b>Bold</b> title")'
    expect(stripImageTitleTags(s)).toContain('"Bold title"')
  })

  test('inner double quotes do not truncate title', () => {
    const s = '![alt](img.png "see <code>echo "hi"</code> now")'
    const out = stripImageTitleTags(s)
    expect(out).toContain('echo')
    expect(out).toContain('now')
    expect(out).not.toContain('<code>')
  })

  test('fenced examples untouched', () => {
    const s = '```\n![a](b.png "<i>x</i>")\n```'
    expect(stripImageTitleTags(s)).toBe(s)
  })
})

describe('evalExpr', () => {
  test('split filter builds list', () => {
    const c = ctx()
    expect(evalExpr('"a/b/c" | split: "/"', c)).toEqual(['a', 'b', 'c'])
  })

  test('remove filter strips page.url suffix', () => {
    const c = ctx({ fm: { url: '/topics/x/tutorial.html' } })
    expect(evalExpr('page.url | remove: "tutorial.html"', c)).toBe('/topics/x/')
  })

  test('dot access into loop vars', () => {
    const c = ctx({ vars: { server: { name: 'UseGalaxy.eu', id: 'eu' } } })
    expect(evalExpr('server.name', c)).toBe('UseGalaxy.eu')
    expect(evalExpr('server.id | upcase', c)).toBe('EU')
  })

  test('servers shuffle filter returns all servers', () => {
    const c = ctx({
      servers: [
        { name: 'A', url: 'https://a', id: 'a' },
        { name: 'B', url: 'https://b', id: 'b' },
      ],
    })
    const out = evalExpr('nil | list_usegalaxy_servers_shuffle', c) as any[]
    expect(out.map((s: any) => s.id).sort()).toEqual(['a', 'b'])
  })
})

describe('boxify', () => {
  test('converts simple box with title', () => {
    const out = boxify('> <hands-on-title>Do it</hands-on-title>\n>\n> step one\n{: .hands_on}')
    expect(out).toContain('<GtnBox type="hands_on" title="Do it">')
    expect(out).toContain('step one')
  })

  test('nested solution inside question', () => {
    const input = [
      '> <question-title>Q?</question-title>',
      '>',
      '> text',
      '>',
      '> > <solution-title></solution-title>',
      '>',
      '> > answer',
      '> {: .solution}',
      '{: .question}',
    ].join('\n')
    const out = boxify(input)
    expect(out).toContain('<GtnBox type="question"')
    expect(out).toContain('<GtnBox type="solution"')
    expect(out).toContain('answer')
  })
})

describe('balanceHtml', () => {
  test('drops stray closers', () => {
    expect(balanceHtml('<p>hi</p></div>')).toBe('<p>hi</p>')
  })

  test('closes unclosed tags at EOF', () => {
    expect(balanceHtml('<div><span>x')).toContain('</span>')
    expect(balanceHtml('<div><span>x')).toContain('</div>')
  })

  test('auto-closes phrasing tags at line end', () => {
    const out = balanceHtml('<small>(<strong>note</strong>)')
    expect(out).toContain('</small>')
  })

  test('keeps citations intact', () => {
    const s = 'Circos (<span class="citation"><a href="#x">Title</a></span>) text.'
    expect(balanceHtml(s)).toBe(s)
  })
})

describe('escapeBraceBlocks', () => {
  test('escapes multi-line dict braces', () => {
    const s = "x = {\n'a': 1,\n}"
    expect(escapeBraceBlocks(s)).toContain('&#123;')
  })

  test('leaves style blocks alone', () => {
    const s = '<style>\n.a { color: red; }\n</style>'
    expect(escapeBraceBlocks(s)).toBe(s)
  })
})

describe('agenda {:toc}', () => {
  const dataStub = {
    serversFull: [],
    bib: {},
    topics: {},
    contributors: {},
    icons: {},
    boxLabels: {},
  } as any
  const run = (body: string) =>
    expandLiquid(body, ctx({ servers: [] } as any), dataStub, process.cwd(), 0, new Set<string>())

  test('generates heading list when headings exist', () => {
    const out = run('> 1. TOC\n> {:toc}\n\n## First Steps\n\ntext\n\n## Second Part\n')
    expect(out).toContain('[First Steps](#first-steps)')
    expect(out).not.toContain('1. TOC')
    expect(out).not.toContain('{:toc}')
  })

  test('consumes placeholder when tutorial has no headings', () => {
    const out = run(
      '> In this tutorial, we will deal with:\n>\n> 1. TOC\n> {:toc}\n>\n\n{: .agenda}\n\nJust text, no headings.\n',
    )
    expect(out).not.toContain('1. TOC')
    expect(out).not.toContain('{:toc}')
    expect(out).toContain('we will deal with')
  })
})

describe('colourTagHex', () => {
  test('deterministic snapshot for beginner', () => {
    expect(colourTagHex('beginner')).toBe('#ffefc1')
    expect(colourTagHex('beginner')).toBe(colourTagHex('beginner'))
  })

  test('different tags differ', () => {
    expect(colourTagHex('beginner')).not.toBe(colourTagHex('assembly'))
  })
})
