# AI-QA

A QA tester for web apps that plugs into the AI agent you already use, such as Claude Code. It runs on your own AI subscription: no API key.

**The agent acts, the program decides.** The agent explores and clicks. AI-QA keeps the rules, checks the proof and gives the verdict.

> **Status: early development.** Projects, rules, knowledge, memory, plans, the judge, reports and a read-only browser work. Test cases with video and verdicts, and the dashboard, are not built yet.

## Install

Needs Node 24 or newer.

    git clone https://github.com/thebinij/AI-QA-Tester.git
    cd AI-QA-Tester
    npm install
    npx playwright-cli install-browser chromium
    npm install -g .
    qa --help

## Start a project

    qa project add shop --env uat --url https://uat.example.com --roles admin
    qa secret set shop uat admin
    qa knowledge add shop https://example.com/help/orders
    qa project check shop

| You want to | Command |
|---|---|
| Add a guide or spec (web page, HTML, Markdown, text, PDF, Word) | `qa knowledge add shop <url or file>` |
| Search it | `qa knowledge search shop refund` |
| See rules and which are approved | `qa rules show shop` |
| Approve rules | `qa rules approve shop` |
| Share or edit rules | `qa rules export shop rules.yaml`, then `qa rules import shop rules.yaml` |
| Plan a release | `qa plan shop release-note.html` |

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

## Where your data lives

- `~/ai-qa/`: projects, reports and the `qa.db` database. Set `AI_QA_HOME` to change it.
- `~/.config/ai-qa/secrets/`: test account passwords, readable only by your user but not encrypted. Use test accounts only.

Text the agent reads goes to its AI provider. Do not add documents that may not leave your company.

## Develop

    npm test        # about 70 seconds: it drives a real browser against a small local app

MIT licensed.
