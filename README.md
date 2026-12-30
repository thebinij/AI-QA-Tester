# AI-QA

Your coding agent tests your web app. AI-QA records a short video of every test, shows where it got stuck, and decides what passed.

- **Uses the agent you already have:** Claude Code, Codex, opencode or any other. No API key.
- **Results you can check:** the agent clicks, but the program reads the page, checks the API calls and gives the verdict.
- **It learns your app:** it finds its own way, remembers what worked, and repeats it next time. Correct it in the dashboard, or tell your agent.
- **Your data is safe:** tests only read, until you allow the cases that change data.

> **Alpha version.** Commands and files may still change. Tested on a small local app, and read-only on one real app, on macOS and Linux. Windows was not tried. Compare its verdicts with the videos.

## How it works

```mermaid
flowchart TD
    A["Your tutorials and release notes"] --> B["Your agent explores the app, read-only"]
    B --> C["It writes rules and test cases"]
    C --> D{"Does a case change data?"}
    D -- "Yes: you allow it first" --> E
    D -- "No" --> E["The agent works out each case, or repeats what worked before"]
    E --> F["AI-QA reads the page, checks the API calls and records a video"]
    F --> G["Verdict: ready for your review, or hold"]
    G --> H["You check the results and videos in the dashboard"]
    G -. "what worked" .-> M[("Memory of your app")]
    H -. "your corrections" .-> M
    M -.-> B
```

The agent never decides what passed.

## Install

You need [Node 24 or newer](https://nodejs.org) and a coding agent.

```sh
npm install -g https://github.com/thebinij/AI-QA-Tester/releases/latest/download/ai-qa.tgz
qa setup
```

Run the same two commands to update. Your projects and results stay.

## Test your app

**1. Open the dashboard:** http://127.0.0.1:4600

```sh
qa serve
```

**2. Add your app** with the button "Add a project". The dashboard then shows the command that stores the test password. Run it in your terminal: it also asks you to approve the address.

**3. Ask your agent**, in a new session:

```text
Test the orders page of the project shop.
```

To help it understand your app, add a tutorial first: `qa knowledge add shop <url or file>`. You can also give it a release note: `Test the release note release-2.html for shop.`

**4. Allow changes, if a test needs them.** Tests that only read start at once. For the others, the dashboard shows the command to run in your terminal.

**5. Watch the tests live** in the dashboard, then see the results and videos. You can stop a run there. To repeat tests, press "Run tests": Claude Code runs them in the background.

Use a test environment and a test account with a plain username and password. Single sign-on, one-time codes and captcha are not supported.

## More

- [Guide](docs/guide.md): commands, rules, test cases, and where your data is stored
- [Contributing](CONTRIBUTING.md): run it from source

MIT licensed.
