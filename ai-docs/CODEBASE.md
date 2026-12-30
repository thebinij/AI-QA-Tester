# Codebase map for AI sessions

Read this instead of opening every source file. It says where things are; the code says how they work. If the two disagree, trust the code and fix this file.

History and reasons are in `ai-docs/LOG.md`. Both files are public: no private project names, addresses or data.

## Folders

```
src/                 TypeScript source, run directly by Node 24
  skill/SKILL.md     what the agent is taught; the build copies it to dist/
tests/               tests, run with npm test
  core.test.ts       everything except the browser
  browser.test.ts    qa browser, with a real browser
  run.test.ts        whole runs, with a real browser
  server.test.ts     the dashboard
  shop.ts            small local web app for the browser tests
docs/guide.md        details for users; the README stays short
.github/workflows/   test.yml runs all tests; release.yml builds the package for a version tag
dist/                build output, ignored by Git; the installed qa command runs it
ai-docs/             this map and the change log
tsconfig.json        type check for src and tests
.oxlintrc.json       linter rules
tsconfig.build.json  build of src into dist
```

User data is outside the repository: see "Where your data lives" in `README.md`.

## Source files

| File | Does | Main exports |
|---|---|---|
| `cli.ts` | Reads the command line, calls the other files, prints. Holds the help text and the `COMMANDS` table | none |
| `types.ts` | Shared types, statuses, write actions, user errors, name check | `CaseResult`, `Report`, `STATUSES`, `ACTIONS`, `UserError`, `need`, `checkName` |
| `paths.ts` | Workspace, secrets and project folders | `VERSION`, `workspace`, `secretsDir`, `projectDir` |
| `db.ts` | Opens `qa.db`, runs `MIGRATIONS`, transactions | `openDb`, `transaction` |
| `projects.ts` | Creates, loads and checks `project.yaml` | `addProject`, `loadProject`, `checkProject`, `changeProject`, `removeProject`, `approveSettings`, `needSettings`, `missingRoles` |
| `secrets.ts` | Stores test passwords; finds them in text | `getSecrets`, `setSecret`, `removeSecrets`, `containsSecret` |
| `terminal.ts` | Questions to a person; refuses without a terminal | `requireTerminal`, `ask`, `confirm` |
| `rules.ts` | Strict `rules.yaml` reader, additions and changes by weight of their source, differences | `parseRules`, `loadRules`, `addDraft`, `diffRules`, `replaceRules` |
| `approvals.ts` | Saves and compares hashes of approved content, for any kind of item | `approve`, `isApproved` |
| `knowledge.ts` | Adds documents and pages, extracts text, searches | `addSource`, `listSources`, `readText`, `refreshSources`, `search` |
| `memory.ts` | Notes about the app: whole files or single facts with source and date; what to clean up | `saveMemory`, `readMemory`, `addFact`, `fixFact`, `reviewMemory`, `existingMemory`, `listFacts`, `linksOf`, `HEADINGS`, `APP_HEADINGS` |
| `ways.ts` | Proven ways: the steps of passed cases, and which may be kept | `saveWay`, `knownWay`, `breakWay`, `forgetWay`, `listWays`, `isReference` |
| `brief.ts` | The text an agent gets before it works on some modules | `brief` |
| `releases.ts` | Recognises a release note by its text; finds earlier runs | `fingerprint`, `linkRelease`, `earlierRuns` |
| `plan.ts` | Creates the one plan per release note | `makePlan` |
| `agents.ts` | Installs the skill for each agent, recommends permission rules, checks the computer | `installSkill`, `findAgents`, `guide`, `denyRules`, `missingDenyRules`, `doctor` |
| `browser.ts` | Logs in, blocks writes, runs the allowed browser commands. Logs API calls, reads elements, records video | `openBrowser`, `browse`, `closeBrowser`, `closeAllBrowsers`, `livePicture`, `startCase`, `caseCalls`, `endCase`, `readElement`, `showCheck`, `lastingName`, `testBrowser`, `installBrowser`, `Session` |
| `cases.ts` | Reads, drafts and approves `releases/<release>/cases.json`; test data | `parseCases`, `loadCases`, `draftCases`, `approveCase`, `caseApproved`, `caseReady`, `testData`, `fillIn`, `takeOut` |
| `checks.ts` | Compares page text with a check. No browser, no database | `Check`, `compare`, `readNumber` |
| `runner.ts` | The life of a run and its cases | `startRun`, `activeRun`, `startCase`, `act`, `repeatCase`, `readBefore`, `checkCase`, `endCase`, `finishRun`, `stopRun`, `openSession`, `status` |
| `judge.ts` | Decides status, confidence and verdict from API calls | `judge`, `verdict`, `relevantCalls`, `pathPattern` |
| `validate.ts` | Checks a run before and after | `validateRequest`, `validateResult` |
| `runs.ts` | Saves, imports, lists and loads runs; the summary compared with the run before | `summaryOf`, `saveRun`, `importRun`, `listRuns`, `loadRun`, `writeSummary` |
| `server.ts` | The dashboard: pages, media, Stop, and running in the background | `serve`, `running`, `startBackground`, `stopBackground` |
| `forms.ts` | The dashboard's pages to add, change and delete a project, and to edit what the agent knows | `memoryPage`, `changeMemory`, `newProject`, `settings`, `createProject`, `saveSettings`, `deleteProject` |
| `launcher.ts` | Starts and stops Claude Code in the background for the Run button, with a fixed list of allowed commands | `launch`, `stopAgent`, `agentOf`, `needAgent` |
| `todo.ts` | What is waiting for the developer, with the command; what can be run | `waiting`, `runnable` |
| `video.ts` | Makes a video short: gives waiting frames less time inside the WebM file. No encoder | `FPS`, `shortTime`, `retime` |
| `report.ts` | Builds the summary page, removes old videos | `render`, `changes`, `prunePassed`, `dropOldVideos` |
| `html.ts` | Visible text from HTML; escaping; the shared page style | `textItems`, `escapeHtml`, `page`, `tag`, `statusWord`, `count`, `when` |

