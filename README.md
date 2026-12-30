# AI-QA

A QA tester for web apps that plugs into the AI agent you already use, such as Claude Code. It runs on your own AI subscription: no API key.

**The agent acts, the program decides.** The agent explores and clicks. AI-QA keeps the rules, checks the proof and gives the verdict.

> **Status: early development.** Projects, rules, knowledge, memory, plans, the judge and reports work. Running tests through an agent and the dashboard are not built yet.

## Install

Needs Node 24 or newer.

    git clone https://github.com/thebinij/AI-QA-Tester.git
    cd AI-QA-Tester
    npm install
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

## Where your data lives

- `~/ai-qa/`: projects, reports and the `qa.db` database. Set `AI_QA_HOME` to change it.
- `~/.config/ai-qa/secrets/`: test account passwords, readable only by your user but not encrypted. Use test accounts only.

Text the agent reads goes to its AI provider. Do not add documents that may not leave your company.

## Develop

    npm test

MIT licensed.
