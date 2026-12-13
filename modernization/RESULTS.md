# POC results — VitePress conversion of the Galaxy Training site

Branch `poc/modern-site`. Stack decision + research: `RESEARCH.md`.
Live preview (OpenTunnel → local VitePress dev server):
<https://80002c6cf2479428.v7mmptnhnpwg.opentunnel.xyz/training-material/>

## Measured (this machine, Dec 2026)

| Build | Time | Output |
|---|---|---|
| Full site (`bun run build`) | **~5m27s wall** (exit 0, build 327s) | 10,532 HTML pages (incl. 833 hall-of-fame pages, tag/embed and by-tool pages, shortlink redirects, slides decks + plaintext), 1.83 GB, sitemap + feeds |
| One topic (`GTN_ONLY_TOPIC=introduction`) | ~40–80 s (topic-dependent) | subset |
| Dev server edit→preview | instant (Vite HMR) | `bun run dev` |

For contrast, the Jekyll site ships a `serve-quick` mode that disables
plugins "for speed"; the POC's normal dev mode transforms everything.

Indicative old-site numbers (not measured on this machine — no Ruby
toolchain here): upstream CI `deploy.yml` runs Dec 2026 took
13.4–23.1 min end-to-end (median ~17 min) including metadata
preparation (~7 min), search-index rebuild and notebook-site build;
the `jekyll build` step itself was 2.7 min in the latest sampled run —
the POC's 327 s full build is within ~2× of that bare step while
emitting the generated API/feeds/pages upstream's pipeline produces
around it, and local iteration (subset/dev) avoids the pipeline
entirely.

## What works

- All 579 `tutorial_hands_on` pages (including the former repair-pass
  set below), with
  header (questions/objectives/key-points/time/level/zenodo/tags),
  requirements resolved from `metadata/*.yaml`, contributor names from
  `CONTRIBUTORS.yaml`.
- **Author parity**: avatar chips with clickable names (GitHub avatars,
  ORCID badge) linking to generated contributor pages
  (`/hall-of-fame/<id>/`, profile + bio + links + tutorial list;
  generated at config load into the gitignored `hall-of-fame/` tree),
  hall-of-fame index grid, funder badges in tutorial footers.
- **Tutorial header/footer parity**: author + contribution-role rows
  (editors, reviewers from the GitHub PR snapshot, …) with avatar
  badges, supporting-materials row (slides,
  Zenodo, workflows, FAQs, notebook anchor, "Run in Galaxy" server
  dropdown from `metadata/galaxy-servers.yaml`), the Galaxy
  Administrators install-tools section, license / AI-policy /
  PURL / revision meta lines, translations, notebook section, finished
  button, key-points recap, FAQs section, References (from the page's
  own citations), Glossary, Funding, Feedback, Citing (citation text +
  BibTeX), follow-up training.
- **Homepage parity** with `_layouts/home.html`: hero image, Quickstart
  cards, Start Here / Scientific Fields / Methodologies / Communities /
  Developers & Admins / Contributors & Instructors topic groups with
  counts, learning-path CTA, contribute section, hall-of-fame stats,
  upcoming events, latest news, funding logo soup.
- **Index pages**: news (`/news.html`), events (`/events/`, ongoing /
  upcoming / past), learning pathways (grouped cards) rendered from
  scanned frontmatter instead of Jekyll Liquid loops; sitemap.xml.
- **Slides decks**: authored `topics/**/slides*.html` remark decks are
  rendered as real decks (title, requirements, questions, objectives,
  authored slides, key points, thank-you), in the build output and via
  dev-server middleware; relative image/asset URLs are resolved at
  transform time, and the GTN slides/themes CSS variables are compiled
  from the authored SCSS at config load. Readable plain-text versions
  (`slides-plain*.html`, speaker notes inlined) are generated next to
  each deck, like the original.
- **Hall-of-fame Leaflet map** of contributors with locations
  (22 markers, `/training-material/api/contributors.geojson` also emitted),
  plus tag pages (`/tags/<slug>/`), tag-based synthetic topics, a stats
  dashboard, and an RSS `feed.xml`.
- Boxes (`hands_on`, `solution`, `question`, `tip`, `details`, …)
  including nesting and snippets inside boxes; solution/details/tip
  boxes start collapsed like the original; `{:toc}` agenda markers
  generate real heading lists; `{% icon %}` (12k),
  `{% tool %}` (4.4k), `{% cite %}` (2k, from the repo-wide `.bib`),
  `{% link %}`, `{{ page.* }}`, snippet box-types, Liquid loops over
  split-string assigns (e.g. the admin-training timeline renders 21
  real links), JBrowse capture-chains.
