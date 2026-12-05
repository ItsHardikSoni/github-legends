import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  calculateContributionMetrics,
  getLeaderboards,
  replaceMarkerRegion,
  selectTop,
  updateLeaderboard,
} from './update-leaderboard.mjs';

test('calculates rolling contributions and streaks across a year boundary', () => {
  const days = new Map([
    ['2024-12-30', 1],
    ['2024-12-31', 2],
    ['2025-01-01', 1],
    ['2025-01-02', 3],
  ]);

  const result = calculateContributionMetrics(days, '2024-12-30T00:00:00Z', '2025-01-02');

  assert.equal(result.longestStreak, 4);
  assert.equal(result.contributionsLast365Days, 7);
});

test('rejects contribution calendars with missing dates', () => {
  assert.throws(
    () => calculateContributionMetrics(new Map(), '2025-01-01T00:00:00Z', '2025-01-02'),
    /Contribution calendar is incomplete/,
  );
});

test('counts exactly 365 days of activity, including the cutoff and today', () => {
  const days = new Map();
  for (
    let date = '2024-12-31';
    date <= '2026-01-01';
    date = new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000)
      .toISOString()
      .slice(0, 10)
  ) {
    days.set(date, 0);
  }
  days.set('2024-12-31', 100);
  days.set('2025-01-01', 200);
  days.set('2025-01-02', 2);
  days.set('2026-01-01', 3);

  const result = calculateContributionMetrics(days, '2024-12-31T00:00:00Z', '2026-01-01');

  assert.equal(result.contributionsLast365Days, 5);
});

test('selects no more than ten leaders and breaks ties by login', () => {
  const users = Array.from({ length: 12 }, (_, index) => ({
    login: `developer-${String(12 - index).padStart(2, '0')}`,
    stars: index < 2 ? 100 : 50,
  }));

  const result = selectTop(users, (user) => user.stars);

  assert.equal(result.length, 10);
  assert.deepEqual(result.slice(0, 2).map((user) => user.login), ['developer-11', 'developer-12']);
});

test('ranks developers independently and sums stars across their public repositories', () => {
  const users = [
    { login: 'star-champ', followers: 1, public_repos: 2, repositoryStarsComplete: true, contributions: { longestStreak: 1, contributionsLast365Days: 10 } },
    { login: 'repo-king', followers: 2, public_repos: 500, repositoryStarsComplete: true, contributions: { longestStreak: 2, contributionsLast365Days: 20 } },
    { login: 'streak-champ', followers: 3, public_repos: 3, repositoryStarsComplete: true, contributions: { longestStreak: 100_000, contributionsLast365Days: 30 } },
    { login: 'contribution-legend', followers: 4, public_repos: 4, repositoryStarsComplete: true, contributions: { longestStreak: 4, contributionsLast365Days: 100_000 } },
    { login: 'influencer', followers: 1_500, public_repos: 5, repositoryStarsComplete: true, contributions: { longestStreak: 5, contributionsLast365Days: 50 } },
    { login: 'incomplete-star-champ', followers: 5, public_repos: 100, repositoryStarsComplete: false, contributions: { longestStreak: 6, contributionsLast365Days: 60 } },
    { login: 'inactive-user', followers: 1_000_000, public_repos: 1_000_000, repositoryStarsComplete: true, contributions: { longestStreak: 1_000_000, contributionsLast365Days: 0 } },
  ];
  const repositories = [
    { owner: { login: 'star-champ' }, stargazers_count: 100_000 },
    { owner: { login: 'star-champ' }, stargazers_count: 100_000 },
    { owner: { login: 'repo-king' }, stargazers_count: 10_000 },
    { owner: { login: 'streak-champ' }, stargazers_count: 1 },
    { owner: { login: 'contribution-legend' }, stargazers_count: 2 },
    { owner: { login: 'influencer' }, stargazers_count: 3 },
    { owner: { login: 'incomplete-star-champ' }, stargazers_count: 300_000 },
    { owner: { login: 'inactive-user' }, stargazers_count: 1_000_000 },
  ];

  const leaderboards = getLeaderboards(users, repositories);

  assert.equal(leaderboards.stars[0].login, 'star-champ');
  assert.equal(leaderboards.stars[0].totalRepositoryStars, 200_000);
  assert.equal(leaderboards.stars.some(user => user.login === 'incomplete-star-champ'), false);
  for (const board of Object.values(leaderboards)) {
    assert.equal(board.some(user => user.login === 'inactive-user'), false);
  }
  assert.equal(leaderboards['public-repositories'][0].login, 'repo-king');
  assert.equal(leaderboards['all-time-streak'][0].login, 'streak-champ');
  assert.equal(leaderboards['rolling-contributions'][0].login, 'contribution-legend');
  assert.equal(leaderboards.followers[0].login, 'influencer');
});

test('replaces only the requested README marker region', () => {
  const readme = 'before\n<!-- GITHUB-LEADERBOARD:STATUS:START -->old<!-- GITHUB-LEADERBOARD:STATUS:END -->\nafter';
  const updated = replaceMarkerRegion(readme, 'status', 'new data');

  assert.match(updated, /before\n<!-- GITHUB-LEADERBOARD:STATUS:START -->\nnew data\n<!-- GITHUB-LEADERBOARD:STATUS:END -->\nafter/);
});

