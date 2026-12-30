# Change log for AI sessions

Newest entry first. Do not load it by default: search it when you need to know why something is as it is.

Add one entry per finished feature, fix or decision, at most 10 lines:

    ## YYYY-MM-DD: <title>
    - Changed: <files, and what is different>
    - Why: <the reason, or the owner's decision>
    - Tested: <what was run and the result>
    - Open: <what is not done or not checked>

This file is public. Never write passwords, real data or private project names here. Correct a wrong entry with a new one.

---

## 2026-12-30: Rules that grow, proven ways, and an editable memory
- Changed: rules and cases that only read need no approval. `qa brief`, `qa case repeat`, table `ways`, `[[module]]` links, and a dashboard page where each note can be changed. `qa rules approve` only says that it is no longer needed. Its tests were replaced.
- Why: the owner's decision. The tester must find its own way, learn from the developer's words, and not pay twice for finding the same steps.
- Kept: approval of the address and login settings, and of cases that change data. A person allows all such cases with one answer.
- Safety: a weaker source cannot replace a stronger one, rules are frozen during a run, `observed` rules give low confidence, and steps by position are not saved for cases that change data.
- Tested: a real create repeated with new data, a renamed button, and an app that became wrong (still FAIL).

## 2026-12-30: The login form is found without settings
- Changed: `openBrowser` uses the labels if they match. Otherwise it takes the visible password field, the text field before it and the login button after it, only on the approved address.
- Why: the owner's decision, after the first real app had another label. Nobody should have to configure this.
- Also: `qa browser ... calls` lists the API calls. Without it, an agent could not find the paths of a module.
- Tested: with labels that match nothing, a search box before the form and a "Show password" button. Also on a real app.

## 2026-12-30: Memory that is corrected and kept clean
- Changed: `qa memory add | fix | forget | review` and `qa knowledge show`. `app.md` is now the overview of the whole app. The dashboard has a page with the notes. `qa run finish` lists what to clean up. The background agent may use the memory commands.
- Why: the owner wants the agent to learn an app from its tutorials, correct itself, and prune, as Hermes Agent does. Taken from there: small facts, a visible limit, an error when full instead of silent deletion, no duplicates. Added for testing: source and date of each fact.
- Open: no agent has used it yet. Whether two facts contradict each other is left to the agent.

## 2026-12-30: Login page that loads late, or has other labels
- Changed: `openBrowser` waits up to 20 seconds for the login form. If a label does not match, the message lists the fields and buttons that are there.
- Why: found on the first real app. The old code looked once, at once, and said only that the field was not usable.
- Tested: the login form of the test shop now appears 1.5 seconds late. Without the change, even correct labels failed.

## 2026-12-30: Run button and live view
- Changed: added `src/launcher.ts`. The dashboard starts approved cases with `claude -p`, stops the agent with the run, and offers to continue when the agent ends early. The live page shows the browser and the last actions.
- Why: the owner wants to run, stop and watch tests in the browser. The agent runs with `--restricted` and an allow list, because nobody is there to answer permission questions.
- Tested: with a stand-in for Claude Code, and a real browser.
- Open: not tried with the real Claude Code. The list of started agents is lost when the dashboard restarts. No queue: a fourth run is refused.

## 2026-12-30: Project settings need approval
- Changed: address, production mark, login labels, `api_prefix` and `session_api` are approved per environment, with `qa project approve` or while storing a password. Any change cancels the approval.
- Why: an agent can edit `project.yaml` or call the dashboard. It could have sent the password to another address, or allowed itself to write.
- Open: projects from alpha 1 need one approval after the upgrade. The questions were not tried in a real terminal.

## 2026-12-30: Projects in the dashboard, and gaps for new users
- Changed: the dashboard adds projects, edits their settings and deletes them (`src/forms.ts`). Added `qa project remove` and `qa --version`. `qa setup` prints missing Claude Code permission rules. An upgrade replaces the old background dashboard. A broken `project.yaml` no longer stops the whole dashboard. All tests run on GitHub, on Linux and macOS.
- Why: the owner wants basic project work in the browser. Passwords and approvals are not possible there, because an agent could call the dashboard's address too. Deleting moves the project to `removed/`, for the same reason.
- Open: restoring a deleted project is manual.

## 2026-12-30: Easy install for other developers
- Changed: added `qa setup`, a release workflow, `docs/guide.md` and `CONTRIBUTING.md`. The README is now only install and first test. `qa project add` asks for the test login. `prepare` became `prepack`, so installing the package runs no script.
- Why: new users should not need the source code. The package comes from GitHub Releases, because that needs no npm account.
- Open: the install address works only after the first version tag is pushed. The workflow was not run yet. Only macOS was tried.

## 2026-12-30: Dashboard, full summary, and more agents
- Changed: added `src/server.ts` and `src/todo.ts`, `qa serve` (in the background, `qa serve stop`), `qa guide`, and `qa install-skill codex | opencode`. The summary now shows the reasons for a hold, changes since the last run, failed cases first, time and test data.
- Why: plain pages from Node's own HTTP server instead of React and Fastify: three screens need no build and no new dependency. Approving stays in the terminal, because an agent could call the dashboard's address too. The dashboard shows the command instead.
- Tested: a run was watched live in a browser and stopped from it. Requests with a foreign Host or Origin, and files outside a run, are refused.
- Open: Codex and opencode were not tried. Codex may ask for permission, because `qa` writes outside the project folder and uses the network. Replays are not built.

