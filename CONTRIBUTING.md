# Contributing to GitHub Legends

Thank you for helping improve GitHub Legends. Contributions of code,
documentation, tests, and data corrections are welcome.

## Before you start

- Open an issue before changing ranking methodology or adding a new category.
- Search existing issues before reporting a duplicate.
- Keep proposals focused and explain the expected impact.
- Never commit API tokens or private user data.

## Development setup

GitHub Legends requires Node.js 22 or newer.

```bash
npm install
npm test
```

The scheduled workflow provides `GITHUB_TOKEN` automatically. For a local
leaderboard refresh, create a GitHub personal access token and run:

```bash
GITHUB_TOKEN=your_token npm run update-leaderboard
```

Do not commit `.env` files or your token. The example environment file documents
the supported local configuration:

```bash
cp .env.example .env
```

## Making changes

1. Create a branch from the current default branch.
2. Add or update focused tests in `scripts/update-leaderboard.test.mjs`.
3. Run `npm test` and verify the leaderboard command locally when possible.
4. Keep changes to ranking rules, API handling, and README generation consistent.
5. Submit a pull request with a concise summary and testing details.

README leaderboard sections are generated. Update the script rather than editing
only the generated tables. Preserve the `GITHUB-LEADERBOARD:*` marker comments.

## Reporting a correction or opt-out

Use the leaderboard correction issue template and include:

- The affected GitHub account or repository
- The incorrect value and the public evidence
- A link to the relevant public GitHub data
- Whether you are requesting a correction or removal

Removal requests affect only this project's indexed snapshot. GitHub's public
data remains unchanged.

## Pull requests

A good pull request:

- explains why the change is needed
- contains only related changes
- does not weaken eligibility or data-validation rules
- includes tests for logic changes
- does not expose private or sensitive information

By contributing, you agree that your contributions will be licensed under the
MIT License.