test('fetches API data and renders the first leaderboard snapshot', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'github-legends-'));
  const originalFetch = globalThis.fetch;
  const now = new Date('2026-04-15T12:00:00.000Z');
  const requests = [];

  try {
    const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
    await writeFile(path.join(root, 'README.md'), readme);

    globalThis.fetch = async (input, options = {}) => {
      const url = new URL(input);
      requests.push({ url, options });

      if (url.pathname === '/search/users') {
        return Response.json({
          incomplete_results: false,
          items: [
            { login: 'sample-dev', type: 'User' },
            { login: 'zlarge-dev', type: 'User' },
          ],
        });
      }

      if (url.pathname === '/users/sample-dev' || url.pathname === '/users/zlarge-dev') {
        const isLargeAccount = url.pathname.endsWith('/zlarge-dev');
        return Response.json({
          login: isLargeAccount ? 'zlarge-dev' : 'sample-dev',
          name: isLargeAccount ? 'Large Developer' : 'Sample Developer',
          created_at: '2025-01-01T00:00:00Z',
          followers: 123,
          public_repos: isLargeAccount ? 1_001 : 2,
        });
      }

      if (url.pathname === '/users/sample-dev/repos') {
        return Response.json([
          {
            owner: { login: 'sample-dev' },
            name: 'sample-repo',
            full_name: 'sample-dev/sample-repo',
            html_url: 'https://github.com/sample-dev/sample-repo',
            stargazers_count: 42,
            forks_count: 3,
            language: 'JavaScript',
            private: false,
          },
          {
            owner: { login: 'sample-dev' },
            name: 'top-repo',
            full_name: 'sample-dev/top-repo',
            html_url: 'https://github.com/sample-dev/top-repo',
            stargazers_count: 97,
            forks_count: 10,
            language: 'TypeScript',
            private: false,
          },
          {
            owner: { login: 'sample-dev' },
            name: 'private-repo',
            stargazers_count: 100_000,
            private: true,
          },
        ]);
      }

      if (url.pathname === '/graphql') {
        const { query } = JSON.parse(options.body);
        const aliases = [...query.matchAll(/(\w+): user\(login: "([^"]+)"\)/g)];
        if (aliases.length > 1) {
          return new Response('temporary gateway timeout', {
            status: 504,
            headers: { 'retry-after': '0' },
          });
        }

        const [, from] = query.match(/from: "(\d{4}-\d{2}-\d{2})T/);
        const [, to] = query.match(/to: "(\d{4}-\d{2}-\d{2})T/);
        const data = Object.fromEntries(
          aliases.map(([, alias, login]) => {
            const contributionDays = [];
            for (let date = from; date <= to; date = new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10)) {
              const contributionCount = {
                '2025-06-01': 1,
                '2025-06-02': 1,
                '2026-04-14': 1,
                '2026-04-15': 2,
              }[date] ?? 0;
              contributionDays.push({
                date,
                contributionCount: login === 'sample-dev' ? contributionCount : 0,
              });
            }
            return [alias, {
              login,
              contributionsCollection: {
                contributionCalendar: { weeks: [{ contributionDays }] },
              },
            }];
          }),
        );

        return Response.json({ data });
      }

      throw new Error(`Unexpected mocked GitHub request: ${url}`);
    };

    await updateLeaderboard({ token: 'test-token', root, now });

    const updatedReadme = await readFile(path.join(root, 'README.md'), 'utf8');

    assert.match(
      updatedReadme,
      /Last successful update \| 2026-04-15 12:00 UTC/
    );

    assert.match(
      updatedReadme,
      /\| 1 \| \[Sample Developer \(@sample-dev\)\]\(https:\/\/github.com\/sample-dev\) \| 2 days \| 2025-01-01 to current \|/
    );

    const starsSection = updatedReadme.match(
      /<!-- GITHUB-LEADERBOARD:stars:START -->([\s\S]*?)<!-- GITHUB-LEADERBOARD:stars:END -->/
    );

    assert.ok(starsSection, 'Repository Stars Champion section should exist');

    assert.match(
      starsSection[1],
      /\| 1 \| \[Sample Developer \(@sample-dev\)\]\(https:\/\/github.com\/sample-dev\) \| 139 \| Public profile \|/
    );

    assert.match(updatedReadme, /\| Indexed active public repositories \| 2 \|/);
    assert.match(updatedReadme, /\| Active developers \| 1 \|/);
    assert.match(updatedReadme, /\| Active developers with complete repository-star coverage \| 1 \|/);
    assert.match(updatedReadme, /\| Contribution window \| 2025-04-16 through 2026-04-15 UTC \(365 days\) \|/);
    assert.match(updatedReadme, /\| Activity requirement \| At least one contribution in this window \|/);
    const contributionsSection = updatedReadme.match(
      /<!-- GITHUB-LEADERBOARD:rolling-contributions:START -->([\s\S]*?)<!-- GITHUB-LEADERBOARD:rolling-contributions:END -->/
    );
    assert.match(contributionsSection[1], /\| 1 \| \[Sample Developer \(@sample-dev\)\]\(https:\/\/github.com\/sample-dev\) \| 5 \|/);
    assert.doesNotMatch(updatedReadme, /Large Developer/);
    assert.doesNotMatch(updatedReadme, /private-repo/);
    assert.doesNotMatch(updatedReadme, /GITHUB-LEADERBOARD:(?:current-streak|overall|rising):START/);
    assert.equal(
      requests.some(({ url }) => url.pathname === '/users/zlarge-dev/repos'),
      false,
    );

    assert.equal(
      requests.filter(({ url }) => url.pathname === '/graphql').length,
      12
    );
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});
