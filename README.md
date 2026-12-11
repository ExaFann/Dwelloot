# Dwelloot

[![Dwelloot: chores, but make it a duel. An animated score card. Alex and Blake log chores, the bar moves between them, and Blake wins the day and opens a loot box.](docs/demo/dwelloot-hero.svg)](https://dwelloot.netlify.app)

A chore game for two people who share a home. You log a chore, your partner approves it, and the
winner of the day opens a loot box.

**[Try it live](https://dwelloot.netlify.app)** ·
[API docs](https://dwelloot-api-exa.azurewebsites.net/scalar)

## See a real duel

One minute, two phones. Alex is on the left and Blake is on the right.

[![A one-minute duel on two phones. Alex logs a chore, Blake approves it, the score bar moves, and the winner of the day opens a loot box and spends the Coins.](docs/demo/dwelloot-duel.gif)](https://dwelloot.netlify.app)

<sub>The picture at the top is a drawing. This video is the real app, with made-up data. It is made
with code: Playwright plays both phones and Remotion edits the recording. Some waits are sped
up.</sub>

## Why I built it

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

## Decisions and their cost

Every decision here gave something up. I think the cost is the interesting part.

| Decision                               | Why                                                                                                                                                  | What it costs                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| **Polling, not WebSockets**            | The app has two users. A few small requests per minute is nothing. Polling stops when the tab is in the background and refreshes when you come back. | Your partner's change can take up to 20 seconds to show.      |
| **No background jobs**                 | There is nothing extra to host, schedule or watch. The API settles a finished day when someone reads the score.                                      | The first request after midnight does a little more work.     |
| **JWT in a header, no cookies**        | A browser sends cookies by itself, and that is what makes CSRF possible. With no cookies there is nothing to attack.                                 | The token lasts 60 minutes. Then you log in again.            |
| **Save text as typed, escape on show** | Cleaning text on the way in breaks real names like `Tidy the kids' room`. React escapes every value when it shows it.                                | I can never use `dangerouslySetInnerHTML`. The repo has none. |
| **Archive, never delete**              | Old logs keep the Points and prices they had on that day. History stays true when a chore or a reward changes later.                                 | More columns, and lists must filter out archived rows.        |
| **Store changes need your partner**    | Nobody can make their favourite reward cheap just before buying it.                                                                                  | A small edit waits for another person.                        |
| **No component or icon library**       | The look is my own: flat colour, hard black lines. Every colour is a token, and tests check the contrast in light and dark mode.                     | UI took more time than any feature.                           |

Security basics, in one place:

- Passwords are hashed by ASP.NET Identity. The API never logs or returns one.
- Five wrong passwords lock the account for 15 minutes. The login form tells you to wait.
- CORS allows one origin, set by config. With no config it allows nothing.
- Secrets are not in the repo. The API refuses to start without them.

## What I got wrong

**I designed the API from the data, not from the screens.** Some gaps only showed up when the
frontend existed. There was no way to delete a logged chore. So "undo" is a 5-second wait before
the app sends the log, not a real delete. Next time I would sketch the screens and the endpoints
together.

**I shared components too late.** I changed how a chore's status looks, and every test stayed
green. But the landing page still showed the old version. Three other screens had their own copy of the
same idea, and each copy was tested against itself. I should have made one shared module when the
second screen needed it, not when the fourth one broke.

**UI took far longer than features.** Colour, a dark mode you can really read, how a delete button
behaves on a phone with no hover. I redid several of these two or three times. One lesson I keep:
a contrast ratio is a floor, not a target. My first dark mode passed every check and still looked
like glare.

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

So the split is simple. AI writes and tests. I look at the real product and make the decisions. My
rules for Claude are in [`CLAUDE.md`](CLAUDE.md), and the agents and skills are in
[`.claude/`](.claude/). Why I chose mutation testing is in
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

677 backend tests and 1,004 frontend tests, all passing (counted on 2026-12-12). GitHub Actions
runs the same checks on every pull request.

Mutation testing answers a different question: would the tests catch a bug? It only runs on
changed files, because a full run takes hours. The steps are in
[`.claude/skills/mutation-check/SKILL.md`](.claude/skills/mutation-check/SKILL.md).

## Project layout

```
API/        .NET 10 Web API: Controllers → Services → Entities, plus EF Core migrations
Tests/      xUnit tests for the API
client/     React app: src/features (one folder per feature), src/pages, src/api, src/app
docs/       design decisions (adr/) and the demo clip (demo/)
specs/      the original v1 plan and one spec per task. History only: the code is the truth now
.claude/    how I work with Claude Code: rules, agents, skills and hooks
```
