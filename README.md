> **Alpha preview — VitePress migration prototype**
>
> This repository is a snapshot of the Galaxy Training Network
> training-materials content (same files, same `/training-material/`
> URLs) built with [VitePress](https://vitepress.dev/) + Bun instead
> of Jekyll, published by paperbenni-bot as an alpha preview:
> <https://paperbenni-bot.github.io/training-material/>
>
> The authoritative site remains <https://training.galaxyproject.org/>.
> Migration notes, research and results live in `modernization/`.
> Upstream content files (`topics/`, `news/`, `events/`,
> `learning-pathways/`) are unmodified; all adaptation happens in
> `.vitepress/` at build time.

<img src="./shared/images/GTNLogo1000.png" alt="GTN logo, a star on a coloured circle with the text Galaxy Training Network at an upward angle." width="400"  align="right" />

# Galaxy Training Material 
[![Deploy Website](https://github.com/galaxyproject/training-material/actions/workflows/deploy.yml/badge.svg)](https://github.com/galaxyproject/training-material/actions/workflows/deploy.yml) [![Matrix](https://img.shields.io/matrix/gtn:matrix.org)](https://matrix.to/#/#Galaxy-Training-Network_Lobby:gitter.im)


This repository collects tutorials, slides, and exercises developed and maintained by the Galaxy community.

## Contributing locally (sparse setup helper)

You do not need to clone the whole (multi-GB) repository to work on one tutorial. Clone only the setup helper, then let it check out just your topic:

```bash
git clone --filter=blob:none --no-checkout --sparse https://github.com/galaxyproject/training-material.git galaxy-training
cd galaxy-training
git sparse-checkout set --no-cone '/contribute.ts' '/package.json' '/bun.lock'
git checkout
bun run contribute.ts
```

The helper lists topics/tutorials without downloading them, expands or shrinks the sparse checkout on demand, can scaffold a new tutorial from the template, and prints the preview command for your selection. See `modernization/SPARSE.md` for details and the manual equivalent. (POC note: until the VitePress branch merges upstream, clone `https://github.com/paperbenni-bot/training-material.git` instead.)

## Usage

The content of the material is developed in Markdown and a templating system ([Jekyll](http://jekyllrb.com/)) is used to format the tutorials and generate a website ([http://training.galaxyproject.org](http://training.galaxyproject.org)).

Do you want to help with this project? Have a question? Please have a look at our [tutorials dedicating to training material development](https://training.galaxyproject.org/training-material/topics/contributing) and our [Contributing FAQs](https://training.galaxyproject.org/training-material/faqs/gtn/#contributors).

New contributors can get started with our [onboarding learning pathway](https://training.galaxyproject.org/training-material/learning-pathways/onboarding-contributing.html).

If you want to build the GTN website yourself, for example to preview your tutorial, please have a look at one of the following tutorials:
- [Running the GTN website online using GitHub CodeSpaces](https://training.galaxyproject.org/training-material/topics/contributing/tutorials/running-codespaces/tutorial.html) (online, no installation required)
- [Running the GTN website locally using the command line](https://training.galaxyproject.org/training-material/topics/contributing/tutorials/running-jekyll/tutorial.html) (on your own machine)

## License

The content of the tutorials and website are licensed under the [Creative Commons Attribution 4.0 International License](https://creativecommons.org/licenses/by/4.0).

The code behind the infrastructure is licensed under the [MIT License](LICENSE.md)

## Acknowledgment and Funding

We would like to thank all contributors, especially those mentioned in the [Contributors list](https://training.galaxyproject.org/training-material/hall-of-fame), the Galaxy community for their constant support, and our funding partners listed in [the GTN](https://training.galaxyproject.org/#acknowledgment-and-funding)

The Galaxy Training Material is an approved de.NBI service. Please help us improve by taking our [short user survey](https://www.surveymonkey.de/r/denbi-service?sc=rbc&tool=gtn).
