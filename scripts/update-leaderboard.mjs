import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_URL = 'https://api.github.com';
const GRAPHQL_URL = `${API_URL}/graphql`;
const PER_SEARCH = 10;
const API_CONCURRENCY = 2;
const GRAPHQL_BATCH_SIZE = 10;
const REST_REQUEST_BUDGET = 900;
const HISTORY_DAYS = 40;
const RISING_MIN_AGE_DAYS = 27;
const RISING_MAX_AGE_DAYS = 35;
const RISING_TARGET_AGE_DAYS = 30;
const FIRST_CONTRIBUTION_YEAR = 2008;
const DAY_MS = 24 * 60 * 60 * 1000;

const MARKERS = {
  status: ['<!-- GITHUB-LEADERBOARD:STATUS:START -->', '<!-- GITHUB-LEADERBOARD:STATUS:END -->'],
  'all-time-streak': ['<!-- GITHUB-LEADERBOARD:all-time-streak:START -->', '<!-- GITHUB-LEADERBOARD:all-time-streak:END -->'],
  'current-streak': ['<!-- GITHUB-LEADERBOARD:current-streak:START -->', '<!-- GITHUB-LEADERBOARD:current-streak:END -->'],
  stars: ['<!-- GITHUB-LEADERBOARD:stars:START -->', '<!-- GITHUB-LEADERBOARD:stars:END -->'],
  'annual-contributions': ['<!-- GITHUB-LEADERBOARD:annual-contributions:START -->', '<!-- GITHUB-LEADERBOARD:annual-contributions:END -->'],
  followers: ['<!-- GITHUB-LEADERBOARD:followers:START -->', '<!-- GITHUB-LEADERBOARD:followers:END -->'],
  'public-repositories': ['<!-- GITHUB-LEADERBOARD:public-repositories:START -->', '<!-- GITHUB-LEADERBOARD:public-repositories:END -->'],
  overall: ['<!-- GITHUB-LEADERBOARD:overall:START -->', '<!-- GITHUB-LEADERBOARD:overall:END -->'],
  rising: ['<!-- GITHUB-LEADERBOARD:rising:START -->', '<!-- GITHUB-LEADERBOARD:rising:END -->'],
};

class GitHubApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
  }
}

class GitHubClient {
  constructor(token) {
    if (!token) {
      throw new Error('GITHUB_TOKEN is required. Run this script through the workflow or provide a token.');
    }

    this.token = token;
    this.restRequests = 0;
    this.graphqlRequests = 0;
  }

