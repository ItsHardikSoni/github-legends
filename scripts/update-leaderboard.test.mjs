import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  calculateContributionMetrics,
  replaceMarkerRegion,
  selectTop,
  updateLeaderboard,
} from './update-leaderboard.mjs';

test('calculates annual contributions and streaks across a year boundary', () => {
  const days = new Map([
    ['2024-12-30', 1],
    ['2024-12-31', 2],
    ['2025-01-01', 1],
    ['2025-01-02', 3],
  ]);

  const result = calculateContributionMetrics(days, '2024-12-30T00:00:00Z', '2025-01-02');

  assert.equal(result.longestStreak, 4);
  assert.equal(result.currentStreak, 4);
  assert.equal(result.annualContributions, 4);
  assert.equal(result.lastContributionDate, '2025-01-02');
});

test('current streak expires after two contribution-free days', () => {
  const days = new Map([
    ['2025-01-01', 1],
    ['2025-01-02', 0],
    ['2025-01-03', 0],
  ]);

  const result = calculateContributionMetrics(days, '2025-01-01T00:00:00Z', '2025-01-03');

  assert.equal(result.longestStreak, 1);
  assert.equal(result.currentStreak, 0);
  assert.equal(result.lastContributionDate, '2025-01-01');
});

test('rejects contribution calendars with missing dates', () => {
  assert.throws(
    () => calculateContributionMetrics(new Map(), '2025-01-01T00:00:00Z', '2025-01-02'),
    /Contribution calendar is incomplete/,
  );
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
    await mkdir(path.join(root, 'data'));

    globalThis.fetch = async (input, options = {}) => {
      const url = new URL(input);
      requests.push({ url, options });

      if (url.pathname === '/search/users') {
        return Response.json({
          incomplete_results: false,
          items: [{ login: 'sample-dev', type: 'User' }],
        });
      }

      if (url.pathname === '/users/sample-dev') {
        return Response.json({
          login: 'sample-dev',
          name: 'Sample Developer',
          created_at: '2025-01-01T00:00:00Z',
          followers: 123,
          public_repos: 2,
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
          },
          {
            owner: { login: 'sample-dev' },
            name: 'top-repo',
            full_name: 'sample-dev/top-repo',
            html_url: 'https://github.com/sample-dev/top-repo',
            stargazers_count: 97,
            forks_count: 10,
            language: 'TypeScript',
          },
        ]);
      }

      if (url.pathname === '/graphql') {
        const { query } = JSON.parse(options.body);
        const [, from] = query.match(/from: "(\d{4}-\d{2}-\d{2})T/);
        const [, to] = query.match(/to: "(\d{4}-\d{2}-\d{2})T/);
        const contributionDays = [];
        for (let date = from; date <= to; date = new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10)) {
          const contributionCount = {
            '2025-06-01': 1,
            '2025-06-02': 1,
            '2026-04-14': 1,
            '2026-04-15': 2,
          }[date] ?? 0;
          contributionDays.push({ date, contributionCount });
        }

        return Response.json({
          data: {
            u0: {
              login: 'sample-dev',
              contributionsCollection: {
                contributionCalendar: { weeks: [{ contributionDays }] },
              },
            },
          },
        });
      }

      throw new Error(`Unexpected mocked GitHub request: ${url}`);
    };

    await updateLeaderboard({ token: 'test-token', root, now });

    const updatedReadme = await readFile(path.join(root, 'README.md'), 'utf8');
    const history = JSON.parse(await readFile(path.join(root, 'data/leaderboard-history.json'), 'utf8'));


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

    assert.ok(starsSection, 'Starred repositories section should exist');

    assert.match(
      starsSection[1],
      /\| 1 \| \[sample-dev\/top-repo\]\(https:\/\/github.com\/sample-dev\/top-repo\) \| \[@sample-dev\]\(https:\/\/github.com\/sample-dev\) \| 97 \| TypeScript \| 10 \|/
    );

    assert.match(
      starsSection[1],
      /\| 2 \| \[sample-dev\/sample-repo\]\(https:\/\/github.com\/sample-dev\/sample-repo\) \| \[@sample-dev\]\(https:\/\/github.com\/sample-dev\) \| 42 \| JavaScript \| 3 \|/
    );

    assert.doesNotMatch(updatedReadme, /Total stars/);

    assert.equal(
      'totalStars' in history.snapshots[0].users[0],
      false
    );

    assert.equal(history.snapshots.length, 1);

    assert.equal(
      requests.filter(({ url }) => url.pathname === '/graphql').length,
      2
    );
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});
