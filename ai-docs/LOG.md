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
