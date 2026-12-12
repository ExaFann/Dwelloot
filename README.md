# Dwelloot

[![Dwelloot: chores, but make it a duel. An animated score card. Alex and Blake log chores and the bar moves between them. The card swipes to the week and the month scores. Then Blake wins the day and opens a loot box.](docs/demo/dwelloot-hero.svg)](https://dwelloot.netlify.app)

A chore game for two people who share a home. You log a chore, your partner approves it, and the
winner of the day opens a loot box.

**[Try it live](https://dwelloot.netlify.app)** ·
[API docs](https://dwelloot-api-exa.azurewebsites.net/scalar)

## See a real duel

One minute, two phones. Alex is on the left and Blake is on the right.

https://github.com/user-attachments/assets/23594fc4-07ab-4a19-922d-f1968873d4b6

<sub>The picture at the top is a drawing. This video is the real app, with made-up data. It is made
with code: Playwright plays both phones and Remotion edits the recording. Some waits are sped
up.</sub>

## Why I built it

The idea came from my own life. My partner and I argue about housework from time to time. Housework
is boring and it never ends. I wanted to add some fun to it, and turn it into a game the two of us
play against each other.

Most chore apps, like Nipto and TidyLegend, start with planning. You set up recurring tasks, who
does what, and reminders. That is work before you get anything back. And a lot of housework is not
planned. You see the bin is full, so you take it out.

So Dwelloot does less, on purpose.

| Choice                            | Why                                                                                                        |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **No schedule**                   | You only record what already happened. It is one tap. Easy logging is the habit that keeps the game alive. |
| **Two people only**               | Every screen can be a head-to-head. One person logs, the other approves.                                   |
| **Your partner approves**         | Points only count after the other person agrees. So both people trust the score.                           |
| **Points and Coins are separate** | Points are the scoreboard. Coins are the prize. Points never turn into Coins. Only a win does.             |
| **You write the prizes**          | A lie-in, the playlist, movie night. An app cannot know what your home wants.                              |
| **Day, week and month together**  | Three races run at the same time. If today is lost, the week is still open.                                |

Dwelloot started as my project for the Microsoft Student Accelerator (MSA) 2026. The programme is
over, and I keep building it as my own project.

## How it is built

| Part     | Tech                                                                  | Hosted on         |
| -------- | --------------------------------------------------------------------- | ----------------- |
| Client   | React 19, TypeScript, Vite, Redux Toolkit with RTK Query, Tailwind v4 | Netlify           |
| API      | .NET 10 Web API, EF Core, ASP.NET Identity, JWT                       | Azure App Service |
| Database | PostgreSQL                                                            | Azure             |
| Checks   | xUnit, Vitest, Stryker mutation testing, GitHub Actions CI            | GitHub            |

```mermaid
flowchart TB
    N["Netlify<br/>static files"]

    subgraph B["Browser, one per player"]
        UI["React pages"]
        Q["RTK Query cache"]
        UI <--> Q
    end

    subgraph A["API on Azure App Service"]
        C["Controllers<br/>thin, login required"]
        S["Services<br/>all the game rules"]
        C --> S
    end

    D[("PostgreSQL")]

    N -. "serves the app" .-> UI
    Q -- "HTTPS with a JWT<br/>asks again every 20 s" --> C
    S -- "EF Core" --> D
```

The client keeps no server data of its own. Every screen reads from the RTK Query cache, and the
cache asks the API. The API keeps the rules in services, so a controller only checks who you are
and turns the result into HTTP.

### One chore, from tap to loot box

```mermaid
sequenceDiagram
    actor Alex
    actor Blake
    participant API
    participant DB as PostgreSQL

    Alex->>API: Log "Cook dinner"
    API->>DB: Save the log as pending
    Note over Blake: Blake's app asks the API every 20 s
    Blake->>API: Approve
    API->>DB: Award the Points, check badges
    Note over Alex: Next poll. Alex's bar moves.
    Note over API,DB: Midnight passes. Nothing runs on the server.
    Blake->>API: Open the app the next morning
    API->>DB: Settle yesterday, save the winner and the streak
    Blake->>API: Open the loot box
    API->>DB: Roll the prize, add the Coins
```

Three things in this picture are choices, not accidents.

- **The two phones never talk to each other.** Each one asks the API again every 20 seconds.
- **Nothing runs at midnight.** A day is settled the first time someone looks at the score after it
  ends.
- **The prize is random.** A daily win pays 10 to 25 Coins. About one box in ten holds a reward from
  the store instead.

### Two phones, one score

A duel only feels real if both people see the same score. The two phones never talk to each other.
Each one keeps a cache of what the API said, and three rules keep that cache fresh.

| What happens                                             | When your screen shows it                                                 |
| -------------------------------------------------------- | ------------------------------------------------------------------------- |
| You log, approve or buy something                        | At once. The answer to your own request refreshes the screens it touches. |
| Your partner does something while you watch              | Within 20 seconds. Every shared query asks the API again.                 |
| You come back to the tab, or your phone gets signal back | At once. Coming back asks again straight away.                            |
| The tab is in the background                             | Not at all. A tab nobody looks at sends nothing.                          |

A number that changes does a short pulse, and the bolt on the bar jumps when the lead changes hands.
So you notice a change even when you were not looking at that number.

## Decisions and trade-offs

The screens are easy to see. The decisions behind them are not. These are the ones I thought about
the most: what I chose, why, and what it costs.

### Two phones acting at the same time

| Decision                            | Why I chose it                                                                                                                                                                                                                                                                                               | What it costs                                                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Polling for now, not WebSockets** | A household is two people. Real-time push (SignalR) needs WebSockets switched on in Azure, a token inside the URL, and reconnect logic. That is many parts to keep alive for two users. Polling is one settings object, and it stops when nobody is looking.                                                 | While you watch, your partner's change can take up to 20 seconds. Push is the next step, and the three rules above stay as its fallback.          |
| **The status column is the lock**   | Two taps on Approve, or two phones deciding the same chore, must not pay the Points twice. The `UPDATE` only matches a row that is still `Pending`. So the second request changes nothing and gets a clear "already decided" answer. I chose this over database locks: no extra column, no long transaction. | The slower phone has to refresh. A bulk approve fails as a whole if one of its chores was decided in the meantime.                                |
| **Each rule lives in two places**   | It looks like double work. Only the database can hold a rule when two requests race, so the rule is a check constraint or a unique index. But my tests run on an in-memory database that ignores those. So the same rule is also in a service, where a test can prove it.                                    | Two places to change. One bug still got through: the in-memory tests accepted a write that PostgreSQL refused. Tests on real PostgreSQL are next. |

### Time

| Decision                              | Why I chose it                                                                                                                                                                                                                                                   | What it costs                                                                                                      |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **Settle on read, no background job** | A scheduler is one more service to run and watch. And nobody needs yesterday's result until someone opens the app. So the first read after midnight settles the day. A unique index means that if both phones open in the same second, only one result is saved. | The first request of the day does more work. Nothing happens while nobody looks, so there is no "you won" message. |
| **Late approvals get 48 hours**       | A chore logged at 23:00 and approved at breakfast should count for the day it was done. So a finished day waits for its pending chores. The 48-hour limit is there so that a partner who never answers cannot freeze the game.                                   | Yesterday's winner can stay unknown for a while.                                                                   |
| **Days are local, in one time zone**  | A UTC day ends at noon in New Zealand, so the evening dishes would count for tomorrow. Days, weeks and months follow local time, daylight saving included. One setting for the whole app is enough for the people who use it today.                              | A household in another country would get New Zealand's midnight. A time zone per household is later work.          |

### History that stays true

| Decision                               | Why I chose it                                                                                                                                                                                                                                                                                                                   | What it costs                                                                                     |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Copy the number, do not look it up** | Chores and rewards can be edited. A log keeps the Points it had when it was logged, and a purchase keeps the price it had. Without this, changing a chore to 999 Points would rewrite a week that is already played.                                                                                                             | The same number is stored in two tables.                                                          |
| **Archive, never delete**              | Deleting a chore means I do not need it any more. It should not take away Points that someone already earned with it. A real delete would also let one partner erase the other's score.                                                                                                                                          | One more column. Every list has to hide archived rows, and a few readers have to remember not to. |
| **Store changes need your partner**    | I found a cheat: make a reward cheap, buy it, put the price back. So in a household of two, every store change waits for the other person, even adding a reward. A rule that covers some changes and not others is a rule nobody can predict. A household of one skips it, or the first user could not set up the store.         | A small edit waits for another person. One more table, for the requests.                          |
| **One race I left open**               | If one person buys two rewards from two devices in the same instant, both can pass the balance check. The clean fixes cannot run on my in-memory test database, so I could not prove them. The database still refuses a balance below zero, and it takes perfect timing to win a made-up prize. So I wrote it down and moved on. | It is a known bug. It gets fixed together with the move to tests on real PostgreSQL.              |

### Staying signed in

| Decision                                         | Why I chose it                                                                                                                                                                                                                                                                                                                                                  | What it costs                                                                                                                                   |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **A header, not a cookie**                       | A browser sends cookies by itself, and that is what makes CSRF possible. A header is only sent by my own code. The client and the API are also on different sites, which makes cookies harder.                                                                                                                                                                  | A script on the page could read the tokens. So no outside script may run: React escapes all text, and the client never inserts raw HTML.        |
| **A short token, and a refresh token used once** | The first version had one token that lasted 60 minutes. Then you had to log in again, which is not OK for an app you open many times a day. Now the access token lasts 15 minutes and renews itself. You log in again only after 30 days away. Each refresh token works once. If a used one comes back, someone has a copy, so every session of that user ends. | One more table and two endpoints. And one hard case: two tabs share a token and can race. A browser lock and a 30-second grace period cover it. |

```mermaid
sequenceDiagram
    participant App
    participant API
    App->>API: Any request, with the access token
    API-->>App: 401. The token is older than 15 minutes
    App->>API: The refresh token
    API-->>App: A new access token and a new refresh token
    App->>API: The same request again
    API-->>App: 200. The user saw nothing
```

The full reasoning, with the options I did not take, is in
[`docs/adr/0002`](docs/adr/0002-refresh-tokens.md).

Security basics, in one place:

- Passwords are hashed by ASP.NET Identity. The API never logs or returns one.
- Five wrong passwords lock the account for 15 minutes. The login form tells you to wait.
- The database keeps a hash of each refresh token, never the token. Signing out deletes it.
- CORS allows one origin, set by config. With no config it allows nothing.
- Secrets are not in the repo. The API refuses to start without them.

### The look

**Why.** I started from Neo-brutalism: flat colour, thick black borders, hard shadows, no gradients.
The first version used MUI, and I took it out. Material Design is soft shadows, gradients and round
motion, which is the opposite. I would have had to override the border, shadow and transition of
almost every component. The icons had the same problem. The first set came from an icon library:
thin lines with round ends, so every card spoke two design languages. The icons that AI drew for me
did not fit either. I had a simple rule in my head: one thing is one geometric shape and one colour,
with no decoration.

**How.** There is no component library and no icon library. Tailwind, a few small components of my
own, and one file of SVG drawings.

- **Icons** sit on a 24 by 24 grid, with flat fills and no shadow. The Points, Coins and streak
  marks get a black outline. The paths are copied from one source file, not redrawn.
- **Each colour has one meaning.** Purple is you. Green is your opponent. Yellow is Coins. Blue is
  Points. Orange is a streak.
- **Tests guard the rules.** They compare every icon with the source file, path for path. They
  fail if any file imports the old icon package, if a colour token is a gradient, or if text is
  hard to read on its background in light or dark mode.

It took a lot of time, and a lot of back and forth. I chose the "lid ajar" loot box as the logo over
the AI's first pick. I first decided the marks should have no outline. Then I put both versions in
the running app, the outlined ones matched the rest better, and I reversed my own decision. The
rules are in [`BRAND-ICONS.md`](specs/01_architecture/UI/BRAND-ICONS.md), and the four design rounds
are in [`explorations/`](specs/01_architecture/UI/explorations/).

## Working with AI

I built Dwelloot with Claude Code. I wanted to stay the one who decides, so every task follows the
same loop.

```mermaid
flowchart LR
    S["1. Write the spec<br/>decisions and why"] --> I["2. Build"]
    I --> T["3. Test"]
    T --> M["4. Break the code<br/>on purpose"]
    M --> L["5. Open the real app<br/>and look"]
    L --> N["6. Write down<br/>what went wrong"]
    N --> S
```

**Where AI was good.** Wide, mechanical work. A migration with its config and its tests. The same
change across fourteen files.

**Where AI was not good enough.**

| Problem                            | What goes wrong                                                                                                                                                          | What I do now                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| **Visual design: wrong, and sure** | It built a "selected" state from two colours that are the same in light mode. Its fix was a shadow you cannot see in dark mode. Over a thousand tests passed both times. | I open the app and look. A `ui-verifier` agent checks phone and desktop, light and dark.       |
| **Tests that prove nothing**       | Some of its tests still passed after I broke the code on purpose.                                                                                                        | Stryker plants small bugs in changed files. A test that misses them gets rewritten.            |
| **"Done" without proof**           | "The tests pass" is easy to say and easy to believe. An old test run proves nothing about new code.                                                                      | A `done-check` skill runs the checks again first. The rule is evidence before claims.          |
| **It forgets between sessions**    | A session runs out of context long before the work runs out.                                                                                                             | A handover note is rewritten at the end of each long session. The next session reads it first. |

So the split is simple. AI writes and tests. I look at the real product and make the decisions.

### My Claude Code setup

Each fix in the table above is a file in this repo, so it works in every session and not only when I
remember it. Most of this was added after v1 shipped, when I rebuilt how I work.

| Piece               | What it is                                             | What it does here                                                                                                                                                                                     |
| ------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`CLAUDE.md`**     | The rules Claude reads at the start of every session   | Says the code is the truth and old specs are history. Lists the commands, the architecture, the definition of done, and a short "never" list.                                                         |
| **Subagents** (3)   | Helpers with one job and only the tools that job needs | `debugger` finds the root cause before it fixes. `tester` writes tests and cannot change product code. `ui-verifier` opens a real browser on phone and desktop, light and dark, and cannot edit code. |
| **Skills** (5)      | Step-by-step playbooks, loaded only when needed        | `done-check`, `mutation-check`, `systematic-debugging`, `handover`, and `explain-flow`, which turns one feature into a study note.                                                                    |
| **Hook** (1)        | A script the tool runs, so the model cannot skip it    | When Claude says it is finished, ESLint runs on the files it changed. Any problem sends Claude back to fix it.                                                                                        |
| **MCP servers** (3) | Outside tools Claude can call                          | Context7 gives current library docs. Playwright drives a real browser. A PostgreSQL server gives read-only access, for debugging.                                                                     |
| **Permissions**     | A deny list in `.claude/settings.json`                 | Claude cannot read `.env` files or user secrets, and cannot edit the lock file by hand.                                                                                                               |
| **Plugin** (1)      | `claude-code-setup`, from Anthropic                    | It looked at the repo and suggested which of the pieces above were worth adding.                                                                                                                      |

The same checks run without Claude too: a pre-commit hook formats changed files (Husky and
lint-staged), GitHub Actions runs lint, tests and build on every pull request, and Dependabot opens
the dependency updates.

One rule for all of it: reuse before build. Before I wrote a skill or an agent, I looked for a
trusted one that already exists. `systematic-debugging`, `done-check`, `handover` and `ui-verifier`
are adapted from open-source work, and each folder keeps its licence. I wrote my own only where the
need is special to this project: `mutation-check` and `explain-flow`.

The rules are in [`CLAUDE.md`](CLAUDE.md), and the rest is in [`.claude/`](.claude/) and
[`.mcp.json`](.mcp.json). Why I chose mutation testing is in
[`docs/adr/0001`](docs/adr/0001-mutation-testing-with-stryker.md).

## Run it locally

You need the .NET 10 SDK, Node 22 or newer, and PostgreSQL.

1. Give the API its two secrets. It refuses to start without them.

   ```bash
   dotnet user-secrets set "ConnectionStrings:Default" "<your PostgreSQL connection string>" --project API
   dotnet user-secrets set "Jwt:Key" "<a random string, at least 32 bytes>" --project API
   ```

2. Create the database and start the API on `http://localhost:5193`. The API docs are at
   `/scalar/v1`. The first command needs the `dotnet-ef` tool.

   ```bash
   dotnet ef database update --project API
   dotnet run --project API
   ```

3. Start the client on `http://localhost:5173`. Keep this port, because the local CORS rule only
   allows it.

   ```bash
   npm --prefix client ci
   npm --prefix client run dev
   ```

The client needs one build-time variable, `VITE_API_BASE_URL`. Deployment notes are in
[`client/README.md`](client/README.md).

## Tests

```bash
dotnet test
npm --prefix client run lint
npm --prefix client test
npm --prefix client run build
```

698 backend tests and 1,073 frontend tests, all passing (counted on 2026-12-12). GitHub Actions
runs the same checks on every pull request.

Mutation testing answers a different question: would the tests catch a bug? It only runs on
changed files, because a full run takes hours. The steps are in
[`.claude/skills/mutation-check/SKILL.md`](.claude/skills/mutation-check/SKILL.md).

## Releases

Merging a pull request into `main` is the release. There is no deploy command to remember.

| Part   | What deploys it                                                      | When                        |
| ------ | -------------------------------------------------------------------- | --------------------------- |
| API    | GitHub Actions, [`deploy-api.yml`](.github/workflows/deploy-api.yml) | `main` changes under `API/` |
| Client | Netlify, once the site is linked to this repo                        | `main` changes              |

- **API.** The workflow runs the tests, publishes the API and deploys it to Azure App Service. Then
  it calls `/health` and fails if the answer is not 200. It signs in to Azure with OIDC, so the repo
  holds no Azure password. The reasons, and the one-time setup, are in
  [`docs/adr/0003`](docs/adr/0003-api-deploy-with-oidc.md).
- **Client.** [`netlify.toml`](netlify.toml) already holds the build settings. The Netlify site
  needs one build variable: `VITE_API_BASE_URL` set to `https://dwelloot-api-exa.azurewebsites.net`.
  Without it the build only warns, and the deployed app does not load.

The two parts deploy separately. For a few minutes after a merge, one can be newer than the other.

## Project layout

```
API/                      .NET 10 Web API
  Controllers/            thin: check who you are, call a service, turn the result into HTTP
  Services/               all the game rules
    Competitions/         periods, settlement, loot boxes
    Progression/          streaks and badges
  Entities/               the tables, as classes
  Data/Configurations/    indexes, check constraints and delete rules, one file per table
  Migrations/             EF Core migrations
  Validation/  Errors/    text clean-up, and the one error shape every endpoint returns
Tests/                    xUnit tests for the API
client/src/               React app
  app/                    store, routes, live sync (the polling rules)
  api/                    the RTK Query base: the token header and session renewal
  features/               one folder per feature: its API calls, components and logic
  pages/                  one file per screen
  components/ui/          shared pieces: Button, Avatar, and every icon
  styles/  theme/         colour tokens, light and dark mode, contrast checks
docs/
  adr/                    design decisions: context, options, decision, consequences
  demo/                   the animated picture at the top of this page
specs/                    the original v1 plan and design rounds. History only: the code is the truth now
.claude/                  how I work with Claude Code: agents, skills, the hook, settings
.github/                  CI and Dependabot
```

## Licence

The code is under the [Apache License 2.0](LICENSE). You can use it, change it and share it. The
licence covers the code only. It gives no right to use the name "Dwelloot" or the logo (section 6
of the licence), so a copy of this app needs its own name.

The skills and the agent adapted from other projects keep their own licence files inside `.claude/`.
