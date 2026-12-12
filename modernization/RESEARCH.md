# Modernizing the Galaxy Training website — research & decision (POC)

Status: proof of concept on branch `poc/modern-site`. Content stays the same;
the delivery stack is reworked. This document records the research that led to
the choice, what the current site actually is, and the subset-build design.

## 1. What the current site is (measured on this checkout)

- Jekyll (Ruby) + kramdown + Liquid, Bootstrap/jQuery/FontAwesome frontend
  (`_config.yml`, `Gemfile`: jekyll, jekyll-feed, jekyll-redirect-from,
  bibtex/citeproc, fastimage…).
- **2,484 Markdown files**, 16,642 files total in `topics/` alone 14,790.
  5,794 PNGs, 1.6 GB working tree (depth-1 clone), ~4.7 GB repo on GitHub
  (history + image blobs).
- Page layouts in use: `tutorial_hands_on` ×579, `faq`/`faq-page` ×~1,000,
  `workflow-list` ×301, `news` ×130, `learning-pathway` ×35, `topic`/
  `topic-maintainer`/`community` ×31 each, `event*` ×80, plus generated
  slides/workflow/recordings/tag pages from Ruby plugins in `_plugins/`
  (51 entries; `jekyll-topic-filter.rb` alone is the heart of the site —
  it derives topic listings, tutorial/slides pairings, requirements,
  contributors from `metadata/*.yaml` + frontmatter).
- Custom Liquid tags that content depends on (counts over all `.md`):
  `{% icon %}` 12,212 · `{% tool %}` 4,466 · `{% snippet %}` 2,344 ·
  `{% cite %}` 1,997 · `{% link %}` 1,658 · `{% include %}` 338.
- kramdown IAL blockquotes are the tutorial "boxes":
  `{: .hands_on}` ×4,583, `{: .solution}` ×2,494, `{: .question}` ×2,350,
  `{: .comment}` ×1,601, `{: .tip}` ×783, `{: .details}` ×633,
  `{: .agenda}`, `{: .code-in}` etc., with `<hands-on-title>` /
  `<details-title>` title elements rendered by `_plugins/gtn/boxify.rb`.
- Frontmatter is heterogeneous on purpose: tutorials carry `questions`,
  `objectives`, `key_points`, `time_estimation`, `level`, `contributions`,
  `zenodo_link`, `requirements`, `tags`, …; FAQs carry `box_type`,
  `optional_parameters`, …; events carry `date_start`, `location`, …
  **Any schema-strict generator will fight this corpus.**
- The build itself acknowledges the pain: the `Makefile` ships a
  `serve-quick` target ("faster, some plugins disabled for speed",
  citations and more turned off) next to the full `serve`.
- `AGENTS.md` in this repo forbids editing prose in `topics/`, `news/`,
  `events/`, `learning-pathways/`. The POC therefore **does not rewrite
  content files**: the new stack reads them in place and transforms them
  at build/dev time (see §4).

## 2. Candidates considered (web research, Dec 2026)

Benchmarks below are from independent comparisons on 1,200–2,000 page
corpora (GitHub Actions runners, `hyperfine`), not from Galaxy itself —
they rank the tools, they don't predict our absolute numbers:

| Tool | Cold build / 2,000 pp | Warm | JS shipped / page | Search included | Release cadence |
|---|---|---|---|---|---|
| VitePress 1.6 | **38 s** | 36 s | ~58–72 KB gz | MiniSearch local, fuzzy | stable 1.6.4 (Aug 2025); v2 in alpha (.21, Oct 2026) |
| Astro + Starlight 0.43 (Astro 7) | 71 s | 49 s | **~12 KB gz** | Pagefind (fragmented index) | very active (0.43.3, Dec 2026) |
| Docusaurus 3.8/3.10 | 96–283 s | 71 s | ~190 KB gz | Algolia (external) | active |
| Hugo + Hextra | fastest raw (single Go binary) | — | theme-dependent | theme-dependent | active |