- Topic landing pages generated from `metadata/*.yaml` + tutorial scan;
  sidebar generated from the filesystem (subset-safe); built-in local
  search (MiniSearch, per-keystroke, fuzzy, keyboard modal — no
  external service, index ships with the site). Nav has Galaxy
  (servers) and Community (Slack/Matrix/Gitter) dropdowns.
- URL structure preserved (`/training-material/.../*.html`), dark mode,
  mobile sidebar, FontAwesome icons as authored.
- Subset workflow verified: `GTN_ONLY_TOPIC=<topic> bun run build`
  excludes other topics via `srcExclude` (+ scan/sidebar follow suit).
  Pairs with sparse checkout (see RESEARCH.md §3):
  `git clone --filter=blob:none --no-checkout --sparse` +
  `git sparse-checkout set topics/<topic> faqs shared assets _includes`.

## Excluded (legacy utilities only)

All tutorial pages build. The 17 files that originally needed exclusion
(authored HTML/fences crossing box/div/list boundaries in ways kramdown
tolerates but Vue's template compiler rejects) now build through a
gated repair pass in the transform plugin (`REPAIR_FILES` in
`.vitepress/plugins/gtn/index.ts`); authored files remain untouched.

Remaining `srcExclude` entries are non-content trees (templates,
`_includes`/`_layouts`/`_plugins`, `shared`, `utils`) and legacy
Liquid/JS utility pages (`feedback.md`, `search.md`, `search2.html`,
`user/privacy.md`) that need data-endpoint rewrites — follow-up work,
not tutorials.

## Known POC simplifications / degradations

Everything below is a *known* residual after the parity audits; items
are deliberate (external data/credentials, build-environment limits)
rather than unimplemented features. Where a fallback exists it matches
upstream behaviour when the data is absent.

- **Ratings, feedback responses, exact supported-servers and LD tool
  mentions are data-generated.** Star ratings, feedback
  histograms/recent responses, the Known/Possibly-Working server
  dropdown and `bio.tools` LD mentions render from
  `metadata/feedback2.yaml` (public Google-Sheet export via
  `bin/prepare_feedback.rb`), `metadata/public-server-tools.json`
  (`bin/supported-fetch.py`) and `metadata/tool-meta.json` — all
  fetched by guarded steps in the alpha CI (and runnable locally the
  same way). Plain checkouts without them fall back to no ratings /
  the flat server list, matching upstream behaviour when absent.
- **RO-Crate `graph.png`** is not emitted (no Graphviz in the build
  environment); crate metadata is. Extensionless TRS URLs need a
  `.json` fallback on static hosts (the `.json` form always works).
  Webfinger files are emitted but 404 under GitHub-Pages-style hosting
  — same as upstream.
- **Notebook markdown cells** hold expanded markdown source (the old
  site embedded kramdown HTML); code cells are byte-identical. Course
  notebooks hide solutions, where upstream shipped an identical pair.
- **Figure-N** covers standalone captioned images only (~30
  inline/table corpus cases stay plain markdown, narrower than Ruby).
- **`api/gtn.bib`** matches upstream serialization on 1812/1818
  entries; 6 entries in 3 duplicate-key groups differ only by succ-key
  assignment. `api/configuration.json` lacks 7 Jekyll-runtime-state
  keys; `api/metrics` join-age histogram is off by one (one
  unparseable `joined` date). Entry order follows the sorted walk vs
  upstream readdir order.
- **Contributor profile counts** trail production by branch drift
  (newer translations/reviewer snapshot upstream); chart/Plausible
  embeds and badge-styled card counts on profiles are not reproduced.
- **Dev-mode generated pages** (recordings/workflow/watch) are
  lightweight renderers sharing URLs/anchors; production builds emit
  the full pages.
- **Link-inventory residuals are authored-dead.** The final
  full-corpus inventory (647k links) leaves broken targets that are
  also broken or stale upstream: tutorials deleted from the repo but
  still served by the stale production build, links to pages whose
  sources no longer exist, citation anchors missing on old split
  pages, the intentional fake testpage link. (Renamed-page
  `redirect_from` stubs *are* emitted, matching upstream.) Counts
  match repo truth rather than stale production.
- Draft slides decks with empty authored bodies render as title +
  thank-you only (as authored).
- Built-in local search index is large (13.8 MB production chunk;
  ~118 MB uncompressed in dev): first search on a cold client is
  slow, especially through the tunnel. Works offline/locally;
  a hosted search provider would be the production upgrade path.
  (`api/search.json` Lunr export is also emitted for external use.)
- A handful of pages have duplicate frontmatter keys upstream; the
  transform dedupes (last-wins, like Jekyll) so they render, but the
  search indexer still skips ~8 of them.
- Missing images in sparse checkouts: dev/subset builds stub them
  (including `GTN_ONLY_TOPIC` builds); full production builds stay
  strict and fail loudly.
- Shiki warns on a few unloaded languages (snakemake etc.) — cosmetic.
- VitePress pinned to `2.0.0-alpha.21` (the version the official docs
  recommend; stable 1.6.4 is over a year old). All GTN logic lives in
  our plugin/components over plain Markdown, so upgrading — or exiting
  to Starlight — stays cheap. See RESEARCH.md for the full comparison.

## Sparse checkouts & subset builds

**Contributor-friendly walkthrough:** [SPARSE.md](SPARSE.md) —
partial clone + sparse checkout of just your topic, local
preview, PR back. No full download, no GitHub web editor needed.

Two levels, both verified on this machine:

**Subset build in a full clone** (fastest to reason about):

```bash
GTN_ONLY_TOPIC=introduction bunx vitepress build .   # ~22-26 s
```

**Sparse worktree** (only your topic's files on disk; verified
end-to-end: 83 MB tree without `assets/images`, subset build 26 s,
1,090 pages for introduction + all FAQs):

```bash
# poc/modern-site is currently a LOCAL branch (not pushed), so use a
# linked worktree of this repo rather than a fresh clone:
git worktree add --no-checkout --detach ../gtn-sparse poc/modern-site
cd ../gtn-sparse
git sparse-checkout set topics/introduction faqs shared _includes \
  _layouts metadata assets/css assets/js assets/fonts .vitepress
git checkout
bun install
GTN_ONLY_TOPIC=introduction bunx vitepress build .
```

Notes:
- `.vitepress` and `metadata` are REQUIRED in the pattern list
  (RESEARCH.md §3 originally missed both — corrected there).
- `assets/images` is optional: missing images degrade to broken
  `<img>` refs instead of failing the build (transform guard);
  include it only if you need the pictures.
- Once the POC branch is pushed, the same recipe works from a fresh
  `git clone --filter=blob:none --no-checkout --sparse -b poc/modern-site …`.
- Clean up with `git worktree remove --force ../gtn-sparse`.

## Publishing the alpha preview (GitHub Pages)

Live at <https://paperbenni-bot.github.io/training-material/>
(repo: `paperbenni-bot/training-material`, created by the
paperbenni-bot account; the repo name must be `training-material`
so the project-Pages URL matches the `/training-material/` base).

Development happens in this checkout on `poc/modern-site`. The bot
repo is published from a local `publish` branch **in this same
repo** (no separate publish clone): `publish` continues the bot
repo's snapshot lineage (no upstream history) and its tree differs
from `poc/modern-site` only by the Pages deploy workflow, the
README alpha notice, and snapshot exclusions (e.g. `Gemfile`,
`api/**`). The remote is named `paperbenni-bot`.

To publish new `poc/modern-site` commits, apply them onto the
local `publish` branch with a temporary index (no checkout switch,
no second clone), then push:

```bash
gh api user --jq .login   # must print: paperbenni-bot
git fetch paperbenni-bot main
export GIT_INDEX_FILE=$(mktemp)
git read-tree publish
git diff <last-published-poc-sha>..poc/modern-site | git apply --cached
tree=$(git write-tree)
commit=$(GIT_AUTHOR_NAME="paperbenni-bot" \
  GIT_AUTHOR_EMAIL="paperbenni-bot@gmx.de" \
  GIT_COMMITTER_NAME="paperbenni-bot" \
  GIT_COMMITTER_EMAIL="paperbenni-bot@gmx.de" \
  git commit-tree "$tree" -p publish \
  -m "alpha: publish poc/modern-site @<short-sha>")
git update-ref refs/heads/publish "$commit"
git push paperbenni-bot publish:main
unset GIT_INDEX_FILE
```

(The originally-created `/tmp/gtn-publish` clone is retired; the
snapshot lineage lives on as the local `publish` branch.)

CI notes: `bun install --frozen-lockfile --ignore-scripts` (the
transitive `canvas` native build fails on GitHub runners and is
unused by this build), then `bun run build` (strict mode: missing
`assets/` files fail the build) and Pages artifact deployment.
Pages must be enabled once with `build_type=workflow` via the API.

## Run it

```bash
bun install
bun run dev                 # http://127.0.0.1:5173/training-material/
bun run build               # full production build (~3m04s here)
bun run test                # transform-plugin unit tests (21 tests)
bun run build:topic         # GTN_ONLY_TOPIC=sequence-analysis build
bunx opentunnel route add 5173   # expose the dev server publicly
```
