# AI-QA

A QA tester for web apps that plugs into the AI agent you already use, such as Claude Code. It runs on your own AI subscription: no API key.

**The agent acts, the program decides.** The agent explores and clicks. AI-QA keeps the rules, checks the proof and gives the verdict.

> **Status: early version.** Everything below works and is tested on a small local app. It has had little use on real apps yet, so check its verdicts against the videos.

## Install

Needs Node 24 or newer, and a coding agent such as Claude Code, Codex or opencode.

    git clone https://github.com/thebinij/AI-QA-Tester.git
    cd AI-QA-Tester
    npm install
    npx playwright-cli install-browser chromium
    npm install -g .

Then teach your agent, and check the computer:

    qa install-skill claude       # or: codex, opencode
    qa doctor

Any other agent that can run commands works too. Tell it: *run `qa guide` and follow it*.

For Claude Code, `qa install-skill` also prints permission rules. Add them: they keep the agent away from your test passwords and approvals.

## Use

**1. Create a project and store the test login**

    qa project add shop --env uat --url https://uat.example.com --roles admin
    qa secret set shop uat admin

If login fails, correct the field labels in `~/ai-qa/projects/shop/project.yaml`.

**2. Open the dashboard**

    qa serve

It runs in the background at http://127.0.0.1:4600 and lists all projects and runs. Leave it open: it shows live runs, results with videos, and what is waiting for you, with the command to type. Stop it with `qa serve stop`.

**3. Tell your agent what to do**, in any folder

- "Explore the project shop"
- "Test the release note ~/notes/release-2.html for shop"

**4. Approve what it proposes**, in your own terminal

    qa rules approve shop
    qa cases approve shop release-2

**5. Read the result** in the dashboard. Each run also has a `summary.html` that you can send together with its folder.

| You want to | Command |
|---|---|
| Add a guide or spec (web page, HTML, Markdown, text, PDF, Word) | `qa knowledge add shop <url or file>` |
| See rules and which are approved | `qa rules show shop` |
| Share or edit rules | `qa rules export shop rules.yaml`, then `qa rules import shop rules.yaml` |
| See what is waiting for you | `qa project check shop` |
| Repeat the cases that did not pass | Tell your agent, or `qa run start shop release-2 --failed` |

## Rules

`rules.yaml` says what is correct. A rule counts only after a person approves it, and changing it cancels the approval.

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

The agent writes cases, you approve them, and the program decides the result. You do not need to type these commands yourself: this is what the agent does.

```json
[{"id": "ORD-NEW", "role": "admin", "module": "orders", "action": "create", "rules": ["ORD-1"],
  "expected": "A new order is saved",
  "checks": [
    {"id": "saved", "what": "Email in the list", "after": "reload", "contains": "{{email}}"},
    {"id": "count", "what": "Total", "changes_by": 1}]}]
```

    qa draft cases shop v2 cases.json       # the agent
    qa cases approve shop v2                # you, in a terminal
    qa run start shop v2
    qa case start shop ORD-NEW
    qa case before shop count e7            # the number before the change
    qa browser shop uat admin fill e9 "{{email}}"
    qa browser shop uat admin click e10
    qa browser shop uat admin reload
    qa case check shop saved e12            # the program reads the page and compares
    qa case check shop count e7
    qa case end shop
    qa run finish shop                      # verdict and summary.html, with a video of each case

- Checks: `equals`, `contains`, `absent` (reads the whole page) and `changes_by`. `{{email}}`, `{{name}}` and `{{unique}}` are test data made for the run.
- `action` is the one kind of change you allow. Without it, the case cannot change data. The program opens writing for the whole case, so it does not stop a different change to the same app: watch the video. Production is always read-only.
- `"kind": "validate"` is for forms that must be refused: the case fails if anything is sent.
- No command accepts a status. A write passes only if the server confirmed it.
- `needs` lists earlier cases that must pass first. A failed case can be tried once more, and then ends as `FLAKY` at best.

## Where your data lives

- `~/ai-qa/`: projects, reports and the `qa.db` database. Set `AI_QA_HOME` to change it.
- `~/.config/ai-qa/secrets/`: test account passwords, readable only by your user but not encrypted. Use test accounts only.

Text the agent reads goes to its AI provider. Do not add documents that may not leave your company.

## Develop

    npm test        # about 4 minutes: it drives a real browser against a small local app

MIT licensed.
