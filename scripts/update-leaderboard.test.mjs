import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  calculateContributionMetrics,
  calculateStarsGainedInRange,
  countRepositoriesCreatedInRange,
  getCalendarYearRange,
  getLeaderboards,
  replaceMarkerRegion,
  selectTop,
  updateLeaderboard,
} from './update-leaderboard.mjs';

test('calendar year starts January 1 and caps the effective end at the supplied UTC date', () => {
  assert.deepEqual(getCalendarYearRange('2026-04-15'), {
    year: 2026,
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    effectiveEndDate: '2026-04-15',
  });
});

test('calendar range transitions automatically from 2026 to 2027 and includes leap year 2028', () => {
  assert.deepEqual(getCalendarYearRange('2026-12-31'), {
    year: 2026,
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    effectiveEndDate: '2026-12-31',
  });
  assert.deepEqual(getCalendarYearRange('2027-01-01'), {
    year: 2027,
    startDate: '2027-01-01',
    endDate: '2027-12-31',
    effectiveEndDate: '2027-01-01',
  });
  assert.deepEqual(getCalendarYearRange('2028-02-29'), {
    year: 2028,
    startDate: '2028-01-01',
    endDate: '2028-12-31',
    effectiveEndDate: '2028-02-29',
  });
});

test('counts January 1 and the effective end date inclusively, without carrying a prior-year streak', () => {
  const days = new Map([
    ['2025-12-30', 1],
    ['2025-12-31', 1],
    ['2026-01-01', 2],
    ['2026-01-02', 1],
    ['2026-01-03', 0],
    ['2026-01-04', 3],
  ]);

  const result = calculateContributionMetrics(days, '2020-01-01T00:00:00Z', '2026-01-04');

  assert.deepEqual(result, {
    contributionsThisYear: 6,
    longestStreak: 2,
    coverageFrom: '2026-01-01',
    dataThrough: '2026-01-04',
    year: 2026,
  });
});

test('includes leap day in the current calendar year contribution total', () => {
  const days = new Map();
  for (
    let date = '2028-01-01';
    date <= '2028-03-01';
    date = new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000)
      .toISOString()
      .slice(0, 10)
  ) {
    days.set(date, 0);
  }
  days.set('2028-01-01', 1);
  days.set('2028-02-28', 2);
  days.set('2028-02-29', 4);
  days.set('2028-03-01', 3);

  const result = calculateContributionMetrics(
    days,
    '2028-01-01T00:00:00Z',
    '2028-03-01',
  );

  assert.equal(result.contributionsThisYear, 10);
  assert.equal(result.longestStreak, 3);
});

test('includes December 31 as the final date of a completed calendar year', () => {
  const days = new Map();
  for (
    let date = '2026-01-01';
    date <= '2026-12-31';
    date = new Date(new Date(`${date}T00:00:00Z`).getTime() + 86_400_000)
      .toISOString()
      .slice(0, 10)
  ) {
    days.set(date, 0);
  }
  days.set('2026-01-01', 1);
  days.set('2026-12-31', 2);

  const result = calculateContributionMetrics(days, '2020-01-01T00:00:00Z', '2026-12-31');

  assert.equal(result.contributionsThisYear, 3);
  assert.equal(result.dataThrough, '2026-12-31');
});

test('rejects contribution calendars missing a current-year date', () => {
  assert.throws(
    () => calculateContributionMetrics(new Map([['2026-01-01', 1]]), '2020-01-01T00:00:00Z', '2026-01-02'),
    /Contribution calendar is incomplete/,
  );
});