## 2026-12-30: One bad cases file no longer hides the rest
- Changed: `waiting` in `src/todo.ts` reports an unreadable `cases.json` as one item and goes on. Before, the dashboard showed only the error for that project.
- Tested: a new test in `tests/server.test.ts` failed before the fix. It covers an object, broken JSON and an empty case.

## 2026-12-30: Agent skill, `qa install-skill` and `qa doctor`
- Changed: added `src/skill/SKILL.md`, `src/agents.ts` and the two commands. The build copies the skill to `dist/`.
- Why: `qa install-skill` prints the permission rules and does not edit `settings.json`, because that file belongs to the developer.
- Tested: the skill's examples pass the real draft commands, and every `qa` command it names is in the help. `qa doctor` opened a browser and recorded video.
- Open: no agent has followed the skill in a real session yet. Permission rules do not stop every shell command from reading a file.

## 2026-12-30: `qa run` and `qa case`
- Changed: added `src/runner.ts`, `src/cases.ts`, `src/checks.ts` and `tests/run.test.ts`, the commands `qa cases`, `qa case`, `qa run start | status | finish` and `qa draft cases`, and two tables. `judge` now also fails server errors (5xx) and `validate` cases that sent a request.
- Why: approving a case also approves its one write, so no separate permission step is needed. A check counts once per attempt, so an agent cannot try elements until one matches. `absent` reads the whole page, because it is true of any small element.
- Tested: 5 cases with wrong expected values all ended as FAIL. Turning off five guards one at a time each made a test fail. Videos were played in a browser.
- Open: `action` opens all writes during the case, not only that kind. `created_records` lists cases, not record IDs. Test data stays the same on a retry, so a retried create may be refused as a duplicate. Not tried on a real app.

## 2026-12-30: `qa browser`, read-only
- Changed: added `src/browser.ts`, the `qa browser` command, the optional `session_api` key in `project.yaml`, and `tests/browser.test.ts`.
- Why: the browser tool can take a password by name from a config file and hides it in its output, so it is never on a command line. `eval` is not allowed because a script could fake what the page shows.
- Tested: 6 tests with a real browser. Turning off write blocking, the address check or the upload check each made a test fail.
- Open: writes over WebSockets are not blocked. If the password is also a normal word on the page, that word is hidden too. Page checks must allow for this. Each command starts 3 processes, so a click takes about 2 seconds.

## 2026-12-30: Pruning rule
- Changed: leftovers are now removed with every feature. Deleted the temporary install, package, workspace and probe folders.
- Why: the owner wants outdated files and data removed as a habit.
- Tested: every file in the repository was checked; none was a leftover.

## 2026-12-30: Documents for AI sessions
- Changed: added `ai-docs/CODEBASE.md` and this log.
- Why: the owner wants project knowledge that later sessions can reuse, kept in Git.

## 2026-12-30: Phase 2 started, browser unknowns tested
- Changed: added the `@playwright/cli` 0.1.27 dependency and `tests/shop.ts`, a local test app. No `src/` file changed.
- Tested: a throwaway script drove the shop app through `playwright-cli`. Blocking writes with `page.context().route(...)` stayed active across commands, a reload and a new tab. `requests` does not show when a service worker answered, so a page listener is needed.
- Open: `shop.ts` is not used by a test yet. `browser.ts` is not started.

## 2026-12-30: Phase 1 checked for release
- Tested: 11 tests pass. The package was built, installed in a clean folder, and its project, knowledge, draft, plan, import and report commands ran.
- Result: the core works, but it cannot test an app yet, so it is not ready as version 1.
- Open: password entry and approval in a real terminal, and Word files, were not tried.

## 2026-12-30: Dashboard fixes

- A live refresh kept resetting the chosen release and cases, closed "older runs", and left "Running" in the tab title. `app.js` now carries these over; `server.test.ts` checks it in a real browser.
- A refused note keeps the typed text, with the reason beside it. "Add something" is now in each module and offers only the kinds that module accepts.
- "Run tests" is offered only where a run can start: settings approved, a password stored, no active run.
- Removing a note asks first, saving says "Saved.", long notes are shown in full, and statuses and sources are written in words.

## 2026-12-30: Short videos that show where a case got stuck

- Videos were mostly waiting. `video.ts` rewrites the frame times inside the WebM file, because the ffmpeg that comes with the browser cannot cut and join. Every frame stays, so nothing is hidden or encoded again.
- Clicks and checks are framed in the video. A failed or blocked case opens at that moment, and each step links to its own.
- Saved screenshots are gone. The video is the only picture kept, so `video: fail` now also removes the videos of passed cases.
- Videos are 1280 x 720 by default. `video_quality: small` in `project.yaml` gives 960 x 540.
- Framing costs about 1 to 2 seconds for each action and check.
- Only the first tab's video is shortened.

## 2026-12-30: Linter

- oxlint with type-aware rules runs in `npm test`. ESLint was not possible: its TypeScript plugin does not support TypeScript 7 yet.
- Only rules that find mistakes are on. Style rules are not, and no formatter was added.
- Switched off: `consistent-return` (it refuses early returns of a command), `no-unsafe-type-assertion` (database rows and JSON have no types) and `consistent-function-scoping`.
- Its findings were unused or repeated names, unclear types and similar. None changed what AI-QA does.
- In `cli.ts`, commands whose name is also used for a variable end in `Command`.

## 2026-12-30: Agent instructions and docs checked against the code

- The skill covered only release notes, although the README tells people to ask for a page. It now has a table of what to do for each kind of request.
- The skill lists the browser commands and says that a case needs a rule, that the login page cannot be a case, and that only one session should work on a project.
- The guide has a table of common problems.
- `core.test.ts` checks that the skill names every browser command, and none that is refused.