Sources: ssg-production.com "Docs Frameworks" and "Comparing Docs
Framework Build Times" (1,200- and 2,000-page corpora, Lighthouse mobile);
dev.to "Docusaurus vs MkDocs Material vs VitePress vs Starlight" (2026);
cotty "Site generators for a bilingual documentation site" (Nov 2026,
first-hand builds of Starlight 0.43.1 / Docusaurus 3.10.2 / VitePress
1.6.4 / Hugo 0.170+Hextra); Pagefind-vs-Algolia analyses on
ssg-production.com and others (search latency/index-size).

### Why not the others

- **Docusaurus** — solves versioning/i18n first-class, but parses every
  `.md` as MDX (a stray `<` or `{` is a compile error; Galaxy prose is
  full of custom HTML like `<hands-on-title>`), ships a full React
  runtime, and is the slowest/heaviest build in every benchmark. It
  optimizes for exactly the properties this project does *not* need,
  against the ones it does (build/preview speed).
- **Hugo + Hextra** — the raw binary is fastest, but 2026 first-hand
  tests show theme-dependent results (Hextra docs build slower than
  Starlight on 4,000 pages), Go-template theming is the worst fit for
  the JS/Vue-savvy contributor base, link checking is weak, and content
  must be restructured into page bundles (`_index.md`). Speed we can't
  keep, ergonomics we lose.
- **MkDocs Material** — excellent built-in search, but Python ecosystem
  in transition (upstream MkDocs maintenance handover; Material's own
  successor efforts), admonition syntax differs from GTN boxes, and
  custom tutorial metadata layouts are template fights.
- **Astro + Starlight** — the strongest runner-up, and the best choice
  if page weight/Core Web Vitals were the top priority: zero-JS-by-
  default (~12 KB gz vs ~60 KB), Pagefind's fragmented index scales
  past 1,000 pages almost flat (~45 KB/query), best-in-box i18n and
  accessibility, actively maintained. **Rejected for this POC on
  Galaxy-specific grounds:**
  1. Content collections are *schema-strict* — GTN frontmatter is
     deliberately heterogeneous (§1); every page type needs schema
     surgery before it even renders.
  2. Content must live under `src/content/docs/` (custom loaders exist
     but are the fragile path), against "read `topics/` in place".
  3. Astro processes Markdown images through `astro:assets`
     (resize/WebP variants) — with 5,794 PNGs that is pure build time
     for screenshots that are already web-ready; benchmarks show
     disabling it cuts ~30% of build time.
  4. The custom `tutorial_hands_on` header (questions/objectives/
     requirements/contributors from `metadata/*.yaml`) and box system
     become Astro component overrides + MDX conversion of 579+
     tutorials, instead of one Vite plugin + two Vue components.
  5. Warm-build advantage needs cache persistence gymnastics in CI.
  Starlight remains the documented fallback: our content stays plain
  Markdown + two documented components, so a later move is a sprint,
  not a quarter (the "exit cost" argument every comparison makes).

### Decision: VitePress (pinned 1.6.4 stable)

Chosen because it optimizes for the stated priorities — *fast compile,
fast preview, fast recompile on edit, real-time search, modern look*:

- **Fastest builds** in independent benchmarks (~2× Starlight, ~4–7×
  Docusaurus at 2,000 pages) and Vite HMR makes a one-file edit preview
  effectively instant — the exact complaint about the Jekyll site
  (its own `serve-quick` exists because full preview is slow).
- **Loose frontmatter passthrough**: `questions:`, `box_type:`,
  `date_start:` … all reach our layout components untouched. No schema
  migration of 2,484 files.
- **In-place ingestion**: `srcDir` = repo root; a Vite transform plugin
  maps GTN's Liquid/kramdown dialect to components at load time.
  Original files are never rewritten (repo `AGENTS.md` compliance, and
  zero-diff reviewability).
- **Vue components in Markdown** are native — kramdown boxes become a
  `<GtnBox>` component, icons/tools/citations become styled inline HTML,
  tutorial headers become a layout component reading frontmatter.
- **Built-in local search** (MiniSearch): per-keystroke, fuzzy,
  keyboard-first modal, no account/service/key, index ships with the
  site and can never go stale. At GTN scale (~900 reader-facing pages)
  a monolithic index is a non-issue; if the corpus ever passes several
  thousand pages, Pagefind drops in post-build with *any* generator
  (<10 min, ~7 s build cost) — Algolia was rejected: external service,
  crawler drift, and cost/quota for a static site that doesn't need it.
