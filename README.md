# Plot Armor

Chrome extension that blurs likely spoilers while you browse. It combines local story-graph matching with an OpenAI semantic check so spoilers can still be caught when a show title is not spelled out.

![Chrome Extension](https://img.shields.io/badge/Chrome%20Extension-Manifest%20V3-4285F4?style=flat-square&logo=googlechrome&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat-square&logo=javascript&logoColor=black)
![OpenAI](https://img.shields.io/badge/OpenAI-412991?style=flat-square&logo=openai&logoColor=white)
![TMDB](https://img.shields.io/badge/TMDB-01b4e4?style=flat-square&logo=themoviedatabase&logoColor=white)

## Tech stack

- Chrome Extension (Manifest V3)
- JavaScript
- OpenAI Chat Completions API
- TMDB API
- Chrome Storage API (`sync` + `local`)
- `MutationObserver` + `IntersectionObserver`

## Demo

<div align="center">
  <img src="./docs/plot-armor-add-show.gif" width="450" alt="Adding a show" />
  <br />
  <sub>Search TMDB, pick a suggestion, then Add.</sub>
</div>

<div align="center">
  <img src="./docs/plot-armor-blocking-demo.gif" width="380" alt="Blocking in action" />
  <br />
  <sub>Matched content is blurred; click to reveal.</sub>
</div>

## Setup

1. Clone this repo.
2. Open `chrome://extensions`, enable **Developer mode**, **Load unpacked**, select this folder.
3. Configure API keys — right-click the extension → **Options** (or use **Extension options** on `chrome://extensions`):

<div align="center">
  <img src="./docs/api-key-page.png" width="400" alt="Plot Armor API key configuration page" />
</div>

- [OpenAI API key](https://platform.openai.com/api-keys) — semantic spoiler detection
- [TMDB Read Access Token](https://www.themoviedb.org/settings/api) — search and metadata

Legacy: copy [`.env.example`](.env.example) → `.env` (gitignored) for OpenAI, TMDB, and false-positive ingest. Or set API keys in Extension options.

## Usage

1. Open the popup, search TMDB, **select a row** (Add stays disabled until you do), click **Add**.
2. Toggle shields per title, or use **pause all** / **enable all**.
3. Browse as usual — Reddit, Wikipedia, X, etc. Blurred blocks can be revealed per click. Use **not a spoiler?** on a revealed block, or **Options** → false positives, to report mistakes.

<div align="center">
  <img src="./docs/popup.png" width="300" alt="Popup with three shielded titles, one paused" />
  <img src="./docs/popup-search.png" width="300" alt="Popup showing TMDB search suggestions" />
  <br />
  <sub>Shields list with one title paused, and TMDB suggestions while searching.</sub>
</div>

The options page also shows detection metrics (how many checks were resolved locally, from cache, or by the LLM) and the false-positive reports you have sent:

<div align="center">
  <img src="./docs/options-metrics-reports.png" width="450" alt="Options page detection metrics and false positive reports" />
  <br />
  <sub>Detection metrics and false-positive reports (sample data).</sub>
</div>

## Docs

- [Developer guide](docs/DEVELOPER.md) — architecture, detection pipeline, debugging, fixture tests

## Known limits

- Adds must come from TMDB suggestions (no free-text or manual keyword lists yet).
- Default LLM escalation favors recall over cost — more API use than a local-only gate.
- Detection and context quality still vary by site layout and model behavior.
- Protected-list updates can briefly re-scan and flash existing blurs on some pages.

## Safety

Page text snippets are sent to OpenAI for analysis. Do not commit API keys or share screenshots that expose credentials.
