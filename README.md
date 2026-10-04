<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./icons/logo-pa.png" />
  <img src="./icons/icon-128.png" width="88" alt="Plot Armor logo" />
</picture>

# Plot Armor

A Chrome extension that blurs spoilers as you browse,<br />including posts that never name the show.

<sub>Manifest V3 &nbsp;·&nbsp; vanilla JavaScript &nbsp;·&nbsp; OpenAI API &nbsp;·&nbsp; TMDB API</sub>

[Demo](#demo) &nbsp;·&nbsp; [How it works](#how-it-works) &nbsp;·&nbsp; [Install](#install) &nbsp;·&nbsp; [Usage](#usage) &nbsp;·&nbsp; [Developer guide](docs/DEVELOPER.md)

</div>

<br />

<div align="center">
  <img src="./docs/plot-armor-blocking-demo.gif" width="420" alt="A spoiler being blurred on a page, then revealed with a click" />
  <br />
  <sub>Matched content is blurred. Click to reveal it.</sub>
</div>

<br />

Keyword blockers only catch posts that name the show. Most spoilers name a character or describe a scene instead.

Plot Armor builds a story graph for each title you shield, covering its characters, deaths, twists and outcomes. Text you scroll past is checked against that graph by local rules first. Whatever the rules can't settle goes to an LLM classifier.

## Features

- Add any film or series from a TMDB search, and pause or resume each shield separately.
- Catches spoilers that mention a character or plot event without the title.
- Local rules settle the obvious cases, such as casting news, box office talk or a named character's death, without an API call.
- A twist from one title is not blurred under a shield for another title in the same franchise.
- Each blurred block is revealed on its own with a click.
- Works on Reddit posts and comments, X timelines, Wikipedia and article-style pages.
- A "not a spoiler?" button on revealed blocks reports wrong blurs. The options page lists your reports and shows detection metrics.

## Demo

<table>
  <tr>
    <td align="center" width="50%">
      <img src="./docs/popup.png" width="300" alt="Popup with three shielded titles, one paused" />
      <br />
      <sub>The shield list, with one title paused.</sub>
    </td>
    <td align="center" width="50%">
      <img src="./docs/popup-search.png" width="300" alt="Popup showing TMDB search suggestions" />
      <br />
      <sub>TMDB suggestions while searching.</sub>
    </td>
  </tr>
</table>

<div align="center">
  <img src="./docs/plot-armor-add-show.gif" width="360" alt="Searching TMDB and adding a show" />
  <br />
  <sub>Adding a title.</sub>
</div>

## How it works

```mermaid
flowchart LR
    A[Text on the page] --> B{Local rules}
    B -- safe --> C[Leave visible]
    B -- spoiler --> D[Blur]
    B -- unsure --> E{Cached verdict?}
    E -- yes --> F[Reuse it]
    E -- no --> G[LLM classifier]
    G -- spoiler for this title --> D
    G -- not a spoiler --> C
```

1. When you add a title, the extension fetches cast and episode data from TMDB and episode summaries from Wikipedia, then asks the model for a story graph.
2. Each block of text on the page is matched against the graph. Patterns that are unambiguous decide the result immediately.
3. Undecided text goes to an OpenAI classifier. It has to name the title an event belongs to before it can flag it.
4. Verdicts are cached locally, so the same post is only classified once.

The [developer guide](docs/DEVELOPER.md) covers the full pipeline, the rule list and debugging.

## Install

1. Clone this repo.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and select the folder.
3. Open the extension's **Options** page and add an [OpenAI API key](https://platform.openai.com/api-keys) and a [TMDB Read Access Token](https://www.themoviedb.org/settings/api).

<div align="center">
  <img src="./docs/api-key-page.png" width="420" alt="Options page with fields for the OpenAI key and TMDB token" />
</div>

<details>
<summary>Legacy <code>.env</code> setup</summary>
<br />

Copy [`.env.example`](.env.example) to `.env` (gitignored) to supply the OpenAI key, TMDB token and false-positive ingest settings from a file. Keys saved on the options page take priority.

</details>

## Usage

1. Open the popup and search for a title. Select a row from the suggestions, then click **Add**. The button stays disabled until a row is selected.
2. Toggle shields per title, or use **pause all** and **enable all**.
3. Browse as usual and click a blurred block to reveal it.
4. If a block was blurred by mistake, click **not a spoiler?** on it after revealing.

The options page shows how many checks were resolved by local rules, by the cache and by the LLM.

<div align="center">
  <img src="./docs/options-metrics.png" width="450" alt="Options page detection metrics panel" />
  <br />
  <sub>Detection metrics (sample numbers).</sub>
</div>

## Development

There is no build step. The extension is plain JavaScript loaded unpacked.

```bash
node tests/run-fixtures-cli.js
```

This runs the fixture suite against the detection engine in a Node sandbox, with no browser and no API calls. Add `--live` to include the cases that need the LLM classifier.

## Known limits

- Titles can only be added from TMDB suggestions. There are no manual keyword lists.
- You need your own OpenAI key and TMDB token.
- Only text is checked. Spoilers in images, thumbnails and video are not detected.
- A character who appears in several titles of a franchise can still cause a blur under the wrong one.
- Changing the shield list re-scans the page, which can make existing blurs flash.

## Privacy

When local rules can't decide, a snippet of the page text is sent to OpenAI for classification. API keys are stored in your browser and sent only to the API they belong to. False-positive reports leave your browser only if an ingest endpoint is configured.

<div align="center">
  <br />
  <sub>Title data and posters come from <a href="https://www.themoviedb.org/">TMDB</a>. This product uses the TMDB API but is not endorsed or certified by TMDB.</sub>
</div>
