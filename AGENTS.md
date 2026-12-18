# Agent Wrapped: instructions for the agent

You are making a 15 second movie trailer about one person's year with coding agents. Scripts in this repo count what happened. You pick a genre and write the lines. HyperFrames renders the video, and a page opens where the person can post it.

Follow the steps in order. Run every command from the root of this repo.

## Rules that always apply

- Use only the numbers in `out/stats.json`. Do not open the person's agent logs yourself, and do not invent or round a number.
- Never put prompt text, file paths, project names, company names or other people's names into the screenplay.
- Nothing leaves this machine unless the person asks for a public link. Never run `node scripts/publish.mjs --yes` without their yes in this conversation.
- Do not edit `out/stats.json` or `out/private.json`. Do not commit or upload anything under `out/`.
- Do not change the person's logs or settings.

## Step 0: set up

Requirements: Node 22.19 or newer, ffmpeg, git, and a network connection for the first render.

```sh
node --version      # must be v22.19.0 or newer
ffmpeg -version     # macOS: brew install ffmpeg. Debian or Ubuntu: sudo apt install ffmpeg. Windows: winget install ffmpeg
```

If you are not inside a clone of this repo yet, clone it outside the person's own project, then work from it:

```sh
git clone --depth 1 https://github.com/felan-ai/agent-wrapped ~/agent-wrapped && cd ~/agent-wrapped
```

If that folder already holds a clone, run `git -C ~/agent-wrapped pull` and use it.

There is nothing to install. The scripts have no dependencies.

## Step 1: tell the person what will happen, and ask one question

Say this in your own words, briefly:

- The scripts read the local logs of Claude Code, Codex, opencode, pi and Felan and keep only counts.
- Nothing is uploaded. A public link is optional and comes later.

Then ask which handle to show in the video. Suggest their GitHub login. "none" is a valid answer. Ask nothing else.

## Step 2: count

```sh
node scripts/collect.mjs --handle @their_handle     # or: --handle none
```

It writes `out/stats.json` and prints three things: a table of agents, a list of facts, and notes. Exit code 2 means it found no logs for the year. Tell the person and stop.

Options: `--year 2026` picks another year. The default is the current year, or last year when run in January or February.

Read the output. Each fact has an id, a display value and a label, for example `peak_hour  7 AM  peak hour`. Ids with a dot belong to one agent, for example `codex.sessions`. `stars` in the agents table is the rating that agent gives the person. It is computed from the agent's share of the year and you cannot change it.

Show the person the agents table and any notes before you go on.

## Step 3: write the screenplay

Create `out/screenplay.json`. The film has seven parts with fixed lengths. You fill them.

```json
{
  "kit": "thriller",
  "why": "A 3 AM peak hour, 9h 12m left alone, and 94% of sessions with permission checks off.",
  "hook": { "fact": "tokens", "words": ["One human.", "Three agents.", "Nobody watching."] },
  "cast": [
    { "agent": "claude", "role": "The night shift" },
    { "agent": "codex", "role": "The second opinion" },
    { "agent": "opencode", "role": "Seen once", "fact": "opencode.sessions" }
  ],
  "montage": ["peak_hour", "longest_solo_run", "night_prompts"],
  "hush": ["9h 12m left alone.", "Nobody checked."],
  "title": "Unattended",
  "tagline": "It kept working. They kept sleeping.",
  "quotes": [
    { "agent": "claude", "text": "I worked 9h 12m alone. Nobody checked." },
    { "agent": "opencode", "text": "Nine sessions. Then silence." }
  ]
}
```

### The fields

| Field | What it is | Limits |
|---|---|---|
| `kit` | The genre. One of the six below. | |
| `why` | One sentence on why this genre fits. Shown on the share page, not in the video. | 10 to 160 characters |
| `hook.fact` | The number on the first frame. The most striking fact you have. | A fact id without a dot |
| `hook.words` | Three short beats that land one per half second. | Exactly 3, each 2 to 18 characters |
| `cast` | Two or three cards, each one agent with a role you invent. May include `"human"` once. | 2 or 3 entries. Role 2 to 22 characters |
| `cast[].fact` | Optional. The stat line under the role. Defaults to tokens and sessions. | One of that agent's own facts |
| `montage` | Three numbers that flash by. | Exactly 3 different fact ids without a dot, none equal to `hook.fact` |
| `hush` | Two quiet lines, typed in silence before the title. | Exactly 2, each 2 to 30 characters |
| `title` | The film's name. One `\|` marks a line break. | Each line 1 to 14 characters, 24 in total |
| `tagline` | The line under the title. | 8 to 64 characters |
| `quotes` | What two agents say about their human, in the first person. | Exactly 2, each 8 to 64 characters, from two different agents when there are two |

With one agent in the stats, the cast is that agent and `"human"`, and both quotes come from that agent. With more than three, cast the ones that make the best story. The most used agent and the least used one are a good pair.

### The genres

