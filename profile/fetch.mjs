// Reads public GitHub data and saves it to profile/data/github.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const here = (p) => new URL(p, import.meta.url);
const { username } = JSON.parse(await readFile(here('config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('No GITHUB_TOKEN set: skipping the fetch. Cards will use sample data.');
  process.exit(0);
}

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': 'github-profile-cards',
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub API: ${res.status} ${await res.text()}`);
  const body = await res.json();
  if (body.errors) throw new Error(body.errors.map((e) => e.message).join('\n'));
  if (!body.data.user) throw new Error(`GitHub user not found: ${username}`);
  return body.data.user;
}

const user = await gql(
  `query($login: String!) {
    user(login: $login) {
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel } }
        }
      }
    }
  }`,
  { login: username },
);

// All-time commits: the API only answers for one year at a time.
let commits = 0;
for (const year of user.contributionsCollection.contributionYears) {
  const { contributionsCollection: c } = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) { totalCommitContributions }
      }
    }`,
    { login: username, from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` },
  );
  commits += c.totalCommitContributions;
}

// Public repos I own, forks left out.
let repos = 0;
let stars = 0;
const languages = {};
for (let after = null, more = true; more; ) {
  const { repositories: page } = await gql(
    `query($login: String!, $after: String) {
      user(login: $login) {
        repositories(first: 100, after: $after, ownerAffiliations: OWNER, privacy: PUBLIC, isFork: false) {
          totalCount
          pageInfo { hasNextPage endCursor }
          nodes {
            stargazerCount
            languages(first: 20, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name } } }
          }
        }
      }
    }`,
    { login: username, after },
  );
  repos = page.totalCount;
  for (const repo of page.nodes) {
    stars += repo.stargazerCount;
    for (const { size, node } of repo.languages.edges) languages[node.name] = (languages[node.name] ?? 0) + size;
  }
  more = page.pageInfo.hasNextPage;
  after = page.pageInfo.endCursor;
}

const LEVELS = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const calendar = user.contributionsCollection.contributionCalendar;
const data = {
  commits,
  prs: user.pullRequests.totalCount,
  issues: user.issues.totalCount,
  stars,
  repos,
  followers: user.followers.totalCount,
  languages,
  total: calendar.totalContributions,
  days: calendar.weeks.flatMap((w) =>
    w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: LEVELS[d.contributionLevel] })),
  ),
};
await mkdir(here('data/'), { recursive: true });
await writeFile(here('data/github.json'), JSON.stringify(data, null, 2));
console.log(`Saved data for ${username}: ${data.total} contributions this year, ${repos} public repos.`);