  async request(url, api, payload) {
    const maxAttempts = 4;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (
        api === 'rest' &&
        this.restRequests >= REST_REQUEST_BUDGET
      ) {
        throw new Error(
          `REST API request budget (${REST_REQUEST_BUDGET}) reached.`
        );
      }

      if (api === 'rest') {
        this.restRequests++;
      } else {
        this.graphqlRequests++;
      }

      let response;

      try {
        response = await fetch(url, {
          method: payload ? 'POST' : 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${this.token}`,
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'github-legends-leaderboard',
            ...(payload
              ? { 'Content-Type': 'application/json' }
              : {}),
          },
          ...(payload ? { body: JSON.stringify(payload) } : {}),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        if (attempt === maxAttempts) throw error;

        const delay = 1000 * 2 ** (attempt - 1);

        console.warn(
          `${api.toUpperCase()} network error. ` +
          `Retry ${attempt}/${maxAttempts} in ${delay}ms.`
        );

        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }

      if (!response.ok) {
        const status = response.status;
        const body = (await response.text()).slice(0, 500);

        const rateLimited =
          status === 403 &&
          (
            response.headers.get('x-ratelimit-remaining') === '0' ||
            /rate limit|secondary rate limit/i.test(body)
          );

        const retryable =
          [408, 429, 500, 502, 503, 504].includes(status) ||
          rateLimited;

        if (retryable && attempt < maxAttempts) {
          const retryAfter = response.headers.get('retry-after');
          let delay = 1000 * 2 ** (attempt - 1);

          if (retryAfter) {
            const seconds = Number(retryAfter);

            if (Number.isFinite(seconds) && seconds >= 0) {
              delay = seconds * 1000;
            } else {
              const dateDelay = Date.parse(retryAfter) - Date.now();
              if (Number.isFinite(dateDelay) && dateDelay > 0) {
                delay = dateDelay;
              }
            }
          }

          console.warn(
            `${api.toUpperCase()} request failed (${status}). ` +
            `Retry ${attempt}/${maxAttempts} in ${delay}ms.`
          );

          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }

        throw new GitHubApiError(
          `${api.toUpperCase()} request failed (${status}): ${body}`,
          status
        );
      }

      return {
        body: await response.json(),
        link: response.headers.get('link'),
      };
    }

    throw new Error('GitHub API request failed after all retries.');
  }


  async rest(url) {
    return this.request(url, 'rest');
  }

  async graphql(query) {
    const { body } = await this.request(GRAPHQL_URL, 'graphql', { query });
    if (body.errors?.length) {
      throw new Error(`GitHub GraphQL error: ${body.errors.map((error) => error.message).join('; ')}`);
    }
    return body.data;
  }


  async searchUsers(sort) {
    const url = new URL(`${API_URL}/search/users`);

    url.searchParams.set('q', 'type:user');
    url.searchParams.set('sort', sort);
    url.searchParams.set('order', 'desc');
    url.searchParams.set('per_page', String(PER_SEARCH));

    const { body } = await this.rest(url);

    if (body.incomplete_results) {
      console.warn(
        `GitHub search sorted by ${sort} returned incomplete results. Using available candidates.`
      );
    }

    return (body.items ?? []).filter(
      (user) =>
        user.type === 'User' &&
        !user.login.endsWith('[bot]')
    );
  }


  async getProfile(login) {
    const { body } = await this.rest(
      `${API_URL}/users/${encodeURIComponent(login)}`
    );

    return body;
  }


  async getAllRepositories(login) {
    let url = new URL(`${API_URL}/users/${encodeURIComponent(login)}/repos`);
    url.searchParams.set('type', 'owner');
    url.searchParams.set('sort', 'full_name');
    url.searchParams.set('per_page', '100');

    const repositories = [];
    while (url) {
      const { body, link } = await this.rest(url);
      if (!Array.isArray(body)) {
        throw new Error(`Unexpected repository response for @${login}.`);
      }
      repositories.push(...body);
      url = getNextPage(link);
    }

    return repositories;
  }

}

function getNextPage(linkHeader) {
  if (!linkHeader) return null;
  const next = linkHeader.split(',').find((part) => part.includes('rel="next"'));
  if (!next) return null;
  const match = next.match(/<([^>]+)>/);
  if (!match) throw new Error('GitHub returned an invalid pagination link.');
  const url = new URL(match[1]);
  if (url.origin !== API_URL) throw new Error(`Refusing unexpected pagination host: ${url.origin}`);
  return url;
}

function utcDate(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(date, amount) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + amount);
  return utcDate(value);
}

function dateRange(start, end) {
  const dates = [];
  for (let date = start; date <= end; date = addDays(date, 1)) dates.push(date);
  return dates;
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (true) {
        const index = nextIndex++;

        if (index >= items.length) return;

        results[index] = await mapper(
          items[index],
          index
        );
      }
    }
  );

  await Promise.all(workers);

  return results;
}

export function calculateContributionMetrics(days, createdAt, today) {
  const accountStart = createdAt.slice(0, 10);
  const start = accountStart < `${FIRST_CONTRIBUTION_YEAR}-01-01`
    ? `${FIRST_CONTRIBUTION_YEAR}-01-01`
    : accountStart;

  if (start > today) throw new Error(`Account creation date ${start} is after today ${today}.`);

  const expectedDates = dateRange(start, today);
  const missingDates = expectedDates.filter((date) => !days.has(date));
  if (missingDates.length) {
    throw new Error(`Contribution calendar is incomplete; missing ${missingDates.length} day(s), starting ${missingDates[0]}.`);
  }

  let longestStreak = 0;
  let currentRun = 0;
  let lastContributionDate = null;
  for (const date of expectedDates) {
    if (days.get(date) > 0) {
      currentRun += 1;
      longestStreak = Math.max(longestStreak, currentRun);
      lastContributionDate = date;
    } else {
      currentRun = 0;
    }
  }

  let currentStreak = 0;
  let currentDate = days.get(today) > 0 ? today : addDays(today, -1);
  while (currentDate >= start && days.get(currentDate) > 0) {
    currentStreak += 1;
    currentDate = addDays(currentDate, -1);
  }

  const yearStart = `${today.slice(0, 4)}-01-01`;
  const annualContributions = expectedDates
    .filter((date) => date >= yearStart)
    .reduce((sum, date) => sum + days.get(date), 0);

  return {
    annualContributions,
    currentStreak,
    lastContributionDate,
    longestStreak,
    coverageFrom: start,
    year: Number(today.slice(0, 4)),
  };
}

function contributionQuery(accounts, year, today) {
  const startOfYear = `${year}-01-01`;
  const endOfYear = year === Number(today.slice(0, 4)) ? today : `${year}-12-31`;
  const users = accounts.map((account, index) => {
    const createdDate = account.created_at.slice(0, 10);
    const from = createdDate > startOfYear
      ? createdDate
      : startOfYear;
    return `u${index}: user(login: "${account.login}") {
      login
      contributionsCollection(from: "${from}T00:00:00Z", to: "${endOfYear}T23:59:59Z") {
        contributionCalendar {
          weeks {
            contributionDays { date contributionCount }
          }
        }
      }
    }`;
  });

  return `query { ${users.join('\n')} }`;
}

async function fetchContributionMetrics(client, profiles, today) {
  const earliestYear = Math.max(
    FIRST_CONTRIBUTION_YEAR,
    Math.min(...profiles.map((profile) => Number(profile.created_at.slice(0, 4)))),
  );
  const daysByLogin = new Map(profiles.map((profile) => [profile.login, new Map()]));
  const currentYear = Number(today.slice(0, 4));

  for (let year = earliestYear; year <= currentYear; year += 1) {
    console.log(
      `Fetching contribution calendars for ${year}...`
    );
    const eligible = profiles.filter((profile) => Number(profile.created_at.slice(0, 4)) <= year);
    for (let index = 0; index < eligible.length; index += GRAPHQL_BATCH_SIZE) {
      const batch = eligible.slice(index, index + GRAPHQL_BATCH_SIZE);
      const query = contributionQuery(batch, year, today);
      const data = await client.graphql(query);
      if (!data) throw new Error(`GitHub GraphQL returned no data for contribution year ${year}.`);

      batch.forEach((profile, batchIndex) => {
        const result = data[`u${batchIndex}`];
        const calendar = result?.contributionsCollection?.contributionCalendar;
        if (!calendar) throw new Error(`Missing ${year} contribution calendar for @${profile.login}.`);

        const accountStart = profile.created_at.slice(0, 10);
        const yearStart = `${year}-01-01`;
        const expectedStart = accountStart > yearStart ? accountStart : yearStart;
        const expectedEnd = year === currentYear ? today : `${year}-12-31`;
        const userDays = daysByLogin.get(profile.login);

        for (const week of calendar.weeks) {
          for (const day of week.contributionDays) {
            if (day.date >= expectedStart && day.date <= expectedEnd) {
              userDays.set(day.date, day.contributionCount);
            }
          }
        }
      });
    }
  }

  return profiles.map((profile) => ({
    ...profile,
    contributions: calculateContributionMetrics(
      daysByLogin.get(profile.login),
      profile.created_at,
      today,
    ),
  }));
}

async function collectUsers(client) {
  const [byFollowers, byRepositories] = await Promise.all([
    client.searchUsers('followers'),
    client.searchUsers('repositories'),
  ]);

  const candidates = new Map();

  for (const user of [...byFollowers, ...byRepositories]) {
    candidates.set(user.login.toLowerCase(), user.login);
  }

  const logins = [...candidates.values()];

  console.log(`Discovered ${logins.length} candidate developers.`);

  const profiles = await mapWithConcurrency(
    logins,
    API_CONCURRENCY,
    async (login, index) => {
      console.log(
        `Fetching profile ${index + 1}/${logins.length}: @${login}`
      );

      try {
        return await client.getProfile(login);
      } catch (error) {
        if (error instanceof GitHubApiError && error.status === 404) {
          console.warn(`Skipping unavailable account @${login}.`);
          return null;
        }

        throw error;
      }
    }
  );

  const availableProfiles = profiles.filter(Boolean);

  if (!availableProfiles.length) {
    throw new Error('No available developer profiles found.');
  }

  const repositoryGroups = await mapWithConcurrency(
    availableProfiles,
    API_CONCURRENCY,
    async (profile, index) => {
      console.log(
        `Fetching repositories ${index + 1}/${availableProfiles.length}: @${profile.login}`
      );

      const repositories = await client.getAllRepositories(
        profile.login
      );

      return repositories.filter(
        repo =>
          repo.owner?.login?.toLowerCase() ===
          profile.login.toLowerCase()
      );
    }
  );

  const allRepositories = repositoryGroups.flat();

  console.log(
    `Collected ${allRepositories.length} public repositories from ${availableProfiles.length} developers.`
  );

  return {
    profiles: availableProfiles,
    repositories: allRepositories,
  };
}

function compareByMetric(metric) {
  return (left, right) => {
    const difference = metric(right) - metric(left);

    const leftKey = left.login ?? left.full_name ?? '';
    const rightKey = right.login ?? right.full_name ?? '';

    return difference || leftKey.localeCompare(rightKey);
  };
}

export function selectTop(users, metric, limit = 10) {
  return [...users]
    .filter((user) => Number.isFinite(metric(user)))
    .sort(compareByMetric(metric))
    .slice(0, limit);
}

function getRisingBaseline(snapshots, now) {
  const targetAge = RISING_TARGET_AGE_DAYS * DAY_MS;
  return snapshots
    .map((snapshot) => ({
      snapshot,
      age: now.getTime() - new Date(snapshot.at).getTime(),
    }))
    .filter(({ age }) =>
      age >= RISING_MIN_AGE_DAYS * DAY_MS && age <= RISING_MAX_AGE_DAYS * DAY_MS,
    )
    .sort((left, right) => Math.abs(left.age - targetAge) - Math.abs(right.age - targetAge))[0]?.snapshot ?? null;
}


function getLeaderboards(users, repositories, snapshots, now) {
  const overallCandidates = users.filter(
    user => user.contributions
  );

  const maxAnnual = Math.max(
    0,
    ...overallCandidates.map(
      user => user.contributions.annualContributions
    )
  );

  const maxStreak = Math.max(
    0,
    ...overallCandidates.map(
      user => user.contributions.longestStreak
    )
  );

  const maxFollowers = Math.max(
    0,
    ...overallCandidates.map(user => user.followers)
  );

  const maxPublicRepos = Math.max(
    0,
    ...overallCandidates.map(user => user.public_repos)
  );

  const overall = overallCandidates.map(user => ({
    ...user,

    overallScore:
      (maxAnnual
        ? user.contributions.annualContributions / maxAnnual
        : 0) * 40 +

      (maxStreak
        ? user.contributions.longestStreak / maxStreak
        : 0) * 30 +

      (maxFollowers
        ? user.followers / maxFollowers
        : 0) * 20 +

      (maxPublicRepos
        ? user.public_repos / maxPublicRepos
        : 0) * 10,
  }));

  // Rising developers: contribution growth only.
  const baseline = getRisingBaseline(snapshots, now);

  const previousUsers = new Map(
    (baseline?.users ?? []).map(user => [
      user.login.toLowerCase(),
      user,
    ])
  );

  const growthCandidates = users.flatMap(user => {
    const previous = previousUsers.get(
      user.login.toLowerCase()
    );

    if (!previous || !user.contributions) return [];

    return [{
      ...user,
      contributionGrowth:
        user.contributions.annualContributions -
        previous.annualContributions,
    }];
  });

  const maxContributionGrowth = Math.max(
    0,
    ...growthCandidates.map(user => user.contributionGrowth)
  );

  const rising = growthCandidates
    .filter(user => user.contributionGrowth > 0)
    .map(user => ({
      ...user,
      growthScore: maxContributionGrowth
        ? (user.contributionGrowth / maxContributionGrowth) * 100
        : 0,
    }));

  return {
    'all-time-streak': selectTop(
      users,
      user => user.contributions?.longestStreak ?? Number.NaN
    ),

    'current-streak': selectTop(
      users,
      user => user.contributions?.currentStreak ?? Number.NaN
    ),

    // Individual repositories, not developer-level star totals.
    stars: selectTop(
      repositories,
      repo => repo.stargazers_count
    ),

    'annual-contributions': selectTop(
      users,
      user => user.contributions?.annualContributions ?? Number.NaN
    ),

    followers: selectTop(users, user => user.followers),

    'public-repositories': selectTop(
      users,
      user => user.public_repos
    ),

    overall: selectTop(overall, user => user.overallScore),

    rising: baseline
      ? selectTop(rising, user => user.growthScore)
      : [],

    risingBaseline: baseline,
  };
}


function formatNumber(value) {
  return new Intl.NumberFormat('en-US').format(value);
}

function escapeCell(value) {
  return String(value ?? '—').replaceAll('|', '\\|').replaceAll('\n', ' ');
}

function formatDeveloper(user) {
  const label = user.name ? `${user.name} (@${user.login})` : `@${user.login}`;
  const safeLabel = String(label)
    .replaceAll('\\', '\\\\')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('|', '\\|')
    .replaceAll('\n', ' ');
  return `[${safeLabel}](https://github.com/${encodeURIComponent(user.login)})`;
}

function formatRepository(repo) {
  const owner = repo.owner?.login ?? 'unknown';
  const name = repo.name ?? 'unknown';

  const label = `${owner}/${name}`
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('|', '\\|');

  const url = `https://github.com/${[owner, name].map(encodeURIComponent).join('/')
    }`;

  return `[${label}](${url})`;
}

function formatRepositoryOwner(repo) {
  const owner = repo.owner?.login ?? 'unknown';

  return `[@${owner}](
    https://github.com/${encodeURIComponent(owner)}
  )`.replace(/\s+/g, '');
}

function makeTable(headers, rows, emptyMessage) {
  const header = `| ${headers.join(' | ')} |\n| ${headers.map((_, index) => index === 0 ? '---:' : '---').join(' | ')} |`;
  const body = rows.length
    ? rows.map((row, index) => `| ${index + 1} | ${row.map(escapeCell).join(' | ')} |`).join('\n')
    : `| — | ${emptyMessage} | ${headers.slice(2).map(() => '—').join(' | ')} |`;
  return `${header}\n${body}`;
}

function renderCategoryTables(leaderboards) {
  const configs = {
    'all-time-streak': {
      headers: ['Rank', 'Developer', 'Longest streak', 'Data coverage'],
      rows: leaderboards['all-time-streak'].map((user) => [
        formatDeveloper(user),
        `${formatNumber(user.contributions.longestStreak)} days`,
        `${user.contributions.coverageFrom} to current`,
      ]),
      empty: 'No contribution calendars available',
    },
    'current-streak': {
      headers: ['Rank', 'Developer', 'Current streak', 'Last contribution'],
      rows: leaderboards['current-streak'].map((user) => [
        formatDeveloper(user),
        `${formatNumber(user.contributions.currentStreak)} days`,
        user.contributions.lastContributionDate ?? 'None observed',
      ]),
      empty: 'No contribution calendars available',
    },
    stars: {
      headers: [
        'Rank',
        'Repository',
        'Owner',
        'Stars',
        'Language',
        'Forks',
      ],

      rows: leaderboards.stars.map(repo => [
        formatRepository(repo),
        formatRepositoryOwner(repo),
        formatNumber(repo.stargazers_count),
        repo.language ?? '—',
        formatNumber(repo.forks_count ?? 0),
      ]),

      empty: 'No public repositories available',
    },
    'annual-contributions': {
      headers: ['Rank', 'Developer', 'Contributions this year', 'Year'],
      rows: leaderboards['annual-contributions'].map((user) => [
        formatDeveloper(user),
        formatNumber(user.contributions.annualContributions),
        String(user.contributions.year),
      ]),
      empty: 'No contribution calendars available',
    },
    followers: {
      headers: ['Rank', 'Developer', 'Followers', 'Profile'],
      rows: leaderboards.followers.map((user) => [
        formatDeveloper(user),
        formatNumber(user.followers),
        'Public profile',
      ]),
      empty: 'No public profiles available',
    },
    'public-repositories': {
      headers: ['Rank', 'Developer', 'Public repositories', 'Profile'],
      rows: leaderboards['public-repositories'].map((user) => [
        formatDeveloper(user),
        formatNumber(user.public_repos),
        'Public profile',
      ]),
      empty: 'No public profiles available',
    },
    overall: {
      headers: ['Rank', 'Developer', 'Overall score / 100', 'Profile'],
      rows: leaderboards.overall.map((user) => [
        formatDeveloper(user),
        user.overallScore.toFixed(1),
        'Public profile',
      ]),
      empty: 'No complete score data available',
    },
    rising: {
      headers: [
        'Rank',
        'Developer',
        'Contribution growth',
      ],

      rows: leaderboards.rising.map(user => [
        formatDeveloper(user),
        `+${formatNumber(user.contributionGrowth)}`,
      ]),
      empty: 'Requires a comparable snapshot from about 30 days earlier',
    },
  };

  return Object.entries(configs).map(([key, config]) => ({
    key,
    table: makeTable(config.headers, config.rows, config.empty),
  }));
}

export function replaceMarkerRegion(readme, key, content) {
  const [start, end] = MARKERS[key] ?? [];
  if (!start || !end) throw new Error(`Unknown README marker: ${key}`);
  const startIndex = readme.indexOf(start);
  const endIndex = readme.indexOf(end);
  if (startIndex < 0 || endIndex < 0 || endIndex < startIndex || readme.indexOf(start, startIndex + start.length) >= 0) {
    throw new Error(`README must contain exactly one valid marker pair for "${key}".`);
  }
  const contentStart = startIndex + start.length;
  return `${readme.slice(0, contentStart)}\n${content}\n${readme.slice(endIndex)}`;
}

function renderReadme(readme, users, repositories, leaderboards, updatedAt) {
  const date = updatedAt.toISOString().replace('T', ' ').slice(0, 16);
  let result = replaceMarkerRegion(
    readme,
    'status',
    [
      '| Status | Value |',
      '|---|---|',
      `| Last successful update | ${date} UTC |`,
      `| Indexed repositories | ${formatNumber(repositories.length)} |`,
      `| Indexed developers | ${formatNumber(users.length)} |`,
      `| Candidate discovery | Top ${PER_SEARCH} by followers + top ${PER_SEARCH} by public repositories |`,
      '| Ranking timezone | UTC |',
    ].join('\n'),
  );

  for (const { key, table } of renderCategoryTables(leaderboards)) {
    result = replaceMarkerRegion(result, key, table);
  }
  return result;
}

async function readHistory(filename) {
  try {
    const contents = await readFile(filename, 'utf8');
    const history = JSON.parse(contents);
    if (!Array.isArray(history.snapshots)) throw new Error('History file is missing its snapshots array.');
    return history;
  } catch (error) {
    if (error.code === 'ENOENT') return { snapshots: [] };
    throw error;
  }
}

function createSnapshot(users, at) {
  return {
    at: at.toISOString(),
    users: users
      .filter(user => user.contributions)
      .map(user => ({
        login: user.login,
        annualContributions:
          user.contributions.annualContributions,
      })),
  };
}

async function writeAtomically(filename, contents) {
  const temporary = `${filename}.tmp`;
  await writeFile(temporary, contents);
  await rename(temporary, filename);
}

export async function updateLeaderboard({ token = process.env.GITHUB_TOKEN, root = ROOT, now = new Date() } = {}) {
  const client = new GitHubClient(token);
  const today = utcDate(now);
  const { profiles, repositories } = await collectUsers(client);
  const users = await fetchContributionMetrics(client, profiles, today);
  const historyPath = path.join(root, 'data', 'leaderboard-history.json');
  const readmePath = path.join(root, 'README.md');
  const history = await readHistory(historyPath);
  const snapshots = [
    ...history.snapshots,
    createSnapshot(users, now),
  ].filter((snapshot) => now.getTime() - new Date(snapshot.at).getTime() <= HISTORY_DAYS * DAY_MS);
  const leaderboards = getLeaderboards(users, repositories, history.snapshots, now);
  const readme = await readFile(readmePath, 'utf8');
  const updatedReadme = renderReadme(readme, users, repositories, leaderboards, now);

  await mkdir(path.dirname(historyPath), { recursive: true });
  await writeAtomically(historyPath, `${JSON.stringify({ snapshots }, null, 2)}\n`);
  await writeAtomically(readmePath, updatedReadme);

  console.log(
    `Updated ${users.length} indexed developers; ` +
    `${client.restRequests} REST and ${client.graphqlRequests} GraphQL requests. ` +
    `Rising baseline: ${leaderboards.risingBaseline?.at ?? 'not available yet'}.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  updateLeaderboard().catch((error) => {
    console.error(`Leaderboard update failed: ${error.message}`);
    process.exitCode = 1;
  });
}