| `kit` | Pick it when |
|---|---|
| `heist` | Several agents, many running at once, subagents sent out. A crew pulling a job. |
| `thriller` | Late nights, long runs nobody watched, permission checks off. Something is working in the dark. |
| `romcom` | One agent got almost all the time, or the person kept leaving one agent for another. |
| `documentary` | A steady daily habit: a long streak, regular hours, moderate numbers. The human observed in its habitat. |
| `scifi` | Scale beyond reason: tens of billions of tokens, thousands of sessions or subagents. |
| `sports` | Streaks, marathons and endurance: long sessions, many active days, a late-season surge. |

Pick the genre that the two or three most unusual facts point to. If two fit, pick the one whose title comes to you first.

### How to write it

The premise: the agents made a film about their human, and they review that human at the end.

- Be specific. A line with one of this person's numbers beats a general joke about AI.
- Find the contrast. 10,631 prompts and 6 thank-yous. Five agents and one session with the fifth.
- The title should sound like a real film in that genre. One to four words. A time or a number from the facts often makes it this person's film: "The 7 AM Job" says more than "The Big Job".
- The hook words are three beats with a turn on the third: "One human. Three agents. Nobody watching."
- A quote is the agent speaking, dry and short. Match it to the agent's stars. A one star agent was barely used and knows it. A five star agent did the work and has notes.
- The hush lines are a fact stated plainly, then a second line that changes how the first one reads.
- Tease the habits, never the skill. Nothing about bad code, intelligence, age, health or anything outside the logs.
- No hashtags, no emoji, no profanity.

### Numbers and private words

- Every number you write must be one the stats measured, written the way a fact shows it: `18.5` from "18.5B", `9h 12m`, `7` from "7 AM". "18.5 billion" is fine.
- Number words from two to twenty are checked too. "Nine sessions" needs a fact that is 9.
- A line that names one of the person's project folders is rejected. Rewrite it without the name.

## Step 4: check

```sh
node scripts/check.mjs
```

It prints `Screenplay OK` and a preview, or one line per problem with the field it is in. Fix and run it again until it passes. Exit code 1 means problems in the screenplay. Exit code 2 means a file is missing.

## Step 5: render

```sh
node scripts/render.mjs
```

This writes `out/agent-wrapped.mp4` (15 seconds, 1080x1350, with sound) and `out/poster.jpg`. A render takes about 10 seconds. The first one also downloads HyperFrames and a headless browser, which can take a few minutes. Tell the person that before you start. Exit code 2 means Node is too old or ffmpeg is missing.

## Step 6: open the share page

```sh
node scripts/share.mjs
```

It opens a page in the person's browser with the video and the post buttons, prints the page address and the video path, and returns at once. A small helper keeps running on 127.0.0.1 so the buttons can copy the video file to the clipboard. It stops by itself after an hour.

If your environment cannot start background processes or open a browser, run `node scripts/share.mjs --static --no-open` and give the person the path to `out/share.html`.

## Step 7: report back

Tell the person:

- where the video is, and that the page is open
- the genre, the title, the tagline and the two quotes you wrote
- that each post button fills in the text and copies the video, so they paste the video in and post
- if you used `--static`: that the page was not opened, where `out/share.html` is, and that they drag the video into the post
- that you can change the genre or any line: edit `out/screenplay.json`, then run steps 4 to 6 again
- that a public link is available if they want one

Then stop. Do not post anything yourself.

## Optional: a public link

Only when the person asks for it.

```sh
node scripts/publish.mjs          # prints exactly what would become public, then exits with code 3
```

Show them that output. It creates a public repository named `agent-wrapped-<year>` on their own GitHub account and serves it with GitHub Pages. The video and the four numbers on its end card become public. It needs the GitHub CLI, signed in.

If they agree:

```sh
node scripts/publish.mjs --yes    # prints the link when done
node scripts/share.mjs            # the page now shows the link, and the Reddit and Hacker News buttons work
```

They can also press "Create public link" on the share page, which asks them to confirm and does the same thing.

If the repository name is already taken by something this tool did not create, the command refuses and changes nothing. Tell the person.

## When something fails

| What you see | What to do |
|---|---|
| `No coding agent logs found for <year>.` | The supported agents left no logs for that year on this machine. Try `--year` with last year, or stop. |
| A note such as `could not read its logs` | That agent is left out. Show the note to the person and continue with the rest. |
| `The number ... was not measured` after it passed before | You ran `collect` again and the counts moved, because this session is being logged too. Use the new numbers. |
| `Rendering needs Node 22.19 or newer` | Ask before upgrading Node. Do not change the person's Node version on your own. |
| `Rendering needs ffmpeg` | Ask before installing it. |
| `HyperFrames did not produce a video` | Read the lines printed under it. The most common cause is no network on the first run. |
| `The local helper did not answer` | The page was opened from disk instead. The post buttons still fill in the text. The person drags the video in. |
