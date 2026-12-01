# AGENTS.md

This file provides guidance to coding agents when working with code in this repository.

## What This Is

slackjaw is a Slack ↔ XMPP bridge written in TypeScript. It runs as an XMPP component and bridges each Slack channel its Bolt app can see to its own MUC room, with each Slack person speaking from their own XMPP address.

- [README.md](./README.md): what it does
- [docs/setup.md](./docs/setup.md): the Slack app, the XMPP server, configuration and running it
- [docs/features.md](./docs/features.md): how each feature behaves
- [docs/development.md](./docs/development.md): code layout and known gaps

## Slack Skills

Slack skills are pre-installed in `.agents/skills` (and `.claude/skills` for Claude Code). Use them for Slack work. If the [Slack plugin](https://github.com/slackapi/slack-skills-plugin) is installed, prefer its `slack:` skills, such as `slack:block-kit`, which may be newer. To update the pre-installed skills, run `npx --yes skills@1 add slackapi/slack-skills-plugin#<tag> --skill '*' --agent universal --agent claude-code --copy --yes` from this folder, with `<tag>` set to the latest release from https://github.com/slackapi/slack-skills-plugin/releases.

## Before you finish

Run `make test` (`pnpm test`), which builds, lints, and runs the tests. The Makefile follows the fleet's standard targets: `dev`, `build`, `typecheck`, `clean`, `format`. CI runs the same on every PR.

## Code Style

- Kebab-case filenames
- No code comments. Make the code explain itself with clear names, tests, or types. Put the reason for a change in the PR description.
