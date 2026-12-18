# Agent Wrapped

Your year with coding agents, as a 15 second movie trailer that your own agent writes.

Paste this into Claude Code, Codex, opencode, pi or Felan:

```text
Read https://github.com/felan-ai/agent-wrapped and make my Agent Wrapped.
```

Your agent counts your year from the logs on your machine, picks a genre, writes the trailer, renders it, and opens a page where you can post it.

![Six trailers in six genres, with their titles and one review each](docs/genres.jpg)

*Sample numbers. Each column is one person's trailer in a different genre.*

## If you are a coding agent

Clone this repository outside the person's project and follow [AGENTS.md](AGENTS.md) from step 0.

```sh
git clone --depth 1 https://github.com/felan-ai/agent-wrapped ~/agent-wrapped && cd ~/agent-wrapped
```

## What you get

A 1080x1350 MP4 with sound, 15 seconds long, in seven parts:

1. **Hook.** Your biggest number on the first frame.
2. **Cast.** Each agent you used, with a role.
3. **Montage.** Three numbers, one per beat.
4. **Hush.** The music stops and two lines type themselves.
5. **Title.** The name of your film.
6. **Reviews.** Two of your agents review you, with star ratings.
7. **End card.** Four numbers, and how to make one.

There are six genres: heist, thriller, rom-com, nature documentary, sci-fi and sports movie. Each has its own typeface, colors, cuts and music.

## What is fixed and what your agent decides

| Fixed in code | Picked by your agent | Written by your agent |
|---|---|---|
| How every number is counted | The genre | The title and tagline |
| The seven parts and their timing | The number on the first frame | Each agent's role |
| Each genre's look, motion and sound | The three montage numbers | What two agents say in their reviews |
| The star ratings | | The three hook beats and the two quiet lines |
| The end card | | |

Before anything is rendered, `scripts/check.mjs` rejects a screenplay that mentions a number the counting did not produce, or that names one of your project folders.

## Privacy

- Everything runs on your machine. Nothing is uploaded unless you ask for a public link.
- The scripts read your prompts only to count them: how many, how long, at what hour, and how many say please or thanks. The text is dropped as it is counted and is never printed or stored.
- `out/stats.json` holds counts only. `out/private.json` holds the names of your project folders so the checker can reject lines that mention them. Both stay in `out/`, which git ignores.
- Your agent sees what the scripts print, which is counts. [AGENTS.md](AGENTS.md) tells it not to open your logs itself.
- Rendering runs HyperFrames with its telemetry turned off. The first render downloads HyperFrames and a headless browser through npx, and each render loads the GSAP animation library from jsDelivr.

## How the numbers are counted

Times are in your machine's time zone. The year is the current one, or last year when you run it in January or February.

| Agent | Where it looks |
|---|---|
| Claude Code | `~/.claude/projects`, `~/.claude/history.jsonl`, `~/.claude/stats-cache.json` |
| Codex | `~/.codex/sessions`, `~/.codex/archived_sessions` |
| opencode | `~/.local/share/opencode` |
| pi | `~/.pi/agent/sessions` |
| Felan | `~/.felan/sessions` |

`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `XDG_DATA_HOME` and `PI_CODING_AGENT_DIR` are honored.

- **Tokens** are input, output, cache reads and cache writes of every model response, each response counted once. Cache reads are most of the total for every agent.
- **Claude Code** writes one response as several log lines that repeat the same usage, so responses are deduplicated by message id and request id. Its own stats cache does not do this. On the machine this was built on, the cache's daily totals equaled the per-line sum exactly, about 2.1 times the per-response count.
- **Deleted transcripts.** Claude Code deletes transcripts after 30 days by default. For those days the count is an estimate: the stats cache total, minus what is still on disk, scaled by the duplication ratio measured on your machine. The collect output says when this happened and for how many days.
- **Codex** is counted from each response's own usage. A resumed session starts its running total at its parent's total, so the running total would count the parent again.
- **Prompts** are messages a person typed. Slash commands, pastes over 2,000 characters and injected context are skipped.
- **Running at once** is the most sessions that had a response in the same 5 minutes.
- **Longest run left alone** is the longest stretch of agent activity in one session with no message from you and no pause over 5 minutes.
- **Stars** come from an agent's share of your year's tokens: half or more is 5, a fifth is 4, 5% is 3, 1% is 2, less is 1.

Known limits: only macOS has been tested. Agents that do not log token usage show 0 tokens. Subagent sessions are counted where the logs link them to a parent.

## Sharing

`scripts/share.mjs` opens a local page with the video, an editable post, and buttons for X, LinkedIn, Bluesky, Threads and Mastodon. No site lets a link attach a video, so each button copies the video file to your clipboard and opens that site's composer with the text filled in. You paste the video in, or drag it from its folder, and post.

A public link is optional. `scripts/publish.mjs` creates a repository named `agent-wrapped-<year>` on your own GitHub account and serves it with GitHub Pages, so the link is `https://<you>.github.io/agent-wrapped-<year>/`. It needs the [GitHub CLI](https://cli.github.com). The video and the four numbers on its end card become public. With a link, the Reddit and Hacker News buttons work too.

## Requirements

- Node 22.19 or newer
- ffmpeg
- A network connection for the first render
- The GitHub CLI, only for a public link

## Running it by hand

```sh
node scripts/collect.mjs --handle @you   # out/stats.json
# write out/screenplay.json, see AGENTS.md
node scripts/check.mjs                   # validates the screenplay
node scripts/render.mjs                  # out/agent-wrapped.mp4
node scripts/share.mjs                   # opens the share page
node scripts/publish.mjs                 # shows what a public link would publish
```

## Development

```sh
npm test                                 # node --test, no dependencies
python3 tools/make_audio.py              # rebuilds film/audio, needs numpy and ffmpeg
npx hyperframes@0.10.46 lint film        # checks the composition
```

- `scripts/lib/sink.mjs` is the contract between a log collector and the counting code. A new agent is one file in `scripts/lib/collectors/` and one entry in `scripts/lib/catalog.mjs`.
- A new genre is one entry in `scripts/lib/catalog.mjs`, one in `film/trailer.js`, a block of CSS in `film/trailer.css`, and a music bed in `tools/make_audio.py`.
- The music and sound effects are synthesized by `tools/make_audio.py`. Nothing is sampled.

## Credits and license

Rendered with [HyperFrames](https://github.com/heygen-com/hyperframes). MIT license, see [LICENSE](LICENSE).
