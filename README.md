<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./icons/logo-pa.png" />
  <img src="./icons/icon-128.png" width="88" alt="Plot Armor logo" />
</picture>

# Plot Armor

A Chrome extension that blurs spoilers as you browse,<br />including posts that never name the show.

<sub>Manifest V3 &nbsp;·&nbsp; vanilla JavaScript &nbsp;·&nbsp; TMDB API</sub>

[Demo](#demo) &nbsp;·&nbsp; [How it works](#how-it-works) &nbsp;·&nbsp; [Install](#install) &nbsp;·&nbsp; [Usage](#usage) &nbsp;·&nbsp; [Developer guide](docs/DEVELOPER.md)

</div>

<br />

<div align="center">
  <img src="./docs/demo.gif" width="640" alt="A feed with two Titanic spoilers hidden and one harmless post left alone. A click shows the first hidden post." />
  <br />
  <sub>With a <em>Titanic</em> shield on. The third post never names the film. Click a hidden post to show it.</sub>
</div>

<br />

Keyword blockers only catch posts that name the show. Most spoilers name a character or describe a scene instead.

Plot Armor builds a story graph for each title you shield, covering its characters, deaths, twists and outcomes. Text you scroll past is checked against that graph by local rules first. Whatever the rules can't settle goes to an LLM classifier.

## Features

- Add any film or series from a TMDB search, and pause or resume each shield separately.
- Catches spoilers that mention a character or plot event without the title.
- Local rules settle the obvious cases, such as casting news, box office talk or a named character's death, without an API call.
- A twist from one title is not blurred under a shield for another title in the same franchise.
- Each hidden post says which title it would spoil, and is shown on its own with a click.
- Works on Reddit posts and comments, X timelines, YouTube videos and comments. Wikipedia and article-style pages are optional.
- Report mistakes both ways: **Not a spoiler?** on posts you reveal, and **This was a spoiler** on posts that got through.

## Demo

<div align="center">
  <img src="./docs/popup.png" width="340" alt="Popup with three shielded titles, one paused" />
  &nbsp;&nbsp;
  <img src="./docs/add-title.gif" width="340" alt="Typing Titanic in the popup and picking it from the results" />
  <br />
  <sub>The shield list with one title paused, and adding a title.</sub>
</div>

<br />

<div align="center">
  <img src="./docs/report-missed.png" width="560" alt="The this was a spoiler button beside a post's Share button" />
  <br />
  <sub>Point at any post for a shield icon. Click it if the post spoiled something.</sub>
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
3. Open the popup, click the settings icon in its top right corner, and add an [OpenAI API key](https://platform.openai.com/api-keys) and a [TMDB Read Access Token](https://www.themoviedb.org/settings/api).

<details>
<summary>Legacy <code>.env</code> setup</summary>
<br />

Copy [`.env.example`](.env.example) to `.env` (gitignored) to supply the OpenAI key, TMDB token and report server settings from a file. Keys saved on the settings page take priority. To collect reports in your own Supabase project, see [supabase/README.md](supabase/README.md).

</details>

## Usage

1. Open the popup, type a title and pick it from the results.
2. Use the switch to pause or resume a title, or use **Enable all** and **Pause all**.
3. Browse as usual and click a hidden post to show it.
4. If it was hidden by mistake, click **Not a spoiler?** beside the post's own buttons.
5. If a spoiler got through, point at the post and click its shield icon. Click again to undo.

The settings page holds your keys, lets you choose which sites it works on, lists your reports and shows how many posts needed the AI.

<div align="center">
  <img src="./docs/settings.png" width="760" alt="Settings page with keys, site switches, reports and activity" />
  <br />
  <sub>The settings page (sample reports and numbers).</sub>
</div>

## Development

There is no build step. The extension is plain JavaScript loaded unpacked.

```bash
node tests/run-fixtures-cli.js
node --test tests/protection.test.js
```

The first runs the fixture suite against the detection engine, the second checks that protection and reports are never silently lost. Both run in Node, with no browser and no API calls. Add `--live` to the first to include the cases that need the LLM classifier.

## Known limits

- Titles can only be added from TMDB suggestions. There are no manual keyword lists.
- You need your own OpenAI key and TMDB token.
- Only text is checked. A thumbnail is hidden when its video title is a spoiler, but a spoiler that is only in the picture or video is not detected.
- On YouTube, the desktop site is supported. The mobile site and suggestions inside the player are not.
- A character who appears in several titles of a franchise can still cause a blur under the wrong one.
- Changing the shield list re-scans the page, which can make existing blurs flash.

## Privacy

When local rules can't decide, a snippet of the page text is sent to OpenAI for classification. API keys are stored in your browser and sent only to the API they belong to. Reports are saved in your browser, and copied to a report server only if you configure one in `.env`. That copy leaves out the part of the page address that can hold private details. Websites cannot read your keys, reports or title list from the extension.

Plot Armor works on Reddit, X and YouTube, and each has its own switch in settings. Other sites are off until you turn them on there and Chrome asks you to allow it, and only secure (https) pages are covered. A site that is off is not read at all.

<div align="center">
  <br />
  <sub>Title data and posters come from <a href="https://www.themoviedb.org/">TMDB</a>. This product uses the TMDB API but is not endorsed or certified by TMDB. Plot Armor is an independent project, not affiliated with or endorsed by OpenAI.</sub>
</div>
