# Contributing to RealTerra Sandbox

Thanks for your interest. Bug reports, fixes and small focused features are welcome. RealTerra is a research concept demo, so please open an issue to discuss larger changes before writing them.

## Run it locally

The web app is plain HTML, CSS and ES modules with no build step. You need Python 3 (or any static file server) and a modern browser with WebGL 2.

```bash
git clone https://github.com/Albinlk/LandscapeBuilder.git
cd LandscapeBuilder
python serve.py 5173
```

Open http://localhost:5173. `serve.py` turns off browser caching so edited modules always reload. ES modules do not load from `file://`.

Docker (nginx, serves three.js from the image):

```bash
docker build -t realterra .
docker run --rm -p 8080:80 realterra
```

The Godot desktop tool has its own steps in [godot/README.md](godot/README.md). Its headless checks run with `godot --headless --path godot -s tools/run_tests.gd`.

No API keys are needed. The optional photoreal view asks for a Google Maps Platform key in the app at runtime; never commit one.

## Branches and pull requests

1. Fork the repository (or create a branch if you have write access) from `main`.
2. Name the branch after the change, for example `fix-yard-copy` or `transit-penang`.
3. Keep each pull request to one change, and describe what changed and how you checked it (place tested, browser, screenshots for visual changes).
4. Open the pull request against `main` and fill in the template. `main` is published to GitHub Pages, so it must always run.

## Code style

- Match the surrounding code: ES modules, 2-space indent, single quotes, semicolons, `const` by default.
- Keep the no-build-step setup: no bundlers, transpilers or npm dependencies for the web app. Pin any CDN library to an exact version in `index.html` and add it to [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Put user-facing text in `js/i18n.js` in both English and Bahasa Melayu.
- Comments explain why, in plain sentences. Write docs in the same plain, short style as the existing ones and update them when behaviour changes.
- GDScript follows the Godot style guide, with static types.
- Respect the data providers: keep attributions visible, keep to the data.gov.my rate limit (all calls go through `js/datagov.js`), and do not add heavy use of the public OpenStreetMap tile, Nominatim or Overpass servers.

## Licence

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately as described in [SECURITY.md](SECURITY.md).