test('counts only public repositories created during the inclusive current-year range', () => {
  const repositories = [
    { full_name: 'developer/a', owner: { login: 'developer' }, private: false, created_at: '2025-12-31T23:59:59Z' },
    { full_name: 'developer/b', owner: { login: 'developer' }, private: false, created_at: '2026-01-01T00:00:00Z' },
    { full_name: 'developer/c', owner: { login: 'developer' }, private: false, created_at: '2026-12-05T12:00:00Z' },
    { full_name: 'developer/d', owner: { login: 'developer' }, private: true, created_at: '2026-06-01T00:00:00Z' },
  ];

  assert.equal(
    countRepositoriesCreatedInRange(
      repositories,
      'developer',
      getCalendarYearRange('2026-12-05'),
    ),
    2,
  );
});

test('counts stars gained only within the inclusive current-year range', () => {
  const range = getCalendarYearRange('2026-04-15');
  const history = [
    {
      week: Date.parse('2026-04-12T00:00:00Z') / 1000,
      days: [0, 1, 2, 3, 0, 0, 0],
    },
    {
      week: Date.parse('2025-12-28T00:00:00Z') / 1000,
      days: [0, 0, 0, 5, 7, 0, 0],
    },
  ];

  assert.equal(calculateStarsGainedInRange(history, range), 13);
  assert.equal(
    calculateStarsGainedInRange([{ week: 1, days: [1] }], range),
    null,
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

test('ranks the five achievement categories independently and excludes inactive or duplicate entries', () => {
  const users = [
    { login: 'star-champ', followers: 1, public_repos: 2, repositoryStarsComplete: true, contributions: { longestStreak: 1, contributionsThisYear: 10 } },
    { login: 'repo-king', followers: 2, public_repos: 500, repositoryStarsComplete: true, contributions: { longestStreak: 2, contributionsThisYear: 20 } },
    { login: 'streak-champ', followers: 3, public_repos: 3, repositoryStarsComplete: true, contributions: { longestStreak: 100_000, contributionsThisYear: 30 } },
    { login: 'contribution-legend', followers: 4, public_repos: 4, repositoryStarsComplete: true, contributions: { longestStreak: 4, contributionsThisYear: 100_000 } },
    { login: 'influencer', followers: 1_500, public_repos: 5, repositoryStarsComplete: true, contributions: { longestStreak: 5, contributionsThisYear: 50 } },
    { login: 'incomplete-star-champ', followers: 5, public_repos: 100, repositoryStarsComplete: false, contributions: { longestStreak: 6, contributionsThisYear: 60 } },
    { login: 'inactive-user', followers: 1_000_000, public_repos: 1_000_000, repositoryStarsComplete: true, contributions: { longestStreak: 1_000_000, contributionsThisYear: 0 } },
  ];
  const repositories = [
    { full_name: 'star-champ/project-a', name: 'project-a', html_url: 'https://github.com/star-champ/project-a', owner: { login: 'star-champ' }, private: false, created_at: '2026-02-01T00:00:00Z', starsGainedThisYear: 100_000 },
    { full_name: 'star-champ/project-b', name: 'project-b', html_url: 'https://github.com/star-champ/project-b', owner: { login: 'star-champ' }, private: false, created_at: '2026-02-02T00:00:00Z', starsGainedThisYear: 100_000 },
    { full_name: 'repo-king/project-c', name: 'project-c', html_url: 'https://github.com/repo-king/project-c', owner: { login: 'repo-king' }, private: false, created_at: '2026-03-01T00:00:00Z', starsGainedThisYear: 10_000 },
    { full_name: 'repo-king/project-d', name: 'project-d', html_url: 'https://github.com/repo-king/project-d', owner: { login: 'repo-king' }, private: false, created_at: '2026-04-01T00:00:00Z', starsGainedThisYear: 10 },
    { full_name: 'repo-king/project-e', name: 'project-e', html_url: 'https://github.com/repo-king/project-e', owner: { login: 'repo-king' }, private: false, created_at: '2026-05-01T00:00:00Z', starsGainedThisYear: 10 },
    { full_name: 'streak-champ/project', name: 'project', html_url: 'https://github.com/streak-champ/project', owner: { login: 'streak-champ' }, private: false, created_at: '2025-01-01T00:00:00Z', starsGainedThisYear: 1 },
    { full_name: 'influencer/project', name: 'project', html_url: 'https://github.com/influencer/project', owner: { login: 'influencer' }, private: false, created_at: '2025-01-01T00:00:00Z', starsGainedThisYear: 3 },
    { full_name: 'inactive-user/project', name: 'project', html_url: 'https://github.com/inactive-user/project', owner: { login: 'inactive-user' }, private: false, created_at: '2026-01-01T00:00:00Z', starsGainedThisYear: 1_000_000 },
    { full_name: 'outsider/project', name: 'project', html_url: 'https://github.com/outsider/project', owner: { login: 'outsider' }, private: false, created_at: '2026-01-01T00:00:00Z', starsGainedThisYear: 500_000 },
  ];

  const leaderboards = getLeaderboards(users, repositories, '2026-12-05');

  assert.deepEqual(Object.keys(leaderboards).sort(), [
    'annual-contributions',
    'contribution-streak',
    'followers',
    'public-repositories',
    'stars',
  ]);
  assert.equal(leaderboards.stars[0].full_name, 'star-champ/project-a');
  assert.equal(leaderboards.stars[0].starsGainedThisYear, 100_000);
  assert.equal(leaderboards.stars.some(repository => repository.owner.login === 'inactive-user'), false);
  assert.equal(leaderboards.stars.some(repository => repository.owner.login === 'outsider'), false);
  for (const board of Object.values(leaderboards)) {
    assert.equal(board.some(entry => entry.owner?.login === 'inactive-user' || entry.login === 'inactive-user'), false);
  }
  assert.equal(leaderboards['public-repositories'][0].login, 'repo-king');
  assert.equal(leaderboards['contribution-streak'][0].login, 'streak-champ');
  assert.equal(leaderboards['annual-contributions'][0].login, 'contribution-legend');
  assert.equal(leaderboards['annual-contributions'][0].contributions.contributionsThisYear, 100_000);
  assert.equal(leaderboards.followers[0].login, 'influencer');
});

test('workflow supports scheduled and manual refreshes and commits only README data', async () => {
  const workflow = await readFile(new URL('../.github/workflows/update-leaderboard.yml', import.meta.url), 'utf8');

  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /schedule:/);
  assert.match(workflow, /cron: "17 \* \* \* \*"/);
  assert.match(workflow, /git diff --cached --quiet/);
  assert.match(workflow, /git add README\.md/);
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
  const graphqlQueries = [];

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
            created_at: '2026-02-01T00:00:00Z',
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
            created_at: '2026-03-01T00:00:00Z',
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

      if (
        url.pathname === '/repos/sample-dev/sample-repo/stargazers/history' ||
        url.pathname === '/repos/sample-dev/top-repo/stargazers/history'
      ) {
        const topRepo = url.pathname.endsWith('/top-repo/stargazers/history');
        return Response.json(
          topRepo
            ? [
                {
                  week: Date.parse('2026-04-12T00:00:00Z') / 1000,
                  days: [0, 0, 1, 2, 0, 0, 0],
                  total: 3,
                },
                {
                  week: Date.parse('2025-12-28T00:00:00Z') / 1000,
                  days: [0, 0, 0, 5, 1, 0, 0],
                  total: 6,
                },
              ]
            : [
                {
                  week: Date.parse('2026-04-12T00:00:00Z') / 1000,
                  days: [0, 0, 1, 0, 0, 0, 0],
                  total: 1,
                },
                {
                  week: Date.parse('2025-12-28T00:00:00Z') / 1000,
                  days: [0, 0, 0, 3, 0, 0, 0],
                  total: 3,
                },
              ],
        );
      }

      if (url.pathname === '/graphql') {
        const { query } = JSON.parse(options.body);
        graphqlQueries.push(query);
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
      /\| 1 \| \[Sample Developer \(@sample-dev\)\]\(https:\/\/github.com\/sample-dev\) \| 2 days \| 3 \|/
    );
    assert.match(updatedReadme, /\| Calendar year \| 2026 \|/);
    assert.match(updatedReadme, /\| Calendar year range \| January 1, 2026 – December 31, 2026 \|/);
    assert.match(updatedReadme, /\| Data updated through \| April 15, 2026 \(UTC\) \|/);
    assert.match(updatedReadme, /At least one contribution from January 1 through the latest data date of the current UTC calendar year/);
    assert.deepEqual(
      [...updatedReadme.matchAll(/<!-- GITHUB-LEADERBOARD:([^:]+):START -->/g)]
        .map(([, category]) => category)
        .filter(category => category !== 'STATUS')
        .sort(),
      ['annual-contributions', 'contribution-streak', 'followers', 'public-repositories', 'stars'],
    );
    assert.doesNotMatch(updatedReadme, /rolling|365-day|all-time streak/i);

    const starsSection = updatedReadme.match(
      /<!-- GITHUB-LEADERBOARD:stars:START -->([\s\S]*?)<!-- GITHUB-LEADERBOARD:stars:END -->/
    );

    assert.ok(starsSection, 'Repository Stars Champion section should exist');

    assert.match(
      starsSection[1],
      /\| 1 \| \[sample-dev\/top-repo\]\(https:\/\/github.com\/sample-dev\/top-repo\) \| \[sample-dev \(@sample-dev\)\]\(https:\/\/github.com\/sample-dev\) \| 4 \| \[View Repository\]\(https:\/\/github.com\/sample-dev\/top-repo\) \|/
    );

    assert.match(updatedReadme, /\| Indexed active public repositories \| 2 \|/);
    assert.match(updatedReadme, /\| Active developers \| 1 \|/);
    assert.match(updatedReadme, /\| Active developers with star-history data \| 1 \|/);
    const contributionsSection = updatedReadme.match(
      /<!-- GITHUB-LEADERBOARD:annual-contributions:START -->([\s\S]*?)<!-- GITHUB-LEADERBOARD:annual-contributions:END -->/
    );
    assert.match(contributionsSection[1], /\| Rank \| Who \| Contributions \| Longest streak \|/);
    assert.match(contributionsSection[1], /\| 1 \| \[Sample Developer \(@sample-dev\)\]\(https:\/\/github.com\/sample-dev\) \| 3 \| 2 days \|/);
    const streakSection = updatedReadme.match(
      /<!-- GITHUB-LEADERBOARD:contribution-streak:START -->([\s\S]*?)<!-- GITHUB-LEADERBOARD:contribution-streak:END -->/
    );
    assert.match(streakSection[1], /\| Rank \| Who \| Longest streak \| Contributions \|/);
    assert.doesNotMatch(updatedReadme, /Large Developer/);
    assert.doesNotMatch(updatedReadme, /private-repo/);
    assert.doesNotMatch(updatedReadme, /GITHUB-LEADERBOARD:(?:current-streak|overall|rising):START/);
    assert.equal(
      requests.some(({ url }) => url.pathname === '/users/zlarge-dev/repos'),
      false,
    );
    const starHistoryRequests = requests.filter(
      ({ url }) => url.pathname.endsWith('/stargazers/history'),
    );
    assert.equal(starHistoryRequests.length, 2);
    assert.ok(starHistoryRequests.every(({ url, options }) =>
      url.searchParams.get('per_page') === '30' &&
      options.headers['X-GitHub-Api-Version'] === '2026-03-10' &&
      options.headers.Accept === 'application/vnd.github+json'
    ));

    assert.equal(
      requests.filter(({ url }) => url.pathname === '/graphql').length,
      6
    );
    assert.ok(graphqlQueries.every(query =>
      query.includes('from: "2026-01-01T00:00:00Z"') &&
      query.includes('to: "2026-04-15T23:59:59Z"')
    ));
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});
