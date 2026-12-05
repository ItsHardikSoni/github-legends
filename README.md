<div align="center">

# 🏆 GITHUB LEGENDS

### THE GLOBAL DEVELOPER HALL OF FAME

**Discover the world's most influential GitHub developers.**

🌍 Worldwide · 👐 Open source · ⚙️ Daily API-powered updates

[![GitHub stars](https://img.shields.io/github/stars/ItsHardikSoni/github-legends?style=for-the-badge)](https://github.com/ItsHardikSoni/github-legends/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/ItsHardikSoni/github-legends?style=for-the-badge)](https://github.com/ItsHardikSoni/github-legends/network)
[![Leaderboard status](https://img.shields.io/badge/leaderboard-auto--updated-blue?style=for-the-badge)](#-how-the-leaderboard-works)

</div>

---

> **GitHub Legends** is a community-driven project to celebrate developers
> through public GitHub activity, repository popularity, contribution streaks,
> and growth.

## 🏆 Global Leaderboard — Top 10 Only

This README displays the **top 10 developers in each category** from a
discoverable indexed cohort. GitHub's APIs do not expose a complete directory
of every developer, so these rankings describe the indexed dataset, not every
account on GitHub. GitHub Actions refreshes the data daily; the first successful
run will replace the pending rows below with API results.

<!-- GITHUB-LEADERBOARD:STATUS:START -->
| Status | Value |
|---|---|
| Last successful update | Pending first data sync |
| Indexed developers | 0 |
| Candidate discovery | Top 50 by followers + top 50 by public repositories |
| Ranking timezone | UTC |
<!-- GITHUB-LEADERBOARD:STATUS:END -->

### 🔥 All-time Longest Contribution Streak

The longest observed run of consecutive calendar days with at least one GitHub
contribution.

<!-- GITHUB-LEADERBOARD:all-time-streak:START -->
| Rank | Developer | Longest streak | Data coverage |
|---:|---|---:|---|
| — | Awaiting first successful sync | — | — |
<!-- GITHUB-LEADERBOARD:all-time-streak:END -->

### ⚡ Current Contribution Streak

Consecutive contribution days ending today or yesterday (UTC), according to
the published calculation rules.

<!-- GITHUB-LEADERBOARD:current-streak:START -->
| Rank | Developer | Current streak | Last contribution |
|---:|---|---:|---|
| — | Awaiting first successful sync | — | — |
<!-- GITHUB-LEADERBOARD:current-streak:END -->

### ⭐ Most Total Repository Stars

The sum of stars across a developer's public repositories, including forks.
Fork-exclusive stars may be reported separately in the methodology or a future
release.

<!-- GITHUB-LEADERBOARD:stars:START -->
| Rank | Developer | Total stars | Public repositories |
|---:|---|---:|---:|
| — | Awaiting first successful sync | — | — |
<!-- GITHUB-LEADERBOARD:stars:END -->

### 📅 Highest Contributions in a Year

Total GitHub contributions in the current calendar year (UTC). This is the
same metric as **Most Annual Contributions** and is shown once to avoid
duplicate rankings.

<!-- GITHUB-LEADERBOARD:annual-contributions:START -->
| Rank | Developer | Contributions this year | Year |
|---:|---|---:|---:|
| — | Awaiting first successful sync | — | — |
<!-- GITHUB-LEADERBOARD:annual-contributions:END -->

### 👥 Most Followers

Public GitHub follower count at the time of the last successful profile sync.

<!-- GITHUB-LEADERBOARD:followers:START -->
| Rank | Developer | Followers | Profile |
|---:|---|---:|---|
| — | Awaiting first successful sync | — | — |
<!-- GITHUB-LEADERBOARD:followers:END -->

### 📦 Most Public Repositories

The number of public repositories owned by a developer. This is the same
metric as **Most Repositories** and is shown once to avoid duplicate rankings.

<!-- GITHUB-LEADERBOARD:public-repositories:START -->
| Rank | Developer | Public repositories | Profile |
|---:|---|---:|---|
| — | Awaiting first successful sync | — | — |
<!-- GITHUB-LEADERBOARD:public-repositories:END -->

### 🏅 Overall GitHub Legends

A composite score across normalized category metrics. This score is separate
from the individual category records and does not replace them.

<!-- GITHUB-LEADERBOARD:overall:START -->
| Rank | Developer | Overall score / 100 | Profile |
|---:|---|---:|---|
| — | Awaiting first successful sync | — | — |
<!-- GITHUB-LEADERBOARD:overall:END -->

### 🚀 Rising Developers

Developers with the strongest recent growth in stars and contribution
activity. Growth is measured between comparable snapshots; new or incomplete
records are excluded until enough history exists.

<!-- GITHUB-LEADERBOARD:rising:START -->
| Rank | Developer | Recent star growth | Contribution growth |
|---:|---|---:|---:|
| — | Awaiting first successful sync | — | — |
<!-- GITHUB-LEADERBOARD:rising:END -->

## 📌 Categories and Metric Definitions

The requested categories include three pairs that describe the same
underlying metric:

- **Most total repository stars / Most repository stars** → one stars
  leaderboard.
- **Highest contributions in a year / Most annual contributions** → one
  annual contributions leaderboard.
- **Most repositories / Most public repositories** → one public repositories
  leaderboard.

They are consolidated above so the README does not show duplicate rankings.
All requested categories are represented.

## ⚙️ How the Leaderboard Works

The daily GitHub Actions workflow:

1. Discover up to 50 public accounts sorted by followers and up to 50 sorted
   by public repository count using GitHub user search.
2. Fetch public profiles and repositories using the GitHub REST API.
3. Fetch public contribution calendars by year using the GitHub GraphQL API.
4. Calculate metrics with documented, deterministic rules.
5. Validate and store records with collection timestamps and data-coverage
   metadata.
6. Rank developers independently for each category.
7. Generate this README with the top 10 entries per category.
8. Update automatically through scheduled GitHub Actions.

The workflow uses GitHub Actions' automatically provided `GITHUB_TOKEN`; no
personal access token or external database secret is required. The token is
limited to repository contents write permission so the workflow can commit
the generated README and history.

### Data Coverage and Fairness

- This is an **indexed-dataset leaderboard**, not a claim to have enumerated
  every GitHub account.
- GitHub does not provide a complete global endpoint for discovering every
  developer. The indexed cohort is limited to accounts found through the two
  user-search queries above.
- A missing contribution day must not be treated as zero unless that date was
  successfully collected.
- Longest streaks are calculated from public contribution-calendar days
  available from the account creation date; missing calendar dates are never
  silently treated as zero.
- Contribution counts are GitHub contribution-calendar counts, not simply
  commit counts.
- Public repository stars are snapshots and can change.
- Public profile location is self-reported and is not used to determine
  eligibility for this worldwide leaderboard.
- Deleted, renamed, suspended, or unavailable accounts are reconciled during
  refreshes.
- Developers can request correction or removal through an issue.

## 🧮 Ranking Methodology

Each category is ranked by its own metric:

| Category | Primary sort |
|---|---|
| All-time longest streak | Longest verified or observed consecutive-day count |
| Current streak | Current consecutive-day count |
| Repository stars | Sum of public repository stars |
| Annual contributions | Calendar-year contribution count |
| Followers | Public follower count |
| Public repositories | Public repository count |
| Overall legends | Composite normalized score |
| Rising developers | Recent growth score |

The **overall score** uses a separate formula. The initial version uses:

- Repository stars: 40%
- Annual contributions: 30%
- Longest streak: 20%
- Followers: 10%

Each component is normalized against the indexed dataset (maximum value = 100)
before weighting. Category winners are always determined by their category's
raw metric.

The **rising developers** ranking compares star and annual contribution
increases with a snapshot from approximately 30 days earlier. Both increases
are normalized against the indexed dataset and weighted equally. A rising
ranking is withheld until a comparable snapshot is available.

## 🗓️ Update Schedule

GitHub Actions refreshes the data after pushes to `main` and requests a
scheduled refresh once per day. Scheduled workflows may be delayed, so the
timestamp above reflects the last successful update rather than a guaranteed
execution time. A manual run is also available from the repository's
**Actions** tab.

## 🤝 Contributing

Contributions are welcome! You can help by:

- Improving developer discovery coverage.
- Fixing data validation or calculation bugs.
- Improving API efficiency and rate-limit handling.
- Adding tests for ranking and streak calculations.
- Reporting incorrect records with supporting public evidence.
- Improving documentation and accessibility.

Please open an issue before proposing changes to ranking methodology.

## 🔐 Privacy, Security, and Responsible Use

- Only public GitHub information is intended for collection.
- Never commit personal access tokens or other secrets. The workflow uses
  GitHub Actions' automatically provided token.
- Do not attempt to infer private activity or collect private repository data.
- Respect GitHub API terms, rate limits, and applicable policies.
- Provide a clear correction and opt-out process.

## 🛠️ Technology

`JavaScript` · `Node.js` · `GitHub REST API` · `GitHub GraphQL API` ·
`GitHub Actions` · `Node.js test runner` · `JSON snapshots`

## 📚 Data Sources

- [GitHub REST API documentation](https://docs.github.com/en/rest)
- [GitHub GraphQL API documentation](https://docs.github.com/en/graphql)
- [GitHub contribution calendar](https://docs.github.com/en/graphql/reference/objects#contributioncalendar)
- [GitHub Actions documentation](https://docs.github.com/en/actions)

---

<div align="center">

**🏆 Celebrating open source. Recognizing developers. Building community.**

Made with ❤️ by the open-source community.

</div>
