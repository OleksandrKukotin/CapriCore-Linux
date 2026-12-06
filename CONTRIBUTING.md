# Contributing

CapriCore-Linux is public. You can read the source, download releases and fork
[OleksandrKukotin/CapriCore-Linux](https://github.com/OleksandrKukotin/CapriCore-Linux) without an
invitation. A GitHub account is needed to submit an issue or pull
request, but not to install Capri or check for updates.

## Propose a change

1. Search existing issues and pull requests for the problem. Report security
   vulnerabilities through the [private security channel](SECURITY.md).
2. Fork this repository to your account, clone your fork and create a branch for
   the change. Keep unrelated fixes in separate pull requests.
3. Make the change and run the relevant checks below. Use synthetic fixtures
   rather than personal conversations, credentials or recordings.
4. Push your branch to your fork and open a pull request targeting
   **OleksandrKukotin/CapriCore-Linux → main**. Explain the original problem, resulting
   behavior, reproduction steps and validation results.

`main` is protected: changes go through pull requests, the required `windows`
check must pass against an up-to-date branch, and review conversations must be
resolved. Force pushes and deletion of `main` are blocked. Do not request an
administrative bypass to merge a failing change. Maintainers review and merge
contributions; opening a pull request does not grant direct write access.

## Repository layout

| Folder          | Holds                                                                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/`         | The Electron desktop app (`desktop`), the Wayland layer-shell overlay (`overlay`) and data both share (`shared`).                               |
| `packages/`     | Node libraries: `runtime` (host APIs and the CLI), `installer` (speech and voice downloads), `core`, `skills` and `skill-sdk`.                  |
| `plugins/`      | OpenClaw plugins (`filesystem`, `calculator`, `perception`, `companion-tools`) and the pinned OpenClaw fixes (`openclaw-compat`).               |
| `integrations/` | The Python speech, recognition, voice training and routing services, imported as `integrations.<package>`, with the Node code that starts them. |
| `config/`       | Settings and shipped data. See below.                                                                                                           |
| `tests/`        | Tests, in folders that match the source: `desktop/<domain>`, `runtime`, `installer`, `skills`, `plugins`, `integrations`, `tools` and `python`. |
| `tools/`        | Developer scripts: checks, setup, release, verification and localization.                                                                       |
| `docs/`         | Guides, release notes, the Windows heritage notes and audits.                                                                                   |

**`config/`.** The top level holds only settings that the app reads by a fixed
path and that a user may override with a `*.local.json` file beside them
(`core.json`, `companion-voice.json`, `voice-training.json`), plus
`release.json`, which names the running version. Everything else is shipped
data, in a subfolder by subject: `models`, `voice`, `asr`, `router`, `locales`,
`content` (lore, portraits, credits, links), `locks` (Python lock files,
constraints and dependency pins), `licenses` and `workspace` (the default
persona files).

**Desktop domains.** Desktop code and its tests are grouped by domain: `app`
(windows, startup, platform), `avatar`, `call`, `conversation`, `initiative`,
`memory`, `models`, `screen`, `settings`, `voice` and `web`. Main-process
modules live in `apps/desktop/main/<domain>/` (there is no `settings` folder
there: settings UI is renderer code); `apps/desktop/` itself keeps only the
entry points (`main.mjs`, `crash-reporter.mjs`, the preloads), `diagnostics`,
`renderer` and the locales. A main-process module that the renderer also
imports is listed by its path in `main/app/resources.mjs`, and the renderer
imports it by relative path (`../../main/<domain>/<name>.mjs` from a renderer
folder). Renderer code lives in
`apps/desktop/renderer/`: the HTML pages stay at its top level, because their
`capri://desktop/<page>.html` URLs identify windows to the main process; each
page's own scripts and styles are in `windows/<page>/`, and the rest is in
`settings` (Settings panels), `avatar`, `voice`, `effects` and `shared`.
A renderer file is served at its path under `renderer/` and must be listed in
`main/app/resources.mjs`. Put a new module or test in the
folder of the domain it covers. `npm test` finds `*.test.mjs` files in every
folder under `tests/`; Python tests run as `python -m unittest tests.python.<name>_test`.

## Development and validation

Use Windows x64 for desktop and native checks, the Node version in
[.node-version](.node-version), and Python 3.11 for Python checks. Install the
locked dependencies from the repository root:

```powershell
npm ci
npm run check -- --require-python
npm test
npm run format:check
npm run release:check
```

The [CI workflow](.github/workflows/ci.yml) lists the additional Python, installer,
speech and interface checks. Run checks appropriate to the affected component
and report anything you could not run. GPU, physical audio and live-model
qualification are separate from fixture tests: state the exact Windows version,
hardware, model, backend and installed speech packs when claiming such coverage.

For cross-module code navigation, Graphify is available as an optional local CLI.
It uses the Windows Python launcher (`py`) and stores its environment and index
under `.runtime/graphify`. It indexes tracked working copies of source files
from the application, packages, plugins, integrations, scripts, tools and tests. Stage new
source files before indexing them, and rebuild after changes. Code extraction
runs locally with model backends and query logging disabled. Check inferred
connections against the source before editing.

```powershell
npm run dev:graphify -- install
npm run dev:graphify -- build
npm run dev:graphify -- html
npm run dev:graphify -- query "Local language model startup and shutdown"
npm run dev:graphify -- path "ModelService" "ModelDeviceService"
```

Open the path printed by `html` in a browser. Group names come from their most
represented source file and a connected symbol, without using a model.

Keep host APIs in `packages/runtime`, presentation in `apps/desktop/renderer`,
and platform/model work behind adapters. Preserve cancellation, bounded queues,
explicit permissions and CPU/text fallback. Add meaningful regressions at failure
boundaries. Dependency updates require pinned compatibility review; do not replace
an upstream bundle without checking its integration. Locale changes belong in
editable catalogs and the glossary; rebuild the generated bundle with
`npm run build:locales`.

Do not commit runtime state, diagnostic archives, personal paths, tokens, chat
history, memory, recordings or private model weights. Never use a contributor's
real chats or accounts as an automated fixture. Keep discussion respectful and
describe any data/configuration migration or remaining limitation in the pull
request.

## CapriCore skills

Keep feature contracts in `packages/skills/src` and shared protocol types in
`packages/skill-sdk`. A built-in skill declares its ID, API version, command
input/output validators, allowed origins and required ports. Register it through
`CapriCore.register(definition, ports)` from a trusted host adapter. Supply only
the ports it declares. Use `core.dispatch` for safe result envelopes and
`core.call` for compatibility adapters that need the original result and error
shape. Use the operation signal for all cancellable work.

Keep device acquisition, exact-frame consent, credentials and raw PCM or frame
streams in their host adapters. Route Settings and toolbar actions through the
same registered command and preserve the existing preload, protocol and locale
boundaries. User tools continue to run through the existing isolated execution
path.

## Licensing

Project-owned contributions are **GPL-3.0-only**. Include only code and assets you
have authority to contribute, with appropriate provenance and notices. Optional
voice, character and model packs retain their separate terms; see
[licensing](docs/licensing.md) and [third-party notices](THIRD_PARTY_NOTICES.md).
