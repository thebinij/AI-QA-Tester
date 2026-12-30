# Contributing

```sh
git clone https://github.com/thebinij/AI-QA-Tester.git
cd AI-QA-Tester
npm install
npx playwright-cli install-browser chromium
npm test
```

`npm test` checks the types, runs the linter (`npm run lint`, rules in `.oxlintrc.json`) and then the tests. It takes about 6 minutes: it drives a real browser against a small local app. GitHub runs it on Linux and macOS for every pull request.

Run a command from source with `node src/cli.ts --help`. To try things without touching your own projects:

```sh
AI_QA_HOME=/tmp/qa AI_QA_CONFIG=/tmp/qa-config node src/cli.ts project list
```

To install your own copy: `npm run build && npm install -g .`

[ai-docs/CODEBASE.md](ai-docs/CODEBASE.md) shows where everything is.

## Release

1. Set the version, for example `npm version 0.1.0-alpha.4 --no-git-tag-version`, and merge it.
2. When the tests on `main` have passed, tag that commit with the same version: `git tag v0.1.0-alpha.4 && git push origin v0.1.0-alpha.4`
3. Install it from the public link in an empty home folder, and once over the version before it.

GitHub then builds the package and publishes it. The install command in the README always gets the newest release. Alpha versions are published as normal releases, because GitHub's "latest" link skips pre-releases.
