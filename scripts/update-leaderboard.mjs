import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_URL = 'https://api.github.com';
const GRAPHQL_URL = `${API_URL}/graphql`;
const PER_SEARCH = 10;
const API_CONCURRENCY = 2;
const GRAPHQL_BATCH_SIZE = 5;
const REST_REQUEST_BUDGET = 900;
const MAX_REPOSITORIES_FOR_STAR_RANKING = 1000;
const MAX_REPOSITORY_STAR_HISTORY_FETCHES = 300;
const MAX_STAR_HISTORY_PAGES_PER_REPOSITORY = 100;

const MARKERS = {
  status: ['<!-- GITHUB-LEADERBOARD:STATUS:START -->', '<!-- GITHUB-LEADERBOARD:STATUS:END -->'],
  'contribution-streak': ['<!-- GITHUB-LEADERBOARD:contribution-streak:START -->', '<!-- GITHUB-LEADERBOARD:contribution-streak:END -->'],
  stars: ['<!-- GITHUB-LEADERBOARD:stars:START -->', '<!-- GITHUB-LEADERBOARD:stars:END -->'],
  'annual-contributions': ['<!-- GITHUB-LEADERBOARD:annual-contributions:START -->', '<!-- GITHUB-LEADERBOARD:annual-contributions:END -->'],
  followers: ['<!-- GITHUB-LEADERBOARD:followers:START -->', '<!-- GITHUB-LEADERBOARD:followers:END -->'],
  'public-repositories': ['<!-- GITHUB-LEADERBOARD:public-repositories:START -->', '<!-- GITHUB-LEADERBOARD:public-repositories:END -->'],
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

  async request(url, api, payload, extraHeaders = {}) {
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
            'X-GitHub-Api-Version': '2026-03-10',
            'User-Agent': 'github-legends-leaderboard',
            ...extraHeaders,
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


  async rest(url, extraHeaders) {
    return this.request(url, 'rest', undefined, extraHeaders);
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
      if (repositories.length >= MAX_REPOSITORIES_FOR_STAR_RANKING) {
        return null;
      }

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

export function getCalendarYearRange(today) {
  const year = Number(today.slice(0, 4));
  const startDate = `${year}-01-01`;
  const endDate = `${year}-12-31`;

  return {
    year,
    startDate,
    endDate,
    effectiveEndDate: today < endDate ? today : endDate,
  };
}

export function countRepositoriesCreatedInRange(repositories, ownerLogin, range) {
  const login = ownerLogin.toLowerCase();
  const uniqueRepositories = new Set();

  for (const repository of repositories) {
    if (
      repository.private === false &&
      repository.owner?.login?.toLowerCase() === login &&
      repository.created_at?.slice(0, 10) >= range.startDate &&
      repository.created_at.slice(0, 10) <= range.effectiveEndDate
    ) {
      uniqueRepositories.add(repository.full_name?.toLowerCase() ?? repository.html_url);
    }
  }

  return uniqueRepositories.size;
}

export function calculateStarsGainedInRange(weeklyHistory, range) {
  if (!Array.isArray(weeklyHistory)) return null;
  let count = 0;

  for (const week of weeklyHistory) {
    if (
      !Number.isInteger(week.week) ||
      !Array.isArray(week.days) ||
      week.days.length !== 7 ||
      !week.days.every(stars => Number.isInteger(stars) && stars >= 0)
    ) {
      return null;
    }

    const weekStart = new Date(week.week * 1000);
    if (!Number.isFinite(weekStart.getTime())) return null;

    week.days.forEach((stars, index) => {
      const date = addDays(utcDate(weekStart), index);
      if (date >= range.startDate && date <= range.effectiveEndDate) {
        count += stars;
      }
    });
  }

  return count;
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
  const { year, startDate: yearStart, effectiveEndDate } = getCalendarYearRange(today);
  const start = accountStart > yearStart ? accountStart : yearStart;

  if (start > effectiveEndDate) {
    throw new Error(`Account creation date ${start} is after the effective end date ${effectiveEndDate}.`);
  }

  const expectedDates = dateRange(start, effectiveEndDate);
  const missingDates = expectedDates.filter((date) => !days.has(date));
  if (missingDates.length) {
    throw new Error(`Contribution calendar is incomplete; missing ${missingDates.length} day(s), starting ${missingDates[0]}.`);
  }

  let longestStreak = 0;
  let currentRun = 0;
  for (const date of expectedDates) {
    if (days.get(date) > 0) {
      currentRun += 1;
      longestStreak = Math.max(longestStreak, currentRun);
    } else {
      currentRun = 0;
    }
  }

  const contributionsThisYear = expectedDates.reduce(
    (sum, date) => sum + days.get(date),
    0,
  );

  return {
    contributionsThisYear,
    longestStreak,
    coverageFrom: start,
    dataThrough: effectiveEndDate,
    year,
  };
}

function contributionQuery(accounts, year, effectiveEndDate) {
  const startOfYear = `${year}-01-01`;
  const users = accounts.map((account, index) => {
    const createdDate = account.created_at.slice(0, 10);
    const from = createdDate > startOfYear
      ? createdDate
      : startOfYear;
    return `u${index}: user(login: "${account.login}") {
      login
      contributionsCollection(from: "${from}T00:00:00Z", to: "${effectiveEndDate}T23:59:59Z") {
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
  const daysByLogin = new Map(profiles.map((profile) => [profile.login, new Map()]));
  const { year, startDate: yearStart, effectiveEndDate } = getCalendarYearRange(today);

  async function fetchCalendarBatch(batch, year) {
    try {
      const data = await client.graphql(contributionQuery(batch, year, effectiveEndDate));
      if (!data) throw new Error(`GitHub GraphQL returned no data for contribution year ${year}.`);
      return new Map(batch.map((profile, index) => [profile.login, data[`u${index}`]]));
    } catch (error) {
      if (
        !(error instanceof GitHubApiError) ||
        ![502, 504].includes(error.status) ||
        batch.length < 2
      ) {
        throw error;
      }

      const middle = Math.ceil(batch.length / 2);
      console.warn(
        `GraphQL returned ${error.status} for ${batch.length} contribution calendars in ${year}; ` +
        'retrying as smaller batches.',
      );
      const firstHalf = await fetchCalendarBatch(batch.slice(0, middle), year);
      const secondHalf = await fetchCalendarBatch(batch.slice(middle), year);
      return new Map([...firstHalf, ...secondHalf]);
    }
  }

  console.log(`Fetching contribution calendars for ${year}...`);
  const eligible = profiles.filter(
    profile => profile.created_at.slice(0, 10) <= effectiveEndDate,
  );
  for (let index = 0; index < eligible.length; index += GRAPHQL_BATCH_SIZE) {
    const batch = eligible.slice(index, index + GRAPHQL_BATCH_SIZE);
    const calendars = await fetchCalendarBatch(batch, year);

    batch.forEach((profile) => {
      const result = calendars.get(profile.login);
      const calendar = result?.contributionsCollection?.contributionCalendar;
      if (!calendar) throw new Error(`Missing ${year} contribution calendar for @${profile.login}.`);

      const accountStart = profile.created_at.slice(0, 10);
      const expectedStart = accountStart > yearStart ? accountStart : yearStart;
      const userDays = daysByLogin.get(profile.login);

      for (const week of calendar.weeks) {
        for (const day of week.contributionDays) {
          if (day.date >= expectedStart && day.date <= effectiveEndDate) {
            userDays.set(day.date, day.contributionCount);
          }
        }
      }
    });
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

async function fetchRepositoryStarHistory(client, repositories, activeLogins, today) {
  const range = getCalendarYearRange(today);
  const deduplicated = new Map();

  for (const repository of repositories) {
    const login = repository.owner?.login?.toLowerCase();
    if (
      repository.private === false &&
      login &&
      activeLogins.has(login)
    ) {
      deduplicated.set(
        repository.full_name?.toLowerCase() ?? repository.html_url,
        repository,
      );
    }
  }

  const candidates = [...deduplicated.values()]
    .filter(repository => (repository.stargazers_count ?? 0) > 0)
    .sort((left, right) =>
      (right.stargazers_count ?? 0) - (left.stargazers_count ?? 0) ||
      (left.full_name ?? '').localeCompare(right.full_name ?? '')
    );

  let fetched = 0;
  const enriched = [];

  for (const repository of candidates) {
    if (fetched >= MAX_REPOSITORY_STAR_HISTORY_FETCHES) break;

    let url = new URL(
      `${API_URL}/repos/${encodeURIComponent(repository.owner.login)}/${encodeURIComponent(repository.name)}/stargazers/history`,
    );
    url.searchParams.set('per_page', '30');

    let starsGainedThisYear = 0;
    let complete = true;
    let pageCount = 0;

    while (url) {
      pageCount++;
      if (pageCount > MAX_STAR_HISTORY_PAGES_PER_REPOSITORY) {
        complete = false;
        break;
      }

      fetched++;
      let body;
      let link;
      try {
        const response = await client.rest(url);
        body = response.body;
        link = response.link;
      } catch (error) {
        if (
          error instanceof GitHubApiError &&
          [403, 404, 451].includes(error.status)
        ) {
          console.warn(
            `Skipping star-history data for ${repository.full_name}: GitHub returned ${error.status}.`,
          );
          complete = false;
          break;
        }
        throw error;
      }

      if (!Array.isArray(body)) {
        complete = false;
        break;
      }

      if (!body.length) break;

      const pageStars = calculateStarsGainedInRange(body, range);
      if (pageStars === null) {
        complete = false;
        break;
      }
      starsGainedThisYear += pageStars;

      const oldestWeek = body.at(-1);
      const oldestWeekStart = new Date(oldestWeek.week * 1000);
      if (!Number.isFinite(oldestWeekStart.getTime())) {
        complete = false;
        break;
      }
      if (addDays(utcDate(oldestWeekStart), 6) < range.startDate) break;

      url = getNextPage(link);

      if (url && fetched >= MAX_REPOSITORY_STAR_HISTORY_FETCHES) {
        complete = false;
        break;
      }
    }

    enriched.push({
      ...repository,
      starsGainedThisYear: complete ? starsGainedThisYear : null,
    });
  }

  const enrichedByFullName = new Map(
    enriched.map(repository => [
      repository.full_name?.toLowerCase() ?? '',
      repository,
    ]),
  );

  return repositories.map((repository) => {
    const key = repository.full_name?.toLowerCase() ?? '';
    return enrichedByFullName.get(key) ?? {
      ...repository,
      starsGainedThisYear: null,
    };
  });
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
      if (profile.public_repos > MAX_REPOSITORIES_FOR_STAR_RANKING) {
        console.warn(
          `Skipping star total for @${profile.login}: ` +
          `${formatNumber(profile.public_repos)} public repositories exceed the ` +
          `${formatNumber(MAX_REPOSITORIES_FOR_STAR_RANKING)}-repository indexing limit.`,
        );
        return { complete: false, repositories: [] };
      }

      console.log(
        `Fetching repositories ${index + 1}/${availableProfiles.length}: @${profile.login}`
      );

      const repositories = await client.getAllRepositories(
        profile.login
      );

      const ownedPublicRepositories = (repositories ?? []).filter(
        repo =>
          repo.private === false &&
          repo.owner?.login?.toLowerCase() ===
          profile.login.toLowerCase()
      );

      const complete =
        repositories !== null &&
        ownedPublicRepositories.length === profile.public_repos;

      if (!complete) {
        console.warn(
          `Skipping star total for @${profile.login}: fetched ` +
          `${formatNumber(ownedPublicRepositories.length)} of ` +
          `${formatNumber(profile.public_repos)} public repositories.`,
        );
      }

      return {
        complete,
        repositories: complete ? ownedPublicRepositories : [],
      };
    }
  );

  const profilesWithRepositoryCoverage = availableProfiles.map((profile, index) => ({
    ...profile,
    repositoryStarsComplete: repositoryGroups[index].complete,
  }));
  const allRepositories = repositoryGroups.flatMap(group => group.repositories);

  console.log(
    `Collected ${allRepositories.length} public repositories with complete star coverage ` +
    `from ${repositoryGroups.filter(group => group.complete).length} developers.`
  );

  return {
    profiles: profilesWithRepositoryCoverage,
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

export function getLeaderboards(users, repositories, today = new Date().toISOString().slice(0, 10)) {
  const activeUsers = users.filter(
    user => user.contributions?.contributionsThisYear > 0,
  );
  const activeLogins = new Set(activeUsers.map(user => user.login.toLowerCase()));
  const range = getCalendarYearRange(today);
  const activeRepositories = new Map();

  for (const repository of repositories) {
    const login = repository.owner?.login?.toLowerCase();
    if (
      repository.private === false &&
      login &&
      activeLogins.has(login)
    ) {
      const key = repository.full_name?.toLowerCase() ?? repository.html_url;
      if (key) activeRepositories.set(key, repository);
    }
  }

  const repositoryStars = selectTop(
    [...activeRepositories.values()].filter(
      repository =>
        Number.isFinite(repository.starsGainedThisYear) &&
        repository.starsGainedThisYear > 0
    ),
    repository => repository.starsGainedThisYear,
  ).map(repository => ({
    ...repository,
    fullName: repository.full_name,
  }));

  const developersWithYearlyRepositories = activeUsers.map(user => ({
    ...user,
    repositoriesCreatedThisYear: countRepositoriesCreatedInRange(
      [...activeRepositories.values()],
      user.login,
      range,
    ),
  }));

  return {
    'contribution-streak': selectTop(
      activeUsers,
      user => user.contributions?.longestStreak ?? Number.NaN
    ),
    stars: repositoryStars,
    'annual-contributions': selectTop(
      activeUsers,
      user => user.contributions?.contributionsThisYear ?? Number.NaN
    ),
    followers: selectTop(activeUsers, user => user.followers),
    'public-repositories': selectTop(
      developersWithYearlyRepositories,
      user => user.repositoriesCreatedThisYear,
    ),
  };
}


function formatNumber(value) {
  return new Intl.NumberFormat('en-US').format(value);
}

function formatDays(value) {
  return `${formatNumber(value)} ${value === 1 ? 'day' : 'days'}`;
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

function formatRepository(repository) {
  const label = repository.full_name ?? repository.name ?? 'Repository';
  const safeLabel = String(label).replaceAll('|', '\\|');
  return `[${safeLabel}](${repository.html_url})`;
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
    'contribution-streak': {
      headers: ['Rank', 'Who', 'Longest streak', 'Contributions'],
      rows: leaderboards['contribution-streak'].map((user) => [
        formatDeveloper(user),
        formatDays(user.contributions.longestStreak),
        formatNumber(user.contributions.contributionsThisYear),
      ]),
      empty: 'No contribution calendars available',
    },
    stars: {
      headers: ['Rank', 'Repository', 'Owner', 'Estimated stars gained this year', 'Repository'],
      rows: leaderboards.stars.map(repository => [
        formatRepository(repository),
        formatDeveloper({
          login: repository.owner?.login,
          name: repository.owner?.login,
        }),
        formatNumber(repository.starsGainedThisYear),
        `[View Repository](${repository.html_url})`,
      ]),
      empty: 'No repository star-history data available',
    },
    'annual-contributions': {
      headers: ['Rank', 'Who', 'Contributions', 'Longest streak'],
      rows: leaderboards['annual-contributions'].map((user) => [
        formatDeveloper(user),
        formatNumber(user.contributions.contributionsThisYear),
        formatDays(user.contributions.longestStreak),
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
      headers: ['Rank', 'Developer', 'Repositories created this year', 'Profile'],
      rows: leaderboards['public-repositories'].map((user) => [
        formatDeveloper(user),
        formatNumber(user.repositoriesCreatedThisYear),
        'Public profile',
      ]),
      empty: 'No public profiles available',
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
  const updatedDate = utcDate(updatedAt);
  const { year, startDate, endDate, effectiveEndDate } = getCalendarYearRange(updatedDate);
  const date = updatedAt.toISOString().replace('T', ' ').slice(0, 16);
  const formatDate = value => new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${value}T00:00:00.000Z`));
  const activeUsers = users.filter(
    user => user.contributions.contributionsThisYear > 0,
  );
  const activeLogins = new Set(activeUsers.map(user => user.login.toLowerCase()));
  const activeRepositories = repositories.filter(
    repo => activeLogins.has(repo.owner?.login?.toLowerCase()),
  );
  const activeDevelopersWithStarHistory = activeUsers.filter((user) =>
    activeRepositories.some(
      repo =>
        repo.owner?.login?.toLowerCase() === user.login.toLowerCase() &&
        Number.isFinite(repo.starsGainedThisYear),
    )
  ).length;
  let result = replaceMarkerRegion(
    readme,
    'status',
    [
      '| Status | Value |',
      '|---|---|',
      `| Calendar year | ${year} |`,
      `| Calendar year range | ${formatDate(startDate)} – ${formatDate(endDate)} |`,
      `| Data updated through | ${formatDate(effectiveEndDate)} (UTC) |`,
      `| Last successful update | ${date} UTC |`,
      `| Indexed active public repositories | ${formatNumber(activeRepositories.length)} |`,
      `| Active developers | ${formatNumber(activeUsers.length)} |`,
      `| Active developers with star-history data | ${formatNumber(activeDevelopersWithStarHistory)} |`,
      `| Candidate discovery | Top ${PER_SEARCH} by followers + top ${PER_SEARCH} by public repositories |`,
      '| Activity requirement | At least one contribution from January 1 through the latest data date of the current UTC calendar year |',
      '| Ranking timezone | UTC |',
    ].join('\n'),
  );

  for (const { key, table } of renderCategoryTables(leaderboards)) {
    result = replaceMarkerRegion(result, key, table);
  }
  return result;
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
  const activeUsers = users.filter(
    user => user.contributions.contributionsThisYear > 0,
  );
  const activeLogins = new Set(activeUsers.map(user => user.login.toLowerCase()));
  const repositoriesWithStarHistory = await fetchRepositoryStarHistory(
    client,
    repositories,
    activeLogins,
    today,
  );
  const readmePath = path.join(root, 'README.md');
  const leaderboards = getLeaderboards(users, repositoriesWithStarHistory, today);
  const readme = await readFile(readmePath, 'utf8');
  const updatedReadme = renderReadme(readme, users, repositoriesWithStarHistory, leaderboards, now);

  await writeAtomically(readmePath, updatedReadme);

  const activeRepositoryCount = repositories.filter(
    repo => activeLogins.has(repo.owner?.login?.toLowerCase()),
  ).length;

  console.log(
    `Updated ${activeUsers.length} active developers from ${users.length} candidates; ` +
    `${activeRepositoryCount} active public repositories; ` +
    `${client.restRequests} REST and ${client.graphqlRequests} GraphQL requests.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  updateLeaderboard().catch((error) => {
    console.error(`Leaderboard update failed: ${error.message}`);
    process.exitCode = 1;
  });
}
