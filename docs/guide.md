# AI-QA guide

Details for when you need them. To start, the [README](../README.md) is enough.

## Commands

| You want to | Command |
|---|---|
| See what is waiting for you | `qa project check shop`, or the dashboard |
| Change a test password | `qa secret set shop uat admin` |
| Correct the address, API paths, or which videos to keep | Settings in the dashboard, or edit `~/ai-qa/projects/shop/project.yaml` |
| Add a project without the dashboard | `qa project add shop` |
| Approve changed settings | `qa project approve shop` |
| Delete a project | Settings in the dashboard, or `qa project remove shop` |
| Add a guide or spec (web page, HTML, Markdown, text, PDF, Word) | `qa knowledge add shop <url or file>` |
| See the rules | `qa rules show shop`, or "What the agent knows" in the dashboard |
| See what the agent is told before it works | `qa brief shop orders` |
| Share or edit rules | `qa rules export shop rules.yaml`, then `qa rules import shop rules.yaml` |
| Repeat the cases that did not pass | Ask your agent, or `qa run start shop <release> --failed` |
| Use another port for the dashboard | `qa serve --port 4700` |
| Stop the dashboard | `qa serve stop` |
| See every command, or the version | `qa --help`, `qa --version` |

## Run tests from the dashboard

"Run tests" appears when a release has cases that may run. It starts Claude Code in the background with your own login, so it uses your plan. That agent may only use the `qa` commands for testing, and it stops at the run's time limit. An `ANTHROPIC_API_KEY` is not passed to it. At most 3 can run at once.

While a case runs, the page shows what the browser shows, and the last actions. "Stop the run" ends the agent and the run. If the agent ends too early, the page shows its last message and a button to continue. The agent's output is in `agent.log` in the run's folder.

With Codex, opencode or another agent, ask it to run the tests. The live page and Stop work the same way.

## Teach it your app

1. Give it your tutorials and guides: `qa knowledge add shop <url or file>`.
2. Tell your agent: "Explore the project shop". It follows the tutorials in the app, without changing data, and keeps short notes: what the app is for, who does what, and how to use each page.
3. Read the notes under "What the agent knows" in the dashboard. Change, add or remove any of them there, or tell your agent. What you say counts more than what the agent finds out, and it may not change it without asking you.

Each note says where it comes from (the app, a document, or you) and when it was last confirmed. After every run, AI-QA lists notes that are old, repeated, or based on a document that has changed, and the agent checks them again. A file holds at most 150 lines, so the agent has to merge or remove notes instead of only adding. Nothing is deleted automatically, and old versions stay in the database.

Notes never decide what is correct. Only rules do.

**Proven ways.** When a case passes, AI-QA saves its exact steps. Next time the agent repeats them with one command instead of searching again. The program still reads and compares the page itself, so a repeated case fails if the app is wrong. If a step no longer works, the agent goes on from there and the new way replaces the old one. For cases that change data, steps that depend on a position, such as "the third button", are not saved.

**Linked modules.** A note can name another module as `[[orders]]`. The agent then sees it when it works on either module.

| You want to | Command |
|---|---|
| See the notes | `qa memory show shop orders`, or the dashboard |
| See what needs cleaning | `qa memory review shop` |
| Correct or remove a note yourself | `qa memory fix shop orders "<part of the old note>" "<new note>" --from owner`, `qa memory forget shop orders "<part of the note>" --from owner` |

## Protected settings

You approve a project's address, production mark, login labels and API paths once per environment. `qa secret set` asks for it with the first password. After any change, nobody can log in or test until you run `qa project approve shop`. So an agent cannot send your test password to another address, or allow itself to change data.

## Agents

`qa setup` teaches Claude Code, Codex and opencode if it finds them. To do it for one: `qa install-skill claude`. For Claude Code, both also print permission rules that keep the agent away from passwords and approvals. Adding them to your Claude Code settings is recommended.

Any other agent that can run commands works too. Tell it: *run `qa guide` and follow it*.

## Rules

`rules.yaml` says what is correct. Rules need no approval: they grow while you work. Tell your agent "an order needs an email" and it saves a rule.

What you say (`owner`) counts most, then documents and release notes, then what the agent saw (`observed`). A weaker source cannot replace a stronger one. A case that only has `observed` rules passes with low confidence, because the app may have been wrong before too. Rules cannot change during a run, and old versions stay in the database.

