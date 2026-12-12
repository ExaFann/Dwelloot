# Dwelloot

[![Dwelloot: chores, but make it a duel. An animated score card. Alex and Blake log chores and the bar moves between them. Blake wins the day and opens a loot box. Then the card shows the week and the month scores, which have a bigger loot box.](docs/demo/dwelloot-hero.svg)](https://dwelloot.netlify.app)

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

## Decisions and trade-offs

The screens are easy to see. The decisions behind them are not. These are the ones I thought about
the most.

| Decision                                         | Why I chose it                                                                                                                                                                                                                              | What it costs                                                                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **Polling, not WebSockets**                      | The app has two users. Real-time push needs WebSockets, reconnect logic and one more thing to keep alive. Polling is one settings object, and it stops when nobody is looking.                                                              | Your partner's change can take up to 20 seconds to show.                                                                                        |
| **The status column is the lock**                | Two taps on Approve must not pay the Points twice. The update only matches a chore that is still pending, so the second request changes nothing. No database locks, no long transaction.                                                    | The slower phone has to refresh.                                                                                                                |
| **Settle on read, no background job**            | A scheduler is one more service to run and watch. Nobody needs yesterday's result until someone opens the app, so the first read after midnight settles the day.                                                                            | The first request of the day does more work. There is no "you won" message while the app is closed.                                             |
| **Copy the number, archive the row**             | Chores and rewards can change later. A log keeps the Points it had on that day, and nothing is really deleted. So a week that is already played never changes.                                                                              | The same number is in two tables. Every list has to hide archived rows.                                                                         |
| **Store changes need your partner**              | I found a cheat: make a reward cheap, buy it, put the price back. So every store change waits for the other person.                                                                                                                         | A small edit waits for another person.                                                                                                          |
| **A short token, and a refresh token used once** | The first version logged you out after 60 minutes. Now the access token lasts 15 minutes and renews itself. Each refresh token works once, and a used one that comes back ends every session of that user.                                  | One more table, and two tabs can race for one token. The details are in [`docs/adr/0002`](docs/adr/0002-refresh-tokens.md).                     |
| **My own look, no component library**            | I wanted Neo-brutalism: flat colour, thick black borders, hard shadows. MUI is soft shadows and gradients, so I took it out. Library icons and the icons AI drew did not fit either, so I drew my own with one rule: one shape, one colour. | A lot of time, and a lot of back and forth. The rules are in [`BRAND-ICONS.md`](specs/01_architecture/UI/BRAND-ICONS.md), and tests guard them. |

Security basics, in one place:

- Passwords are hashed by ASP.NET Identity. The API never logs or returns one.
- Five wrong passwords lock the account for 15 minutes. The login form tells you to wait.
- The database keeps a hash of each refresh token, never the token. Signing out deletes it.
- CORS allows one origin, set by config. With no config it allows nothing.
- Secrets are not in the repo. The API refuses to start without them.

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