## How the files depend on each other

- `cli.ts` is the only entry point. No other file imports it.
- `types.ts` imports nothing. `paths.ts` imports only `types.ts`.
- `judge.ts` and `validate.ts` do not touch the database.
- `plan.ts` uses `releases.ts`. `runs.ts` uses `report.ts`.

The examples in `SKILL.md` are tested: they must stay valid drafts, and its commands must be in `HELP`.

## Main flows

- **Rules:** need no approval. `qa draft rules` calls `addDraft`, which adds, or changes a rule if the new source weighs at least as much (owner, then documents, then `observed`). Refused while a run is active. The old file goes to `memory_history`. A pass with only `observed` rules gets low confidence.
- **Proven way:** `act`, `readBefore` and `checkCase` add each step that worked to `case_attempts.steps`, with a lasting locator and `{{placeholders}}`. `endCase` saves them with `saveWay` if the case passed. `repeatCase` runs them through the same functions and stops at the first step or check that does not work.
- **Case approval:** only cases with an `action` need it (`caseReady`).
- **Settings:** `protectedSettings` in `projects.ts` lists what a person approves per environment. `needSettings` refuses the login, starting a run or case, browser commands and checks. Blocking a case and finishing a run always work.
- **Knowledge:** file or page, then text, then passages of about 800 characters in the `knowledge_text` table.
- **Memory:** `saveMemory` rejects stored secrets, missing headings and files over 150 lines. It keeps the old version in `memory_history`. `addFact` and `fixFact` change one line, `- text [source, date]`, and go through `saveMemory`. `reviewMemory` only reports (full, old, repeated, document changed, not learned yet); the agent decides. `qa run finish` prints it.
- **Verdict:** `judge` keeps only the module's own API calls and applies the status rules. `verdict` gives HOLD unless every case is PASS and there are no gaps. Imported runs keep the verdict in their file.
- **Run:** `startRun` copies the cases into `runs.plan`, so later edits of the file do not matter. `startCase` checks approvals, opens video and allows writes only if the case has an `action`. `checkCase` reads the page itself. `endCase` builds the status from the checks and calls `judge`. `finishRun` runs `validateResult` and writes the summary.
- **Video:** `act` and `checkCase` note each step with its clock time in `case_attempts.moments`. `endCase` calls `shorten`, which speeds up everything between the steps and saves `clip` in the result: what happens at which second, and where the case got stuck. No screenshots are saved. A result without its video becomes a gap, so the run is on hold.
- **Dashboard:** `serve` builds each page on the server. `/app.js` fetches the page again every second while it is marked `data-live`. It keeps the choice of each `select` and `details` that has an `id`. `live.png` is a new screenshot of the open case for each request, never saved with the run, and only after the first action, so the login is not shown. A finished run shows the same page as `summary.html`. `dashboard.json` in the workspace holds the process ID and port of the background dashboard. `qa serve` and `qa setup` replace one from another version.
- **Delete a project:** `removeProject` copies the database and moves the folder to `removed/`, then deletes the rows and passwords. The dashboard can call it because it can be undone. Approvals and passwords stay in the terminal.
- **Report:** `qa report` loads a run from the database and writes `summary.html` in the run's folder.

- **Browser:** `openBrowser` writes a config file with the password (mode 600, deleted after login), finds the login form by its labels, or on the approved address by its password field, logs in, then blocks writes for the whole browser context. `browse` checks the command against `COMMANDS`, and the page's address before and after it. Page snapshots go to `<project>/.browser/<session>/`, deleted on close.

## Database tables

`projects`, `runs`, `case_results`, `case_attempts` (one row per try; the open one has no `finished_at`), `check_results`, `approvals`, `releases`, `memory_history` (also old `rules.yaml` files), `knowledge_text` (search index), `ways`.

## Where to change what

| To | Change |
|---|---|
| Add a command | A function in `cli.ts`, its entry in `COMMANDS`, `HELP`, `docs/guide.md` if users need it, and `SKILL.md` if the agent uses it |
| Add a command option | `parseFlags` in `cli.ts` |
| Add a table or column | A new entry in `MIGRATIONS` in `db.ts` |
| Allow another browser command | `COMMANDS` in `browser.ts`. Never one that runs scripts or changes requests |
| Add a `rules.yaml` key | `Rules` type, `parseRules`, `addDraft` and `diffRules` in `rules.ts` |
| Tell the agent something more before it works | `brief.ts` |
| Add a `project.yaml` key | `Project` type, `checkProject` and `addProject` in `projects.ts`; existing files without the key must still load. If it affects safety or proof, add it to `protectedSettings` |
| Add a project setting to the dashboard | `edit` and `saveSettings` in `forms.ts` |
| Support another agent | `FOLDERS` in `agents.ts` |
| Add a document type | `TYPES` and `toText` in `knowledge.ts` |
| Change a verdict rule | `judge.ts`, with a test |
| Add a kind of check | `Check` and `compare` in `checks.ts`, `CHECK_KEYS` and `parseCases` in `cases.ts`, and a wrong-value case in `run.test.ts` |