```yaml
version: 1
modules:
  orders:
    page: /orders
    api: [/orders]          # only these API calls count as proof
rules:
  - id: ORD-1
    module: orders
    text: Email is optional. An invalid email is rejected with a message.
    source: owner, 2026-01-31   # owner | release note | knowledge:<id> | observed
guidance:
  - Name all test data "QA ...".
never_run:
  - {module: users, reason: Creating accounts sends real invitations.}
```

`api` entries are the start of a path, after the `api_prefix` in `project.yaml`. `*` stands for one path segment.

## Browser

An agent looks at the app with `qa browser`, after the program has logged in:

    qa browser shop uat admin open
    qa browser shop uat admin snapshot
    qa browser shop uat admin click e12
    qa browser shop uat admin close

- The agent never gets the password, and it is hidden in the output.
- Requests that change data are blocked. If the app must renew its login, list that path in `project.yaml`: `session_api: [/api/token/refresh]`. Every write to a listed path is allowed.
- Only simple page commands are accepted: no scripts, cookies or request mocking. Leaving the app's address closes the browser.
- Not blocked: changes sent over WebSockets, and apps that change data on a GET request.

## Test runs

The agent writes cases and the program decides the result. Cases that only read run at once. You allow those that change data, all with one command. You do not need to type these commands yourself: this is what the agent does.

```json
[{"id": "ORD-NEW", "role": "admin", "module": "orders", "action": "create", "rules": ["ORD-1"],
  "expected": "A new order is saved",
  "checks": [
    {"id": "saved", "what": "Email in the list", "after": "reload", "contains": "{{email}}"},
    {"id": "count", "what": "Total", "changes_by": 1}]}]
```

    qa draft cases shop v2 cases.json       # the agent
    qa cases approve shop v2                # you, in a terminal, because it changes data
    qa run start shop v2
    qa case start shop ORD-NEW
    qa case repeat shop                     # if it passed before: all steps below at once
    qa case before shop count e7            # the number before the change
    qa browser shop uat admin fill e9 "{{email}}"
    qa browser shop uat admin click e10
    qa browser shop uat admin reload
    qa case check shop saved e12            # the program reads the page and compares
    qa case check shop count e7
    qa case end shop
    qa run finish shop                      # verdict and summary.html, with a video of each case

- Checks: `equals`, `contains`, `absent` (reads the whole page) and `changes_by`. `{{email}}`, `{{name}}` and `{{unique}}` are test data made for the run.
- Each case has one short video. Waiting is speeded up, clicks are framed in orange, and checks in green or red. A failed or blocked case opens where it got stuck, and each step below the video is a link to its moment. Under Settings you choose which videos to keep, and sharp or small ones.
- `action` is the one kind of change you allow. Without it, the case cannot change data. The program opens writing for the whole case, so it does not stop a different change to the same app: watch the video. Production is always read-only.
- `"kind": "validate"` is for forms that must be refused: the case fails if anything is sent.
- No command accepts a status. A write passes only if the server confirmed it.
- `needs` lists earlier cases that must pass first. A failed case can be tried once more, and then ends as `FLAKY` at best.

## If something does not work

| You see | Do this |
|---|---|
| Anything unexpected after installing | `qa doctor` checks the browser, video and your agents, and says what to fix |
| "The settings ... are not approved, or they changed" | `qa project approve shop`, in your own terminal |
| "Login failed", although the password is right | Store it again: `qa secret set shop uat admin`. If the page has several forms, set the labels under Settings |
| "The case changes data and is not approved, or it changed" | `qa cases approve shop <release>`, then run it again |
| The app logs itself out during a test | Add the path that renews the login under Settings |
| "qa.db was made by a newer version" | Update: the two install commands in the README. An older version cannot open a newer database |
| The dashboard does not start | See `~/ai-qa/dashboard.log`, or use another port |

## Where your data lives

- `~/ai-qa/`: projects, reports and the `qa.db` database. Set `AI_QA_HOME` to change it.
- `~/ai-qa/removed/`: deleted projects, each with a copy of the database from that moment. Delete these folders yourself when you no longer need them.
- `~/.config/ai-qa/secrets/`: test account passwords, readable only by your user but not encrypted. Use test accounts only.

Text the agent reads goes to its AI provider. Do not add documents that may not leave your company.