- **Modern look out of the box**: VitePress default theme (dark mode,
  clean typography, mobile sidebar) + CSS-variable theming in Galaxy
  blue; ships ~60 KB gz JS and hydrates a Vue router so in-site
  navigation feels app-like.

**Risk acknowledged**: VitePress's stable line has been quiet since
1.6.4 (Aug 2025) while v2.0 churns through alphas (`.21`, Oct 2026).
Mitigation: pin `vitepress@1.6.4` exactly, keep all GTN-specific logic
in *our* plugin/components over plain Markdown, so upgrading to 2.0 —
or exiting to Starlight — stays cheap. This is a POC; the pin makes
that trade-off explicit rather than accidental.

## 3. Subset clone + subset build (the "edit one tutorial" workflow)

Yes, this is a real thing — it's *partial clone* + *sparse checkout*,
and the new stack is designed so the build tolerates a sparse tree:

```bash
git clone --filter=blob:none --no-checkout --sparse \
  https://github.com/galaxyproject/training-material.git
cd training-material
git sparse-checkout set topics/sequence-analysis faqs shared assets _includes
git checkout main
```

> Correction (verified end-to-end later): the pattern list must also
> include `metadata` (topic definitions) and `.vitepress`, and
> `assets/images` is optional (missing images degrade gracefully).
> See RESULTS.md § "Sparse checkouts & subset builds" for the
> tested recipe.

`--filter=blob:none` downloads only commits/trees (no image blobs);
blobs are fetched on demand for whatever the sparse patterns include.
`--depth 1` alone does **not** do this — it truncates history, not the
snapshot's 1.6 GB of assets.

For that to work end-to-end (not just for editing), the generator must:
discover pages by globbing (no hardcoded master page list), generate
the sidebar from what exists, treat links to absent pages as warnings
(`ignoreDeadLinks`), and index only built pages. VitePress does all
four; the POC also supports `GTN_ONLY_TOPIC=sequence-analysis npm run
build` to build/preview/search just one topic — measured in
`modernization/RESULTS.md` once built.

## 4. POC architecture (what `npm run dev` does)

```
topics/**/tutorial.md ─┐
faqs/**, news/**, …    ├─ VitePress (srcDir = repo root, base /training-material/)
metadata/*.yaml ───────┘        │
                    .vitepress/plugins/gtn-md.ts  (Vite `transform` plugin)
                      • {% snippet %}  → inlined file, wrapped in its box_type
                      • {% icon %}/{% tool %}/{% cite %}/{% link %} → styled HTML
                        (icon map parsed from _config.yml; .bib parsed for citations)
                      • {{ page.* }} / {{ site.baseurl }} → frontmatter/config values
                      • naive {% if/for/assign %} over page.* → evaluated or unwrapped
                      • kramdown {: .hands_on} blockquotes (incl. >> nesting,
                        <hands-on-title>…) → <GtnBox type title>…</GtnBox>
                      • absolute asset URLs (/training-material/…) collected and
                        copied to dist/ verbatim; dev server serves the same paths
                    .vitepress/theme/  Layout.vue + TutorialHeader.vue + TopicLanding.vue
                      • gtn_layout: tutorial_hands_on → questions/objectives/
                        requirements/time/level/contributors header from frontmatter
                      • topic pages → landing generated from metadata/*.yaml
                    .vitepress/config.mts  sidebar generated by scanning the
                      filesystem + metadata (subset-safe), local search on
```

Known POC simplifications (documented, not hidden): generated listing
pages from Ruby plugins (slides decks, workflow/recordings/tag pages,
news/event indexes) render as generic pages or are approximated;
citations render title/author/year + DOI from `.bib` instead of full
CSL styles; `{% if %}` over anything but `page.*` unwraps both branches;
slides (reveal decks generated from tutorials) are follow-up work.
Everything a reader sees on a tutorial page — boxes, icons, tools,
snippets, citations, images, code — is transformed content, not
placeholder text.
