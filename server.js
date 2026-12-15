import { createReadStream } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicDir = path.join(__dirname, "public");
const dataDir = path.join(__dirname, "data");
const configDir = path.join(__dirname, "config");
const appStateFile = path.join(dataDir, "app-state.json");
const top100File = path.join(dataDir, "top100.json");
const mlbTop100File = path.join(dataDir, "mlb-top100.json");
const baDraftFile = path.join(dataDir, "ba-draft.json");
const mlbDraftFile = path.join(dataDir, "mlb-draft.json");
const eligibilityConfigFile = path.join(configDir, "eligibility.json");

// Baseball America Top 100 fetch config (see .env.example).
// The list lives behind a login + Cloudflare bot-block, so the server replays the
// user's browser cookies (BA session + cf_clearance) with a matching User-Agent.
// This only works because the app runs on the user's own machine/IP.
const BA_TOP100_URL =
  process.env.BA_TOP100_URL || "https://www.baseballamerica.com/rankings/2026-top-100-prospects/";
const BA_DRAFT_URL =
  process.env.BA_DRAFT_URL ||
  "https://www.baseballamerica.com/rankings/2026-top-mlb-draft-prospects/";
let baCookie = process.env.BA_COOKIE || "";
let baUserAgent =
  process.env.BA_USER_AGENT ||
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
let baProspectGradesAuthError = null;
const TOP100_SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000; // refetch lists at most once/day

// MLB.com's free Top 100 (https://www.mlb.com/milb/prospects/top100/) is served by the
// same GraphQL host the player search already uses (DATA_GRAPH_URL). Bump the slug's year
// when a new season's list publishes.
const MLB_TOP100_SLUG = process.env.MLB_TOP100_SLUG || "sel-pr-2026-top100";
const MLB_DRAFT_SLUG = process.env.MLB_DRAFT_SLUG || "sel-pr-2026-draft";

const PROSPECT_TEAMS = [
  { org: "Baltimore Orioles", ba: "2003-baltimore-orioles", mlb: "orioles" },
  { org: "Boston Red Sox", ba: "2004-boston-red-sox", mlb: "redsox" },
  { org: "New York Yankees", ba: "2029-new-york-yankees", mlb: "yankees" },
  { org: "Tampa Bay Rays", ba: "2021-tampa-bay-rays", mlb: "rays" },
  { org: "Toronto Blue Jays", ba: "2023-toronto-blue-jays", mlb: "bluejays" },
  { org: "Chicago White Sox", ba: "2027-chicago-white-sox", mlb: "whitesox" },
  { org: "Cleveland Guardians", ba: "2007-cleveland-guardians", mlb: "guardians" },
  { org: "Detroit Tigers", ba: "2009-detroit-tigers", mlb: "tigers" },
  { org: "Kansas City Royals", ba: "2011-kansas-city-royals", mlb: "royals" },
  { org: "Minnesota Twins", ba: "2024-minnesota-twins", mlb: "twins" },
  { org: "Houston Astros", ba: "2010-houston-astros", mlb: "astros" },
  { org: "Los Angeles Angels", ba: "2001-los-angeles-angels", mlb: "angels" },
  { org: "Athletics", ba: "2015-athletics", mlb: "athletics" },
  { org: "Seattle Mariners", ba: "2018-seattle-mariners", mlb: "mariners" },
  { org: "Texas Rangers", ba: "2022-texas-rangers", mlb: "rangers" },
  { org: "Atlanta Braves", ba: "2026-atlanta-braves", mlb: "braves" },
  { org: "Miami Marlins", ba: "2028-miami-marlins", mlb: "marlins" },
  { org: "New York Mets", ba: "2014-new-york-mets", mlb: "mets" },
  { org: "Philadelphia Phillies", ba: "2025-philadelphia-phillies", mlb: "phillies" },
  { org: "Washington Nationals", ba: "2013-washington-nationals", mlb: "nationals" },
  { org: "Chicago Cubs", ba: "2005-chicago-cubs", mlb: "cubs" },
  { org: "Cincinnati Reds", ba: "2006-cincinnati-reds", mlb: "reds" },
  { org: "Milwaukee Brewers", ba: "2030-milwaukee-brewers", mlb: "brewers" },
  { org: "Pittsburgh Pirates", ba: "2016-pittsburgh-pirates", mlb: "pirates" },
  { org: "St. Louis Cardinals", ba: "2020-st-louis-cardinals", mlb: "cardinals" },
  { org: "Arizona Diamondbacks", ba: "2002-arizona-diamondbacks", mlb: "dbacks" },
  { org: "Colorado Rockies", ba: "2008-colorado-rockies", mlb: "rockies" },
  { org: "Los Angeles Dodgers", ba: "2012-los-angeles-dodgers", mlb: "dodgers" },
  { org: "San Diego Padres", ba: "2017-san-diego-padres", mlb: "padres" },
  { org: "San Francisco Giants", ba: "2019-san-francisco-giants", mlb: "giants" },
];

const PROSPECT_TEAM_BY_ORG = new Map(
  PROSPECT_TEAMS.map((team) => [normalizePlayerName(team.org), team])
);
PROSPECT_TEAM_BY_ORG.set(normalizePlayerName("Oakland Athletics"), PROSPECT_TEAMS.find((team) => team.mlb === "athletics"));

const DEFAULT_ELIGIBILITY_CONFIG = {
  hitterGamesToQualify: 10,
  starterGamesToQualify: 3,
  relieverAppearancesToQualify: 5,
  closeBuffer: 3,
};

async function loadEligibilityConfig() {
  try {
    const raw = await readFile(eligibilityConfigFile, "utf8");
    return { ...DEFAULT_ELIGIBILITY_CONFIG, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_ELIGIBILITY_CONFIG;
  }
}

const PORT = Number(process.env.PORT || 3000);
const CACHE_TTL_MS = 5 * 60 * 1000;
const MINOR_SPORT_IDS = [1, 11, 12, 13, 14, 16, 22];
const API_BASE = "https://statsapi.mlb.com/api/v1";
const cache = new Map();
const VALID_PERIODS = new Set([
  "yesterday",
  "last3",
  "last7",
  "last14",
  "last30",
  "season",
  "custom",
]);

const staticMimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml; charset=utf-8",
};

function sendJson(response, statusCode, payload, options = {}) {
  const { includeBody = true } = options;
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });

  if (!includeBody) {
    response.end();
    return;
  }

  response.end(JSON.stringify(payload));
}

function sendError(response, statusCode, message) {
  sendJson(response, statusCode, { error: message });
}

function getDefaultAppState() {
  return {
    trackedPlayers: [],
    period: "last7",
    season: String(new Date().getFullYear()),
    customStart: "",
    customEnd: "",
    ownershipFilter: "all",
    levelFilter: "all",
    finderCriteria: getDefaultFinderCriteria(),
  };
}

const VALID_OWNERSHIP_FILTERS = new Set(["all", "owned", "unowned"]);
const VALID_LEVEL_FILTERS = new Set(["all", "mlb", "minors"]);

function isDateString(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
}

function sanitizeTrackedPlayer(player) {
  const playerId = Number(player?.id);

  if (!Number.isInteger(playerId) || playerId <= 0) {
    return null;
  }

  const draftYear = Number(player?.draftYear);

  return {
    id: playerId,
    fullName: typeof player?.fullName === "string" ? player.fullName : `Player ${playerId}`,
    active: Boolean(player?.active),
    primaryPosition:
      typeof player?.primaryPosition === "string" ? player.primaryPosition : "",
    primaryType: typeof player?.primaryType === "string" ? player.primaryType : "",
    birthDate: isDateString(player?.birthDate) ? player.birthDate : null,
    draftYear: Number.isInteger(draftYear) ? draftYear : null,
    nameSlug: typeof player?.nameSlug === "string" ? player.nameSlug : null,
  };
}

function sanitizeAppState(rawState) {
  const defaults = getDefaultAppState();
  const trackedPlayers = Array.isArray(rawState?.trackedPlayers)
    ? rawState.trackedPlayers
        .map(sanitizeTrackedPlayer)
        .filter(Boolean)
        .filter(
          (player, index, players) =>
            players.findIndex((candidate) => candidate.id === player.id) === index
        )
    : defaults.trackedPlayers;
  const period = VALID_PERIODS.has(rawState?.period) ? rawState.period : defaults.period;
  const season = /^\d{4}$/.test(String(rawState?.season || ""))
    ? String(rawState.season)
    : defaults.season;

  return {
    trackedPlayers,
    period,
    season,
    customStart: isDateString(rawState?.customStart) ? rawState.customStart : "",
    customEnd: isDateString(rawState?.customEnd) ? rawState.customEnd : "",
    ownershipFilter: VALID_OWNERSHIP_FILTERS.has(rawState?.ownershipFilter)
      ? rawState.ownershipFilter
      : "all",
    levelFilter: VALID_LEVEL_FILTERS.has(rawState?.levelFilter)
      ? rawState.levelFilter
      : "all",
    finderCriteria: sanitizeFinderCriteria(rawState?.finderCriteria),
  };
}

async function writeAppState(rawState) {
  const sanitizedState = sanitizeAppState(rawState);

  await mkdir(dataDir, { recursive: true });
  await writeFile(appStateFile, `${JSON.stringify(sanitizedState, null, 2)}\n`, "utf8");

  return sanitizedState;
}

async function readAppState() {
  try {
    const fileContents = await readFile(appStateFile, "utf8");
    return sanitizeAppState(JSON.parse(fileContents));
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) {
      return writeAppState(getDefaultAppState());
    }

    throw error;
  }
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;

    if (size > 1_000_000) {
      throw new Error("Request body too large.");
    }

    chunks.push(chunk);
  }

  if (chunks.length === 0) {
    return {};
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("Invalid JSON body.");
  }
}

function isLocalRequest(request) {
  const address = request.socket?.remoteAddress || "";
  return (
    address === "127.0.0.1" ||
    address === "::1" ||
    address === "::ffff:127.0.0.1" ||
    address === "localhost"
  );
}

function isSameOriginRequest(request) {
  const origin = request.headers.origin;
  if (!origin) return true;

  try {
    return new URL(origin).host === request.headers.host;
  } catch {
    return false;
  }
}

function normalizeBaCookie(value) {
  return String(value || "").replace(/\r?\n/g, " ").trim();
}

function normalizeBaUserAgent(value) {
  return String(value || "").replace(/\r?\n/g, " ").trim();
}

function saveBaSession({ cookie, userAgent }) {
  const normalizedCookie = normalizeBaCookie(cookie);
  const normalizedUserAgent = normalizeBaUserAgent(userAgent);

  if (!normalizedCookie) {
    throw new Error("Paste the Baseball America Cookie header before saving.");
  }

  baCookie = normalizedCookie;
  if (normalizedUserAgent) {
    baUserAgent = normalizedUserAgent;
  }
  baProspectGradesAuthError = null;
  clearCacheNamespace("ba-prospect-team-grades");

  return {
    configured: Boolean(baCookie),
    userAgent: baUserAgent,
  };
}

function getCacheKey(parts) {
  return JSON.stringify(parts);
}

async function getCached(parts, loader, ttlMs = CACHE_TTL_MS) {
  const cacheKey = getCacheKey(parts);
  const cached = cache.get(cacheKey);

  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const value = await loader();
  cache.set(cacheKey, { value, expiresAt: Date.now() + ttlMs });
  return value;
}

function clearCacheNamespace(namespace) {
  for (const key of cache.keys()) {
    try {
      const parts = JSON.parse(key);
      if (parts?.[0] === namespace) cache.delete(key);
    } catch {
      // Ignore non-standard keys; cache keys produced by getCacheKey are JSON.
    }
  }
}

const FETCH_TIMEOUT_MS = 15000;
const FETCH_RETRIES = 2;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Resilient JSON GET for the MLB API: per-attempt timeout + a couple of retries with
// backoff on transient failures (network errors and 5xx). Flaky cellular links drop
// requests; without this, a single blip would lose a player's stats.
async function fetchJson(url, { retries = FETCH_RETRIES, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent": "minor-leaguers-app/1.0",
          Accept: "application/json",
        },
      });

      // Retry server-side errors; client errors (4xx) won't improve on retry.
      if (response.status >= 500) {
        throw new Error(`MLB API request failed (${response.status})`);
      }
      if (!response.ok) {
        throw new Error(`MLB API request failed (${response.status})`);
      }

      return await response.json();
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await sleep(300 * (attempt + 1)); // 300ms, 600ms
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}

function buildPeopleHydrateUrl(playerId, season, group, sportId) {
  const hydrate = `stats(type=[gameLog],season=${season},group=[${group}],sportId=${sportId})`;
  return `${API_BASE}/people/${playerId}?hydrate=${encodeURIComponent(hydrate)}`;
}

async function getTeam(teamId) {
  return getCached(["team", teamId], async () => {
    const payload = await fetchJson(`${API_BASE}/teams/${teamId}`);
    return payload.teams?.[0] || null;
  });
}

async function getPlayerProfile(playerId) {
  return getCached(["player-profile", playerId], async () => {
    const payload = await fetchJson(
      `${API_BASE}/people/${playerId}?hydrate=currentTeam,rosterEntries`
    );
    const player = payload.people?.[0];

    if (!player) {
      throw new Error("Player not found.");
    }

    return player;
  });
}

const NOTABLE_STATUS_CODES = {
  DES: { label: "DFA", description: "Designated for Assignment" },
  DIS: { label: "IL", description: "Injured List" },
  D7: { label: "IL-7", description: "7-Day Injured List" },
  D10: { label: "IL-10", description: "10-Day Injured List" },
  D15: { label: "IL-15", description: "15-Day Injured List" },
  D60: { label: "IL-60", description: "60-Day Injured List" },
  RA: { label: "Rehab", description: "Rehab Assignment" },
  SUS: { label: "SUSP", description: "Suspended" },
  RST: { label: "REST", description: "Restricted List" },
  NRI: { label: "NRI", description: "Non-Roster Invitee" },
  TR: { label: "Traded", description: "Traded" },
  REL: { label: "Released", description: "Released" },
};

function getCurrentRosterStatus(player) {
  const entries = player.rosterEntries;
  if (!Array.isArray(entries) || entries.length === 0) return null;

  const active = entries.find((e) => e.isActive);
  const entry = active || entries[0];
  const code = entry?.status?.code || "";

  return NOTABLE_STATUS_CODES[code] || null;
}

const DATA_GRAPH_URL = "https://data-graph.mlb.com/graphql";

async function searchGraphQL(query) {
  const graphqlQuery = {
    query: `{ search(query: ${JSON.stringify(query)}) { ... on PlayerHit { playerId player { id fullName primaryPosition { abbreviation } } } } }`,
  };

  const response = await fetch(DATA_GRAPH_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "minor-leaguers-app/1.0",
      Accept: "application/json",
    },
    body: JSON.stringify(graphqlQuery),
  });

  if (!response.ok) return [];

  const payload = await response.json();
  const hits = payload.data?.search || [];

  const playerIds = hits
    .filter((hit) => hit.playerId)
    .map((hit) => hit.playerId);

  // Deduplicate and fetch full profiles so they match the Stats API format
  const uniqueIds = [...new Set(playerIds)];
  const profiles = await Promise.allSettled(
    uniqueIds.map((id) => getPlayerProfile(id))
  );

  return profiles
    .filter((r) => r.status === "fulfilled")
    .map((r) => r.value);
}

async function getSearchResults(rawQuery) {
  const query = rawQuery.trim();

  if (!query) {
    return [];
  }

  const directPlayerId = extractPlayerId(query);
  if (directPlayerId) {
    const player = await getPlayerProfile(directPlayerId);
    return [player];
  }

  return getCached(["player-search", query.toLowerCase()], async () => {
    const payload = await fetchJson(
      `${API_BASE}/people/search?names=${encodeURIComponent(query)}&hydrate=currentTeam`
    );
    const players = (payload.people || []).filter((person) => person.isPlayer);
    const activePlayers = players.filter((person) => person.active);
    const candidatePool = activePlayers.length > 0 ? activePlayers : players;

    const results = candidatePool
      .map((person) => ({
        ...person,
        searchScore: scorePlayerMatch(person, query),
      }))
      .sort((left, right) => right.searchScore - left.searchScore)
      .slice(0, 10);

    if (results.length > 0) return results;

    // Fallback to MLB GraphQL search for better minor league coverage
    return searchGraphQL(query);
  });
}

function scorePlayerMatch(player, rawQuery) {
  const query = rawQuery.trim().toLowerCase();
  const fullName = (player.fullName || "").toLowerCase();
  const firstName = (player.firstName || "").toLowerCase();
  const lastName = (player.lastName || "").toLowerCase();
  const fullNameNoSpaces = fullName.replace(/\s+/g, "");
  const queryNoSpaces = query.replace(/\s+/g, "");
  let score = 0;

  if (player.active) {
    score += 50;
  }

  if (fullName === query) {
    score += 200;
  } else if (fullName.startsWith(query)) {
    score += 140;
  } else if (fullName.includes(query)) {
    score += 100;
  }

  if (`${firstName}${lastName}` === queryNoSpaces || fullNameNoSpaces === queryNoSpaces) {
    score += 120;
  }

  if (lastName === query || firstName === query) {
    score += 35;
  }

  if (typeof player.draftYear === "number") {
    score += Math.max(0, player.draftYear - 2000);
  }

  return score;
}

function extractPlayerId(value) {
  const trimmed = value.trim();

  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed);
  }

  const playerUrlMatch = trimmed.match(/\/player\/[^/?#]+-(\d+)(?:[/?#]|$)/i);
  if (playerUrlMatch) {
    return Number(playerUrlMatch[1]);
  }

  return null;
}

function inferStatGroup(player) {
  const playerType = player.primaryPosition?.type || "";
  return playerType === "Pitcher" ? "pitching" : "hitting";
}

async function getSeasonLogs(playerId, season, group) {
  return getCached(["season-logs", playerId, season, group], async () => {
    const payloads = await Promise.all(
      MINOR_SPORT_IDS.map(async (sportId) => ({
        sportId,
        payload: await fetchJson(buildPeopleHydrateUrl(playerId, season, group, sportId)),
      }))
    );

    const uniqueLogs = new Map();

    for (const { sportId, payload } of payloads) {
      const player = payload.people?.[0];
      const splits = player?.stats?.[0]?.splits || [];

      for (const log of splits) {
        const key = String(log.game?.gamePk || `${log.date}-${log.team?.id || "team"}`);
        if (!uniqueLogs.has(key)) {
          uniqueLogs.set(key, { ...log, _sportId: sportId });
        }
      }
    }

    return Array.from(uniqueLogs.values()).sort((left, right) =>
      left.date.localeCompare(right.date)
    );
  });
}

// ---------------------------------------------------------------------------
// Batched MLB fetches — the watchlist summary path requests many players at once.
// The Stats API accepts `personIds`/`teamIds` lists, so we collapse ~9 calls-per-player
// into a handful of batched calls (constant in roster size) instead of fanning out.
// ---------------------------------------------------------------------------

const PEOPLE_BATCH_SIZE = 150;

function chunkArray(items, size) {
  const chunks = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

function cacheValue(parts, value, ttlMs = CACHE_TTL_MS) {
  cache.set(getCacheKey(parts), { value, expiresAt: Date.now() + ttlMs });
}

async function fetchPeopleBatch(ids, hydrate) {
  const people = [];
  for (const chunk of chunkArray(ids, PEOPLE_BATCH_SIZE)) {
    const url = `${API_BASE}/people?personIds=${chunk.join(",")}&hydrate=${encodeURIComponent(hydrate)}`;
    const payload = await fetchJson(url);
    for (const person of payload.people || []) {
      people.push(person);
    }
  }
  return people;
}

// One batched profile fetch -> Map<id, person>. Warms the per-id profile cache so the
// search/eligibility paths reuse it.
async function getPlayerProfilesBatch(ids) {
  const people = await fetchPeopleBatch(ids, "currentTeam,rosterEntries,education");
  const map = new Map();
  for (const person of people) {
    map.set(person.id, person);
    cacheValue(["player-profile", person.id], person);
  }
  return map;
}

// Batched game logs for one stat group, across all 7 minor/MLB sport levels. The 7 sport
// calls run in parallel; a failing sport degrades to "no logs for that level" rather than
// dropping players. Dedups per player exactly like getSeasonLogs and warms its cache.
async function getSeasonLogsBatch(ids, season, group) {
  if (ids.length === 0) return new Map();

  const perSport = await Promise.all(
    MINOR_SPORT_IDS.map(async (sportId) => {
      const hydrate = `stats(type=[gameLog],season=${season},group=[${group}],sportId=${sportId})`;
      try {
        return { sportId, people: await fetchPeopleBatch(ids, hydrate) };
      } catch (error) {
        console.error(`Batch logs failed for sport ${sportId} (${group}):`, error.message);
        return { sportId, people: [] };
      }
    })
  );

  const logsByPlayer = new Map(ids.map((id) => [id, new Map()]));

  for (const { sportId, people } of perSport) {
    for (const person of people) {
      const bucket = logsByPlayer.get(person.id);
      if (!bucket) continue;
      const splits = person.stats?.[0]?.splits || [];
      for (const log of splits) {
        const key = String(log.game?.gamePk || `${log.date}-${log.team?.id || "team"}`);
        if (!bucket.has(key)) {
          bucket.set(key, { ...log, _sportId: sportId });
        }
      }
    }
  }

  const result = new Map();
  for (const [id, bucket] of logsByPlayer) {
    const logs = Array.from(bucket.values()).sort((left, right) =>
      left.date.localeCompare(right.date)
    );
    result.set(id, logs);
    cacheValue(["season-logs", id, season, group], logs);
  }
  return result;
}

// All MLB + minor-league teams in one cached call -> Map<id, team>. The /teams endpoint
// ignores a teamIds filter but honors sportIds, and we only need team details for the
// parent-org name (level comes from log.sport). Affiliations change rarely, so cache long
// and warm the per-id team cache for the resolveParentOrgName path.
const TEAMS_MAP_TTL_MS = 6 * 60 * 60 * 1000;

async function getAllTeamsMap() {
  return getCached(
    ["all-teams-map"],
    async () => {
      const sportIds = MINOR_SPORT_IDS.join(",");
      const payload = await fetchJson(`${API_BASE}/teams?sportIds=${sportIds}`);
      const map = new Map();
      for (const team of payload.teams || []) {
        map.set(team.id, team);
        cacheValue(["team", team.id], team);
      }
      return map;
    },
    TEAMS_MAP_TTL_MS
  );
}

function getCurrentDateString() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function shiftDate(dateString, days) {
  const date = new Date(`${dateString}T12:00:00`);
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

function formatRangeLabel(period, startDate, endDate) {
  const labels = {
    yesterday: "Yesterday",
    last3: "Last 3 Days",
    last7: "Last 7 Days",
    last14: "Last 14 Days",
    last30: "Last 30 Days",
    season: "Season To Date",
    custom: "Custom Range",
  };

  if (period === "custom" && startDate && endDate) {
    return `${startDate} to ${endDate}`;
  }

  return labels[period] || "Season To Date";
}

function resolveRange({ period, startDate, endDate, season }) {
  const today = getCurrentDateString();

  if (period === "custom") {
    if (!startDate || !endDate) {
      throw new Error("Custom range requires both a start date and end date.");
    }

    if (startDate > endDate) {
      throw new Error("Custom range start date must be before the end date.");
    }

    return {
      label: formatRangeLabel(period, startDate, endDate),
      startDate,
      endDate,
    };
  }

  if (period === "season") {
    const seasonEnd = `${season}-12-31`;
    return {
      label: formatRangeLabel(period),
      startDate: `${season}-01-01`,
      endDate: today < seasonEnd ? today : seasonEnd,
    };
  }

  const end = period === "yesterday" ? shiftDate(today, -1) : today;
  const offsets = {
    yesterday: 0,
    last3: -2,
    last7: -6,
    last14: -13,
    last30: -29,
  };
  const start = shiftDate(end, offsets[period] ?? -6);

  return {
    label: formatRangeLabel(period),
    startDate: start,
    endDate: end,
  };
}

function filterLogsByRange(logs, range) {
  return logs.filter((log) => log.date >= range.startDate && log.date <= range.endDate);
}

function sumNumber(values) {
  return values.reduce((total, value) => total + (Number(value) || 0), 0);
}

function formatAverage(value, digits = 3) {
  if (!Number.isFinite(value)) {
    return ".000";
  }

  const fixed = value.toFixed(digits);
  return fixed.startsWith("0") ? fixed.slice(1) : fixed;
}

function toOuts(inningsPitched) {
  const value = String(inningsPitched || "0.0");
  const [wholePart, partialOuts = "0"] = value.split(".");
  return Number(wholePart) * 3 + Number(partialOuts);
}

function outsToInnings(outs) {
  const fullInnings = Math.floor(outs / 3);
  const partialOuts = outs % 3;
  return `${fullInnings}.${partialOuts}`;
}

function formatRate(value, digits = 2) {
  if (!Number.isFinite(value)) {
    return "0.00";
  }

  return value.toFixed(digits);
}

function aggregateHittingLogs(logs) {
  const totals = {
    games: logs.length,
    plateAppearances: sumNumber(logs.map((log) => log.stat?.plateAppearances)),
    atBats: sumNumber(logs.map((log) => log.stat?.atBats)),
    runs: sumNumber(logs.map((log) => log.stat?.runs)),
    hits: sumNumber(logs.map((log) => log.stat?.hits)),
    doubles: sumNumber(logs.map((log) => log.stat?.doubles)),
    triples: sumNumber(logs.map((log) => log.stat?.triples)),
    homeRuns: sumNumber(logs.map((log) => log.stat?.homeRuns)),
    rbi: sumNumber(logs.map((log) => log.stat?.rbi)),
    walks: sumNumber(logs.map((log) => log.stat?.baseOnBalls)),
    strikeOuts: sumNumber(logs.map((log) => log.stat?.strikeOuts)),
    stolenBases: sumNumber(logs.map((log) => log.stat?.stolenBases)),
    caughtStealing: sumNumber(logs.map((log) => log.stat?.caughtStealing)),
    hitByPitch: sumNumber(logs.map((log) => log.stat?.hitByPitch)),
    sacFlies: sumNumber(logs.map((log) => log.stat?.sacFlies)),
    totalBases: sumNumber(logs.map((log) => log.stat?.totalBases)),
  };

  const battingAverage =
    totals.atBats > 0 ? totals.hits / totals.atBats : 0;
  const onBasePercentage =
    totals.atBats + totals.walks + totals.hitByPitch + totals.sacFlies > 0
      ? (totals.hits + totals.walks + totals.hitByPitch) /
        (totals.atBats + totals.walks + totals.hitByPitch + totals.sacFlies)
      : 0;
  const sluggingPercentage =
    totals.atBats > 0 ? totals.totalBases / totals.atBats : 0;

  return {
    ...totals,
    avg: formatAverage(battingAverage),
    obp: formatAverage(onBasePercentage),
    slg: formatAverage(sluggingPercentage),
    ops: formatAverage(onBasePercentage + sluggingPercentage),
  };
}

function aggregatePitchingLogs(logs) {
  const inningsOuts = sumNumber(logs.map((log) => toOuts(log.stat?.inningsPitched)));
  const inningsPitched = outsToInnings(inningsOuts);
  const hits = sumNumber(logs.map((log) => log.stat?.hits));
  const earnedRuns = sumNumber(logs.map((log) => log.stat?.earnedRuns));
  const walks = sumNumber(logs.map((log) => log.stat?.baseOnBalls));
  const strikeOuts = sumNumber(logs.map((log) => log.stat?.strikeOuts));
  const homeRuns = sumNumber(logs.map((log) => log.stat?.homeRuns));
  const wins = sumNumber(logs.map((log) => log.stat?.wins));
  const losses = sumNumber(logs.map((log) => log.stat?.losses));
  const saves = sumNumber(logs.map((log) => log.stat?.saves));
  const gamesStarted = sumNumber(logs.map((log) => log.stat?.gamesStarted));
  const runs = sumNumber(logs.map((log) => log.stat?.runs));
  const hitBatters = sumNumber(logs.map((log) => log.stat?.hitBatsmen));

  const inningsDecimal = inningsOuts / 3;
  const era = inningsDecimal > 0 ? (earnedRuns * 9) / inningsDecimal : 0;
  const whip = inningsDecimal > 0 ? (walks + hits) / inningsDecimal : 0;

  return {
    games: logs.length,
    gamesStarted,
    inningsPitched,
    hits,
    runs,
    earnedRuns,
    walks,
    strikeOuts,
    homeRuns,
    wins,
    losses,
    saves,
    hitBatters,
    era: formatRate(era),
    whip: formatRate(whip),
  };
}

const SPORT_ABBREVIATIONS = {
  1: "MLB", 11: "AAA", 12: "AA", 13: "A+", 14: "A", 16: "ROK", 22: "NCAA",
};

function buildTeamContext(logs, fallbackPlayer, teamMap) {
  const latestLog = logs[logs.length - 1];
  const teams = Array.from(new Set(logs.map((log) => log.team?.name).filter(Boolean)));
  const levels = Array.from(new Set(logs.map((log) => log.sport?.abbreviation).filter(Boolean)));

  // Resolve the parent MLB club name and level from the pre-fetched team map.
  let mlbClubName = "";
  let teamLevel = "";
  const teamId = latestLog?.team?.id || fallbackPlayer.currentTeam?.id;

  if (teamId) {
    const teamDetails = teamMap.get(teamId);
    if (teamDetails?.parentOrgName && !IGNORED_ORG_IDS.has(teamDetails.parentOrgId)) {
      mlbClubName = teamDetails.parentOrgName;
    } else if (teamDetails?.sport?.id === 1 && !IGNORED_ORG_IDS.has(teamDetails.id)) {
      mlbClubName = teamDetails.name || "";
    }
    teamLevel = SPORT_ABBREVIATIONS[teamDetails?.sport?.id] || "";
  }

  const directTeam = latestLog?.team?.name || fallbackPlayer.currentTeam?.name || "";

  // Amateur fallback: players with no pro logs/team (e.g. college pitchers, whose NCAA
  // game logs MLB rarely tracks) — show their school instead of "No active team".
  const edu = fallbackPlayer.education || {};
  const college = edu.colleges?.[0]?.name || "";
  const hs = edu.highschools?.[0];
  const schoolName = college || (hs ? [hs.name, hs.city, hs.state].filter(Boolean).join(", ") : "");
  const schoolLevel = college ? "NCAA" : hs ? "HS" : "";

  const rawLatestLevel = directTeam
    ? SPORT_ABBREVIATIONS[latestLog?.sport?.id] ||
      latestLog?.sport?.abbreviation ||
      teamLevel ||
      "MiLB"
    : schoolLevel || "—";

  return {
    latestTeam: directTeam || schoolName || "No active team",
    latestLevel: rawLatestLevel,
    mlbClubName,
    teams,
    levels,
  };
}

// Synchronous: builds one player's summary from already-fetched profile, logs, and team map.
function buildSummaryFromData(player, logs, teamMap, season, range, ownedNames, otherOwnedMap) {
  const group = inferStatGroup(player);
  const filteredLogs = filterLogsByRange(logs, range);
  const aggregate =
    group === "pitching"
      ? aggregatePitchingLogs(filteredLogs)
      : aggregateHittingLogs(filteredLogs);
  const teamContext = buildTeamContext(logs, player, teamMap);
  const latestGame = filteredLogs[filteredLogs.length - 1] || logs[logs.length - 1] || null;
  const normalizedName = normalizePlayerName(player.fullName);
  const owned = ownedNames ? ownedNames.has(normalizedName) : false;
  const ownedByOther = !owned && otherOwnedMap ? otherOwnedMap.get(normalizedName) || null : null;

  return {
    playerId: player.id,
    group,
    owned,
    ownedByOther,
    fullName: player.fullName,
    nameSlug: player.nameSlug || `${player.fullName.toLowerCase().replace(/\s+/g, "-")}-${player.id}`,
    primaryPosition: player.primaryPosition?.abbreviation || "",
    age: player.currentAge || null,
    rosterStatus: getCurrentRosterStatus(player)?.label || "",
    rosterStatusDescription: getCurrentRosterStatus(player)?.description || "",
    active: Boolean(player.active),
    hasData: filteredLogs.length > 0,
    season,
    range,
    latestTeam: teamContext.latestTeam,
    mlbClubName: teamContext.mlbClubName,
    latestLevel: teamContext.latestLevel,
    teams: teamContext.teams,
    levels: teamContext.levels,
    lastGameDate: latestGame?.date || null,
    stats: aggregate,
  };
}

function sanitizePlayerIdList(value) {
  return String(value || "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => /^\d+$/.test(id))
    .map((id) => Number(id));
}

const IGNORED_ORG_IDS = new Set([11]); // Office of the Commissioner

async function resolveParentOrgName(currentTeam) {
  if (!currentTeam?.id) return "";
  if (currentTeam.parentOrgId) {
    if (IGNORED_ORG_IDS.has(currentTeam.parentOrgId)) return "";
    try {
      const parentOrg = await getTeam(currentTeam.parentOrgId);
      return parentOrg?.name || "";
    } catch {
      return "";
    }
  }
  // If no parentOrgId, the team itself might be an MLB club
  try {
    const team = await getTeam(currentTeam.id);
    if (IGNORED_ORG_IDS.has(team?.id)) return "";
    if (team?.sport?.id === 1) return team.name || "";
  } catch {
    // ignore
  }
  return "";
}

async function mapPlayerSearchResult(player, ownedNames, otherOwnedMap) {
  const parentOrgName = await resolveParentOrgName(player.currentTeam);
  const normalizedName = normalizePlayerName(player.fullName);
  const owned = ownedNames ? ownedNames.has(normalizedName) : false;
  const ownedByOther = !owned && otherOwnedMap ? otherOwnedMap.get(normalizedName) || null : null;
  return {
    id: player.id,
    fullName: player.fullName,
    active: Boolean(player.active),
    primaryPosition: player.primaryPosition?.abbreviation || "",
    primaryType: player.primaryPosition?.type || "",
    birthDate: player.birthDate || null,
    draftYear: player.draftYear || null,
    nameSlug: player.nameSlug || null,
    parentOrgName,
    owned,
    ownedByOther,
  };
}

const FANTRAX_BASE = "https://www.fantrax.com/fxea/general";

function isFantraxConfigured() {
  return Boolean(process.env.FANTRAX_API_KEY);
}

async function fetchFantrax(path, params = {}) {
  const apiKey = process.env.FANTRAX_API_KEY;
  if (!apiKey) {
    throw new Error("FANTRAX_API_KEY is not configured in .env");
  }
  const url = new URL(`${FANTRAX_BASE}/${path}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  // The key is a secret: it goes on the request only, never into cache keys or logs.
  url.searchParams.set("apiKey", apiKey);
  return getCached(["fantrax", path, JSON.stringify(params)], async () => {
    const response = await fetch(url, {
      headers: {
        "User-Agent": "minor-leaguers-app/1.0",
        Accept: "application/json",
      },
    });
    if (!response.ok) {
      throw new Error(`Fantrax API request failed (${response.status})`);
    }
    const payload = await response.json();
    // Fantrax reports refusals (bad key, call not covered) as HTTP 200 with an error body.
    if (payload && !Array.isArray(payload) && payload.error) {
      throw new Error(`Fantrax ${path}: ${payload.error.message || "request refused"}`);
    }
    return payload;
  });
}

// A single-league API key can't call getLeagues, so the league comes from
// FANTRAX_LEAGUE_ID or the key's own season list (newest first, skipping seasons the
// key isn't accepted for yet), and the user's team is found by FANTRAX_TEAM_NAME.
// Returns the same shape getLeagues used to: [{ leagueId, leagueName, sport, teamId, teamName }].
async function getFantraxLeagues() {
  return getCached(["fantrax-leagues"], async () => {
    const configuredLeagueId = String(process.env.FANTRAX_LEAGUE_ID || "").trim();
    let leagueIds;
    if (configuredLeagueId) {
      leagueIds = [configuredLeagueId];
    } else {
      const seasonsPayload = await fetchFantrax("getLeagueSeasons");
      leagueIds = (Array.isArray(seasonsPayload.seasons) ? seasonsPayload.seasons : [])
        .slice()
        .sort((left, right) => Number(right.year) - Number(left.year))
        .map((season) => season.leagueId)
        .filter(Boolean);
    }

    const wantedTeam = String(process.env.FANTRAX_TEAM_NAME || "").trim().toLowerCase();
    let lastError = null;
    for (const leagueId of leagueIds) {
      try {
        const info = await fetchFantrax("getLeagueInfo", { leagueId, excludePlayerInfo: "true" });
        const team = wantedTeam
          ? Object.values(info.teamInfo || {}).find(
              (entry) => String(entry?.name || "").trim().toLowerCase() === wantedTeam
            )
          : null;
        return [
          {
            leagueId,
            leagueName: info.leagueName || "",
            sport: "MLB",
            teamId: team?.id || null,
            teamName: team?.name || "",
          },
        ];
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("Fantrax returned no league for this API key.");
  });
}

async function getFantraxPlayerMap(sport) {
  return getCached(["fantrax-player-map", sport], async () => {
    const payload = await fetchFantrax("getPlayerIds", { sport });
    return payload || {};
  }, 60 * 60 * 1000); // 1 hour TTL — player pool changes slowly
}

function normalizePlayerName(name) {
  return String(name || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[.']/g, "")
    .replace(/[^\w\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s+(jr|sr|ii|iii|iv|v)$/i, "")
    .trim();
}

async function computeHitterPositionStarts(mlbamId, season) {
  try {
    const logs = await getSeasonLogs(mlbamId, season, "hitting");
    const starts = {};
    for (const log of logs) {
      if (log.gameType && log.gameType !== "R") continue;
      if (log._sportId !== 1) continue;
      const positions = Array.isArray(log.positionsPlayed) ? log.positionsPlayed : [];
      if (positions.length === 0) continue;
      const startAbbr = positions[0].abbreviation || "";
      if (!startAbbr) continue;
      starts[startAbbr] = (starts[startAbbr] || 0) + 1;
    }
    return starts;
  } catch (error) {
    console.error(`Could not compute hitter starts for ${mlbamId}:`, error.message);
    return {};
  }
}

async function computePitcherRoleCounts(mlbamId, season) {
  try {
    const logs = await getSeasonLogs(mlbamId, season, "pitching");
    let gamesStarted = 0;
    let reliefAppearances = 0;
    for (const log of logs) {
      if (log.gameType && log.gameType !== "R") continue;
      if (log._sportId !== 1) continue;
      const gs = Number(log.stat?.gamesStarted || 0);
      const gp = Number(log.stat?.gamesPlayed || 0);
      if (gs > 0) {
        gamesStarted += gs;
      } else if (gp > 0) {
        reliefAppearances += gp;
      }
    }
    return { gamesStarted, reliefAppearances };
  } catch (error) {
    console.error(`Could not compute pitcher role counts for ${mlbamId}:`, error.message);
    return { gamesStarted: 0, reliefAppearances: 0 };
  }
}

async function resolveFantraxPlayerToMlbamProfile(fantraxPlayer) {
  try {
    const results = await getSearchResults(fantraxPlayer.name || "");
    if (results.length === 0) return null;
    const targetName = normalizePlayerName(fantraxPlayer.name);
    const targetIsPitcher = ["P", "SP", "RP"].includes(fantraxPlayer.primaryPosition);
    let match = results.find((p) => {
      if (normalizePlayerName(p.fullName) !== targetName) return false;
      const isPitcher = p.primaryPosition?.type === "Pitcher";
      return isPitcher === targetIsPitcher;
    });
    if (!match) match = results.find((p) => normalizePlayerName(p.fullName) === targetName);
    if (!match) match = results[0];
    return match || null;
  } catch {
    return null;
  }
}

function profileToTrackedPlayer(player) {
  return {
    id: player.id,
    fullName: player.fullName,
    active: Boolean(player.active),
    primaryPosition: player.primaryPosition?.abbreviation || "",
    primaryType: player.primaryPosition?.type || "",
    birthDate: player.birthDate || null,
    draftYear: player.draftYear || null,
    nameSlug: player.nameSlug || null,
  };
}

async function resolveFantraxPlayerToProfile(fantraxPlayer) {
  const name = fantraxPlayer.name;
  if (!name) return null;

  try {
    const results = await getSearchResults(name);
    if (results.length === 0) return null;

    const targetName = normalizePlayerName(name);
    const targetIsPitcher = ["P", "SP", "RP"].includes(fantraxPlayer.primaryPosition);

    // 1. Exact name + pitcher/hitter match
    let match = results.find((p) => {
      if (normalizePlayerName(p.fullName) !== targetName) return false;
      const isPitcher = p.primaryPosition?.type === "Pitcher";
      return isPitcher === targetIsPitcher;
    });

    // 2. Exact name match only
    if (!match) {
      match = results.find((p) => normalizePlayerName(p.fullName) === targetName);
    }

    // 3. Top-scored result (already sorted)
    if (!match) match = results[0];

    return match ? profileToTrackedPlayer(match) : null;
  } catch (error) {
    console.error(`Could not resolve Fantrax player ${name}:`, error.message);
    return null;
  }
}

async function importFantraxToWatchlist() {
  const currentState = await readAppState();
  const teams = await getFantraxMyTeams();

  // Collect all Fantrax players
  const fantraxPlayers = teams.flatMap((team) => team.players);

  // Skip names already in the watchlist
  const existingNames = new Set(
    currentState.trackedPlayers.map((p) => normalizePlayerName(p.fullName))
  );

  const toResolve = fantraxPlayers.filter((fp) => {
    const n = normalizePlayerName(fp.name);
    return n && !existingNames.has(n);
  });

  // Resolve each one to an MLBAM profile (in parallel, but with Promise.allSettled so failures don't kill the batch)
  const resolved = await Promise.allSettled(
    toResolve.map((fp) => resolveFantraxPlayerToProfile(fp))
  );

  const newPlayers = resolved
    .filter((r) => r.status === "fulfilled" && r.value)
    .map((r) => r.value);

  // Dedupe against existing tracked IDs
  const existingIds = new Set(currentState.trackedPlayers.map((p) => p.id));
  const uniqueNew = newPlayers.filter((p) => !existingIds.has(p.id));

  const merged = {
    ...currentState,
    trackedPlayers: [...currentState.trackedPlayers, ...uniqueNew],
  };

  const saved = await writeAppState(merged);
  return {
    state: saved,
    imported: uniqueNew.length,
    fantraxTotal: fantraxPlayers.length,
    alreadyInWatchlist: fantraxPlayers.length - toResolve.length,
    unresolved: toResolve.length - uniqueNew.length,
  };
}

async function getFantraxOwnedNameSet() {
  if (!isFantraxConfigured()) return new Set();

  try {
    const teams = await getFantraxMyTeams();
    const names = new Set();
    for (const team of teams) {
      for (const player of team.players) {
        const n = normalizePlayerName(player.name);
        if (n) names.add(n);
      }
    }
    return names;
  } catch (error) {
    console.error("Could not build Fantrax owned set:", error.message);
    return new Set();
  }
}

async function getFantraxOtherOwnedMap() {
  if (!isFantraxConfigured()) return new Map();

  try {
    const leagues = await getFantraxLeagues();
    const ownedMap = new Map();

    for (const league of leagues) {
      const { leagueId, teamId: myTeamId, sport } = league;
      // Without knowing which team is ours, every roster would look like "another team".
      if (!leagueId || !myTeamId) continue;

      try {
        const [rostersPayload, playerMap] = await Promise.all([
          fetchFantrax("getTeamRosters", { leagueId }),
          getFantraxPlayerMap(sport || "MLB"),
        ]);
        const rosters = rostersPayload.rosters || {};
        for (const [otherTeamId, roster] of Object.entries(rosters)) {
          if (otherTeamId === myTeamId) continue;
          const otherTeamName = roster.teamName || "Another team";
          for (const item of roster.rosterItems || []) {
            const meta = playerMap[item.id] || {};
            const rawName = meta.name || "";
            const commaIdx = rawName.indexOf(",");
            const name = commaIdx >= 0
              ? `${rawName.slice(commaIdx + 1).trim()} ${rawName.slice(0, commaIdx).trim()}`
              : rawName;
            const n = normalizePlayerName(name);
            if (!n) continue;
            if (!ownedMap.has(n)) ownedMap.set(n, otherTeamName);
          }
        }
      } catch (error) {
        console.error(`Could not read other rosters for league ${leagueId}:`, error.message);
      }
    }

    return ownedMap;
  } catch (error) {
    console.error("Could not build Fantrax other-owned map:", error.message);
    return new Map();
  }
}

const HITTER_ELIGIBILITY_POSITIONS = ["C", "1B", "2B", "3B", "SS", "LF", "CF", "RF"];

async function buildEligibilityProgress(fantraxTeams, season) {
  const config = await loadEligibilityConfig();
  const teams = [];

  for (const team of fantraxTeams) {
    const playerTasks = team.players.map(async (player) => {
      const eligible = (player.eligiblePositions || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const isPitcher = ["P", "SP", "RP"].includes(player.primaryPosition);

      const mlbamProfile = await resolveFantraxPlayerToMlbamProfile(player);
      if (!mlbamProfile?.id) return null;

      const progress = [];

      const addEntry = (pos, count, needed) => {
        const remaining = needed - count;
        if (remaining > 0 && remaining <= config.closeBuffer) {
          progress.push({ position: pos, current: count, needed, remaining, qualified: false });
        } else if (remaining <= 0) {
          progress.push({ position: pos, current: count, needed, remaining: 0, qualified: true });
        }
      };

      if (!isPitcher) {
        const starts = await computeHitterPositionStarts(mlbamProfile.id, season);
        for (const pos of HITTER_ELIGIBILITY_POSITIONS) {
          if (eligible.includes(pos)) continue;
          const count = starts[pos] || 0;
          if (count === 0) continue;
          addEntry(pos, count, config.hitterGamesToQualify);
        }
      } else {
        const { gamesStarted, reliefAppearances } = await computePitcherRoleCounts(
          mlbamProfile.id,
          season
        );
        if (!eligible.includes("SP") && gamesStarted > 0) {
          addEntry("SP", gamesStarted, config.starterGamesToQualify);
        }
        if (!eligible.includes("RP") && reliefAppearances > 0) {
          addEntry("RP", reliefAppearances, config.relieverAppearancesToQualify);
        }
      }

      if (progress.length === 0) return null;
      return {
        fantraxId: player.fantraxId,
        name: player.name,
        team: player.team,
        status: player.status,
        progress,
      };
    });

    const results = await Promise.all(playerTasks);
    const enrichedPlayers = results.filter(Boolean);

    if (enrichedPlayers.length > 0) {
      teams.push({
        leagueId: team.leagueId,
        leagueName: team.leagueName,
        teamId: team.teamId,
        teamName: team.teamName,
        players: enrichedPlayers,
      });
    }
  }

  return { teams, config };
}

async function getFantraxMyTeams() {
  const leagues = await getFantraxLeagues();
  if (leagues.length > 0 && !leagues.some((league) => league.teamId)) {
    throw new Error(
      "FANTRAX_TEAM_NAME in .env is missing or doesn't match a team name in your Fantrax league"
    );
  }
  const result = [];

  for (const league of leagues) {
    const { leagueId, teamId, leagueName, teamName, sport } = league;
    if (!leagueId || !teamId) continue;

    try {
      const [rostersPayload, playerMap, leagueInfoPayload] = await Promise.all([
        fetchFantrax("getTeamRosters", { leagueId }),
        getFantraxPlayerMap(sport || "MLB"),
        fetchFantrax("getLeagueInfo", { leagueId }),
      ]);

      const roster = rostersPayload.rosters?.[teamId];
      if (!roster) continue;

      const leaguePlayerInfo = leagueInfoPayload.playerInfo || {};

      const players = (roster.rosterItems || []).map((item) => {
        const meta = playerMap[item.id] || {};
        const leagueMeta = leaguePlayerInfo[item.id] || {};
        const rawName = meta.name || "";
        const commaIdx = rawName.indexOf(",");
        const name = commaIdx >= 0
          ? `${rawName.slice(commaIdx + 1).trim()} ${rawName.slice(0, commaIdx).trim()}`
          : rawName;
        return {
          fantraxId: item.id,
          name,
          team: meta.team || "",
          primaryPosition: meta.position || "",
          eligiblePositions: leagueMeta.eligiblePos || "",
          rosterPosition: item.position || "",
          status: item.status || "",
          contract: item.contract?.smallId === "3" ? "C" : item.contract?.smallId || "",
        };
      });

      result.push({
        leagueId,
        leagueName: leagueName || "",
        sport: sport || "",
        teamId,
        teamName: teamName || roster.teamName || "",
        players,
      });
    } catch (error) {
      console.error(`Could not fetch roster for league ${leagueId}:`, error.message);
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// Baseball America Top 100 prospects
// ---------------------------------------------------------------------------

// Distinguishes failure modes so the UI can show an actionable message.
// codes: "no-cookie" | "blocked" | "auth" | "http" | "parse"
class BaFetchError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "BaFetchError";
    this.code = code;
  }
}

const BA_USER_MESSAGES = {
  "no-cookie": "Baseball America access is not configured.",
  blocked:
    "Baseball America blocked the request (Cloudflare). Refresh your BA access with a current Cookie header including cf_clearance.",
  auth: "Baseball America access expired. Refresh your BA Cookie header.",
  http: "Baseball America request failed.",
  parse: "Couldn't read the list from Baseball America — the page format may have changed.",
};

async function fetchBaHtml(url) {
  if (!baCookie) {
    throw new BaFetchError(BA_USER_MESSAGES["no-cookie"], "no-cookie");
  }

  const response = await fetch(url, {
    redirect: "manual",
    headers: {
      Cookie: baCookie,
      "User-Agent": baUserAgent,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });

  // A redirect almost always means the session cookie is no longer valid
  // (bounced to a login / account page).
  if (response.status >= 300 && response.status < 400) {
    throw new BaFetchError(BA_USER_MESSAGES.auth, "auth");
  }

  if (response.status === 403 || response.status === 503) {
    throw new BaFetchError(BA_USER_MESSAGES.blocked, "blocked");
  }

  if (!response.ok) {
    throw new BaFetchError(`${BA_USER_MESSAGES.http} (${response.status})`, "http");
  }

  const html = await response.text();

  // Cloudflare interstitial can return 200 with a challenge body. Match only the
  // distinctive challenge markers — the benign "challenge-platform" script tag also
  // appears on the real page, so it must NOT be used for detection.
  if (/<title>\s*Just a moment|cf-browser-verification|cf_chl_opt/i.test(html)) {
    throw new BaFetchError(BA_USER_MESSAGES.blocked, "blocked");
  }

  return html;
}

// Extracts the JSON array that follows `marker` (e.g. '"rankings":') by string-aware
// bracket matching, so brackets inside string values (scouting reports) don't fool it.
function extractJsonArrayAfter(text, marker) {
  const keyIdx = text.indexOf(marker);
  if (keyIdx === -1) return null;
  const start = text.indexOf("[", keyIdx);
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

function decodeBasicHtml(value) {
  return String(value || "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#x3D;|&#61;/g, "=")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function textFromHtml(value) {
  return decodeBasicHtml(value)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/p>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const GRADE_LABELS = new Map([
  ["ba grade", "BA Grade"],
  ["risk", "Risk"],
  ["hit", "Hit"],
  ["power", "Power"],
  ["run", "Run"],
  ["speed", "Run"],
  ["arm", "Arm"],
  ["field", "Field"],
  ["defense", "Field"],
  ["fastball", "Fastball"],
  ["curveball", "Curveball"],
  ["curve", "Curveball"],
  ["slider", "Slider"],
  ["changeup", "Changeup"],
  ["change", "Changeup"],
  ["control", "Control"],
  ["overall", "Overall"],
]);

function normalizeGradeLabel(label) {
  const normalized = String(label || "").toLowerCase().replace(/\s+/g, " ").trim();
  return GRADE_LABELS.get(normalized) || label;
}

function parseGradePairs(segment) {
  const details = [];
  const pairRe =
    /\b(BA Grade|Risk|Hit|Power|Run|Speed|Arm|Field|Defense|Fastball|Curveball|Curve|Slider|Changeup|Change|Control|Overall)\b\s*:?\s*(\d{2}(?:\s*\/\s*\d{2})?|Low|Medium|High|Very High|Extreme|[LMHVX])\b/gi;
  let match;

  while ((match = pairRe.exec(segment))) {
    const label = normalizeGradeLabel(match[1]);
    const value = String(match[2]).replace(/\s+/g, "").trim();
    if (!details.some((detail) => detail.label === label)) {
      details.push({ label, value });
    }
  }

  return details;
}

function mergeGradeDetails(...groups) {
  const details = [];
  for (const group of groups) {
    for (const detail of group || []) {
      if (!details.some((existing) => existing.label === detail.label)) {
        details.push(detail);
      }
    }
  }
  return details;
}

function extractProspectGradeFromText(value) {
  const text = textFromHtml(value);
  if (!text) return null;

  let baGradeDetails = [];
  let riskDetails = [];
  let overall = "";
  const baGradeMatch = text.match(
    /\bBA Grade\/Risk\s*:?\s*(\d{2})(?:\s*\/\s*(Very High|Extreme|Medium|High|Low|[LMHVX]))?/i
  );
  if (baGradeMatch) {
    overall = baGradeMatch[1];
    baGradeDetails = [{ label: "BA Grade", value: baGradeMatch[1] }];
    if (baGradeMatch[2]) {
      riskDetails = [{ label: "Risk", value: baGradeMatch[2].replace(/\s+/g, " ").trim() }];
    }
  }

  const scoutingIdx = text.search(/\bScouting grades?\b/i);
  const scoutingSegment = scoutingIdx >= 0 ? text.slice(scoutingIdx, scoutingIdx + 240) : text;
  const scoutingDetails = parseGradePairs(scoutingSegment);
  const overallDetail = scoutingDetails.find((detail) => detail.label === "Overall");
  if (!overall && overallDetail) overall = overallDetail.value;

  const details = mergeGradeDetails(baGradeDetails, riskDetails, scoutingDetails);
  if (!overall && details.length === 0) return null;

  return {
    overall,
    details,
  };
}

function extractProspectGradeFromEntry(entry) {
  const textCandidates = [
    entry?.report?.body,
    entry?.report?.content,
    entry?.report?.summary,
    entry?.prospectBio?.contentText,
    entry?.contentText,
    entry?.body,
    entry?.description,
  ];

  if (Array.isArray(entry?.prospectBio)) {
    // MLB returns historical bios oldest-first, while its player page displays the
    // last/current report. Check newest-first so our grade matches the page.
    textCandidates.push(...entry.prospectBio.toReversed().map((bio) => bio?.contentText));
  }

  for (const text of textCandidates) {
    const grade = extractProspectGradeFromText(text);
    if (grade) return grade;
  }

  return null;
}

// The Top 100 is server-rendered as a JSON `"rankings":[...]` array embedded in the page.
// Each entry: { rank, player:{ person:{ fullName }, primaryPosition:{ code } }, team:{ name } }.
// Validates ~100 rows so an expired-cookie / marketing page never yields garbage.
function parseBaTop100(html) {
  const arrayText = extractJsonArrayAfter(html, '"rankings":');
  let players = [];

  if (arrayText) {
    try {
      players = JSON.parse(arrayText)
        .map((entry) => {
          const rank = Number(entry?.rank);
          // Use the common first+last name (BA's playerDisplayName / useName), NOT fullName —
          // fullName includes middle names ("Walker Clay Jenkins") which never match Fantrax
          // rosters ("Walker Jenkins"), causing rostered players to look available.
          const person = entry?.player?.person || {};
          const first = person.useName || person.firstName || "";
          const last = person.lastName || "";
          const name =
            entry?.playerDisplayName ||
            (first && last ? `${first} ${last}` : person.fullName || "");
          const position =
            entry?.player?.primaryPosition?.code || entry?.player?.primaryPositionCode || "";
          const org = entry?.team?.name || "";
          // Draft reports embed the school in the report body, e.g.
          // "<strong>School:</strong> Oak Grove HS, Hattiesburg, Miss. <strong>Committed..."
          const schoolMatch = String(entry?.report?.body || "").match(
            /School:\s*<\/strong>\s*([^<]+)/i
          );
          const school = schoolMatch
            ? schoolMatch[1].replace(/\s+/g, " ").trim().replace(/\.$/, "")
            : "";
          if (!Number.isInteger(rank) || !name) return null;
          return {
            rank,
            name: String(name).trim(),
            position: String(position).trim(),
            org: String(org).trim(),
            school,
          };
        })
        .filter(Boolean);
    } catch {
      players = [];
    }
  }

  const seenRanks = new Set();
  players = players.filter((p) => (seenRanks.has(p.rank) ? false : seenRanks.add(p.rank)));
  players.sort((a, b) => a.rank - b.rank);

  if (players.length < 50) {
    throw new BaFetchError(BA_USER_MESSAGES.parse, "parse");
  }

  return players;
}

// BA's most recent content revision across the list (report/player updatedDate) — the
// truest "last updated" for the ranking. Returns a yyyy-mm-dd string or null. BA forward-
// dates some lists (e.g. the draft board is uniformly stamped a few days ahead), so clamp
// to `today` — we never show a future "updated" date.
function parseBaListUpdated(html, today = new Date().toISOString().slice(0, 10)) {
  const arrayText = extractJsonArrayAfter(html, '"rankings":');
  if (!arrayText) return null;
  let entries;
  try {
    entries = JSON.parse(arrayText);
  } catch {
    return null;
  }
  let max = null;
  for (const entry of entries) {
    const updated = entry?.report?.updatedDate || entry?.player?.updatedDate;
    if (updated && (!max || updated > max)) max = updated;
  }
  if (!max) return null;
  const date = max.slice(0, 10);
  return date > today ? today : date;
}

async function readTop100Snapshot(file = top100File) {
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.players) ? parsed : null;
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function writeTop100Snapshot(snapshot, file = top100File) {
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  return snapshot;
}

function getSeasonFromUrl(url) {
  const match = String(url).match(/(20\d{2})/);
  return match ? Number(match[1]) : new Date().getFullYear();
}

// Fetches + parses a Baseball America rankings page (Top 100 or draft), persisting a
// snapshot. Returns { players, fetchedAt, season, sourceUrl, stale, error }; falls back to
// the last good snapshot when a live fetch fails so the feature keeps working.
async function getBaList({ url, file, forceRefresh = false }) {
  const existing = await readTop100Snapshot(file);
  const isFresh =
    existing && Date.now() - new Date(existing.fetchedAt).getTime() < TOP100_SNAPSHOT_TTL_MS;

  if (existing && isFresh && !forceRefresh) {
    return { ...existing, stale: false, error: null };
  }

  try {
    const html = await fetchBaHtml(url);
    const players = parseBaTop100(html);
    const snapshot = {
      fetchedAt: new Date().toISOString(),
      sourceUrl: url,
      season: getSeasonFromUrl(url),
      listUpdated: parseBaListUpdated(html),
      players,
    };
    await writeTop100Snapshot(snapshot, file);
    return { ...snapshot, stale: false, error: null };
  } catch (error) {
    const message =
      error instanceof BaFetchError ? error.message : "Could not fetch the Baseball America list.";
    const errorCode = error instanceof BaFetchError ? error.code : "http";
    if (existing) {
      return { ...existing, stale: true, error: message, errorCode };
    }
    return {
      players: [],
      fetchedAt: null,
      season: getSeasonFromUrl(url),
      sourceUrl: url,
      stale: false,
      error: message,
      errorCode,
    };
  }
}

// The draft lists run 200-500 deep; we only surface the top 50.
const DRAFT_CAP = 50;
const capPlayers = (result, n) => ({
  ...result,
  players: (result.players || []).filter((player) => player.rank <= n),
});

const getTop100 = (opts = {}) => getBaList({ url: BA_TOP100_URL, file: top100File, ...opts });
const getBaDraft = (opts = {}) =>
  getBaList({ url: BA_DRAFT_URL, file: baDraftFile, ...opts }).then((r) => capPlayers(r, DRAFT_CAP));

// Maps the GraphQL getPlayerRankingsFromSelection result into our common shape.
// Pure (no network) so it can be unit-tested. Uses the player's common name
// (useName + boxscoreName), matching how Fantrax stores names.
function mapMlbRankings(entries) {
  const players = (Array.isArray(entries) ? entries : [])
    .map((entry) => {
      const player = entry?.playerEntity?.player || {};
      // useName + lastName gives the common first+last name (e.g. "Leo De Vries").
      // NOT boxscoreName — that's sometimes "Last, F" format ("De Paula, Jos").
      const first = player.useName || player.firstName || "";
      const last = player.lastName || "";
      let name = first && last ? `${first} ${last}` : "";
      if (!name && typeof player.nameSlug === "string") {
        // "jesus-made-815908" -> "jesus made"
        name = player.nameSlug.replace(/-\d+$/, "").replace(/-/g, " ");
      }
      // Prefer the parent MLB org, but for amateurs that's the catch-all "Office of the
      // Commissioner" — fall back to the actual team (college / USA Baseball squad).
      const roster = player.activeRoster || null;
      const org = roster
        ? (!IGNORED_ORG_IDS.has(roster.parentOrgId) && roster.parentOrgName) || roster.name || ""
        : "";
      // Amateur "current school" (draft prospects): prefer the college for college players,
      // else the high school "Name, City, ST". Matches Baseball America's School field.
      const edu = player.education || {};
      const hs = (edu.highschools && edu.highschools[0]) || null;
      const college = (edu.colleges && edu.colleges[0]) || null;
      const school = college
        ? college.name || ""
        : hs
          ? [hs.name, hs.city, hs.state].filter(Boolean).join(", ")
          : "";
      const rank = Number(entry?.rank);
      if (!Number.isInteger(rank) || !name) return null;
      return {
        rank,
        name: name.trim(),
        position: entry?.playerEntity?.position || "",
        org: org.trim(),
        school: school.trim(),
      };
    })
    .filter(Boolean);

  const seen = new Set();
  return players
    .filter((p) => (seen.has(p.rank) ? false : seen.add(p.rank)))
    .sort((a, b) => a.rank - b.rank);
}

// Fetches an MLB ranking selection by slug. The GraphQL endpoint caps each page at 100,
// so we page via `skip` until a short page (the Top 100 stops after one page; the draft
// list runs ~250 across three).
async function fetchMlbRankings(slug) {
  const entries = [];

  for (let skip = 0; skip < 400; skip += 100) {
    const query = `{ getPlayerRankingsFromSelection(limit:100, skip:${skip}, slug:"${slug}") { rank playerEntity { position player { id useName firstName lastName nameSlug activeRoster { name parentOrgName parentOrgId } education { highschools { name city state } colleges { name } } } } } }`;
    const response = await fetch(DATA_GRAPH_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "minor-leaguers-app/1.0",
        Accept: "application/json",
      },
      body: JSON.stringify({ query }),
    });

    if (!response.ok) {
      throw new Error(`MLB prospects request failed (${response.status})`);
    }
    const payload = await response.json();
    if (payload.errors) {
      throw new Error("MLB prospects query returned errors.");
    }

    const page = payload.data?.getPlayerRankingsFromSelection || [];
    entries.push(...page);
    if (page.length < 100) break;
  }

  const players = mapMlbRankings(entries);
  if (players.length < 50) {
    throw new Error("MLB prospects response had too few players — format may have changed.");
  }
  return players;
}

// Signature of a ranking: ordered "rank:name" pairs. Changes when players are added,
// removed, or re-ranked — i.e. when the list was updated.
function rankingSignature(players) {
  return (players || []).map((p) => `${p.rank}:${p.name}`).join("|");
}

// MLB doesn't expose a list update date, so we infer one: stamp `today` when the ranking
// differs from the stored snapshot (or on first capture), otherwise carry the prior date.
function resolveDetectedUpdate(existing, newPlayers, today) {
  if (!existing) return today;
  if (rankingSignature(existing.players) !== rankingSignature(newPlayers)) return today;
  return existing.listUpdated || today;
}

// Mirrors getBaList for MLB.com (free/unauthenticated, so failures are rare).
async function getMlbList({ slug, sourceUrl, file, forceRefresh = false }) {
  const existing = await readTop100Snapshot(file);
  const isFresh =
    existing && Date.now() - new Date(existing.fetchedAt).getTime() < TOP100_SNAPSHOT_TTL_MS;

  if (existing && isFresh && !forceRefresh) {
    return { ...existing, stale: false, error: null };
  }

  try {
    const players = await fetchMlbRankings(slug);
    const snapshot = {
      fetchedAt: new Date().toISOString(),
      sourceUrl,
      season: getSeasonFromUrl(slug),
      // MLB has no source date — infer it from when the ranking actually changes.
      listUpdated: resolveDetectedUpdate(existing, players, new Date().toISOString().slice(0, 10)),
      players,
    };
    await writeTop100Snapshot(snapshot, file);
    return { ...snapshot, stale: false, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not fetch the MLB list.";
    if (existing) return { ...existing, stale: true, error: message };
    return {
      players: [],
      fetchedAt: null,
      season: getSeasonFromUrl(slug),
      sourceUrl,
      stale: false,
      error: message,
    };
  }
}

const getMlbTop100 = (opts = {}) =>
  getMlbList({
    slug: MLB_TOP100_SLUG,
    sourceUrl: "https://www.mlb.com/milb/prospects/top100/",
    file: mlbTop100File,
    ...opts,
  });
const getMlbDraft = (opts = {}) =>
  getMlbList({
    slug: MLB_DRAFT_SLUG,
    sourceUrl: "https://www.mlb.com/milb/prospects/draft/",
    file: mlbDraftFile,
    ...opts,
  }).then((r) => capPlayers(r, DRAFT_CAP));

function mapBaProspectTeamEntries(entries, sourceUrl) {
  return (Array.isArray(entries) ? entries : [])
    .map((entry) => {
      const rank = Number(entry?.rank);
      const person = entry?.player?.person || {};
      const first = person.useName || person.firstName || "";
      const last = person.lastName || "";
      const name =
        entry?.playerDisplayName ||
        (first && last ? `${first} ${last}` : person.fullName || entry?.name || "");
      if (!Number.isInteger(rank) || !name) return null;

      return {
        rank,
        playerId: Number(person.mlbId || person.mlbamId || entry?.player?.mlbId) || null,
        name: String(name).trim(),
        position: String(
          entry?.player?.primaryPosition?.code || entry?.player?.primaryPositionCode || ""
        ).trim(),
        grade: extractProspectGradeFromEntry(entry),
        sourceUrl,
      };
    })
    .filter((player) => player && player.grade);
}

function parseBaProspectTeam(html, sourceUrl) {
  const arrayText = extractJsonArrayAfter(html, '"rankings":');
  if (!arrayText) return [];

  try {
    return mapBaProspectTeamEntries(JSON.parse(arrayText), sourceUrl);
  } catch {
    return [];
  }
}

async function validateBaProspectGradesAccess() {
  const team = PROSPECT_TEAMS.find((candidate) => candidate.mlb === "dodgers") || PROSPECT_TEAMS[0];
  const sourceUrl = `https://www.baseballamerica.com/teams/${team.ba}/prospects/`;
  await fetchBaHtml(sourceUrl);
}

async function getBaProspectTeamGrades(team) {
  if (baProspectGradesAuthError) return [];

  const cacheKey = getCacheKey(["ba-prospect-team-grades", team.ba]);
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const sourceUrl = `https://www.baseballamerica.com/teams/${team.ba}/prospects/`;
  try {
    const players = parseBaProspectTeam(await fetchBaHtml(sourceUrl), sourceUrl);
    cache.set(cacheKey, { value: players, expiresAt: Date.now() + TOP100_SNAPSHOT_TTL_MS });
    return players;
  } catch (error) {
    if (
      error instanceof BaFetchError &&
      ["no-cookie", "blocked", "auth"].includes(error.code)
    ) {
      baProspectGradesAuthError = error;
      console.error(`Could not fetch BA prospect grades: ${error.message}`);
    } else {
      console.error(`Could not fetch BA prospect grades for ${team.org}:`, error.message);
    }
    return [];
  }
}

function mapMlbProspectTeamEntries(entries, sourceUrl) {
  return (Array.isArray(entries) ? entries : [])
    .map((entry) => {
      const player = entry?.playerEntity?.player || {};
      const first = player.useName || player.firstName || "";
      const last = player.lastName || "";
      let name = first && last ? `${first} ${last}` : "";
      if (!name && typeof player.nameSlug === "string") {
        name = player.nameSlug.replace(/-\d+$/, "").replace(/-/g, " ");
      }

      const grade = extractProspectGradeFromEntry(entry?.playerEntity || entry);
      if (!name || !grade) return null;

      return {
        rank: Number(entry?.rank) || null,
        playerId: Number(player.id) || null,
        name: name.trim(),
        position: String(entry?.playerEntity?.position || "").trim(),
        grade,
        sourceUrl,
      };
    })
    .filter(Boolean);
}

async function getMlbProspectTeamGrades(team) {
  return getCached(
    ["mlb-prospect-team-grades", team.mlb],
    async () => {
      const sourceUrl = `https://www.mlb.com/milb/prospects/${team.mlb}/`;
      const slug = `sel-pr-${getSeasonFromUrl(MLB_TOP100_SLUG)}-${team.mlb}`;
      const query = `{ getPlayerRankingsFromSelection(limit:30, slug:"${slug}") { rank playerEntity { position prospectBio { contentText } player { id useName firstName lastName nameSlug } } } }`;
      try {
        const response = await fetch(DATA_GRAPH_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "minor-leaguers-app/1.0",
            Accept: "application/json",
          },
          body: JSON.stringify({ query }),
        });
        if (!response.ok) throw new Error(`MLB prospects request failed (${response.status})`);
        const payload = await response.json();
        if (payload.errors) throw new Error("MLB prospects query returned errors.");
        return mapMlbProspectTeamEntries(
          payload.data?.getPlayerRankingsFromSelection || [],
          sourceUrl
        );
      } catch (error) {
        console.error(`Could not fetch MLB prospect grades for ${team.org}:`, error.message);
        return [];
      }
    },
    TOP100_SNAPSHOT_TTL_MS
  );
}

function findGradeForSummary(prospects, summary) {
  const byId = prospects.find((prospect) => prospect.playerId === summary.playerId);
  if (byId) return byId;

  const normalizedName = normalizePlayerName(summary.fullName);
  return prospects.find((prospect) => normalizePlayerName(prospect.name) === normalizedName) || null;
}

function serializeProspectGrade(match, source) {
  if (!match?.grade?.overall) return null;
  return {
    source,
    rank: match.rank || null,
    overall: match.grade.overall,
    details: match.grade.details || [],
    sourceUrl: match.sourceUrl || "",
  };
}

async function attachProspectGrades(items) {
  const teamMap = new Map();
  for (const item of items) {
    const team = PROSPECT_TEAM_BY_ORG.get(normalizePlayerName(item.mlbClubName));
    if (team) teamMap.set(team.org, team);
  }

  const teamGrades = new Map();
  await Promise.all(
    Array.from(teamMap.values()).map(async (team) => {
      const [ba, mlb] = await Promise.all([
        getBaProspectTeamGrades(team),
        getMlbProspectTeamGrades(team),
      ]);
      teamGrades.set(team.org, { ba, mlb });
    })
  );

  return items.map((item) => {
    const team = PROSPECT_TEAM_BY_ORG.get(normalizePlayerName(item.mlbClubName));
    const grades = team ? teamGrades.get(team.org) : null;
    if (!grades) return { ...item, baGrade: null, mlbGrade: null };

    return {
      ...item,
      baGrade: serializeProspectGrade(findGradeForSummary(grades.ba, item), "BA"),
      mlbGrade: serializeProspectGrade(findGradeForSummary(grades.mlb, item), "MLB"),
    };
  });
}

// ---------------------------------------------------------------------------
// Player finder: search every org's Top 30 list from one service (BA or MLB) for
// prospects at a position with at least a minimum overall grade, joined with the
// other service's grade, MLB profile context, and Fantrax ownership.
// ---------------------------------------------------------------------------

const FINDER_SOURCES = new Set(["ba", "mlb"]);
const FINDER_POSITIONS = new Set(["C", "1B", "2B", "3B", "SS", "OF", "HIT", "RHP", "LHP", "PIT"]);
const FINDER_MIN_GRADE_RANGE = { min: 20, max: 80 };
const FINDER_TEAM_CONCURRENCY = 5;
const PITCHER_POSITION_TOKENS = new Set(["P", "RHP", "LHP", "SP", "RP", "RHSP", "LHSP", "RHRP", "LHRP", "TWP"]);
const OUTFIELD_POSITION_TOKENS = new Set(["OF", "LF", "CF", "RF"]);

function getDefaultFinderCriteria() {
  return { source: "mlb", position: "HIT", minGrade: 50, includeOwned: false };
}

function sanitizeFinderCriteria(raw) {
  const defaults = getDefaultFinderCriteria();
  const minGrade = Number(raw?.minGrade);
  return {
    source: FINDER_SOURCES.has(raw?.source) ? raw.source : defaults.source,
    position: FINDER_POSITIONS.has(raw?.position) ? raw.position : defaults.position,
    minGrade:
      Number.isInteger(minGrade) &&
      minGrade >= FINDER_MIN_GRADE_RANGE.min &&
      minGrade <= FINDER_MIN_GRADE_RANGE.max
        ? minGrade
        : defaults.minGrade,
    includeOwned: raw?.includeOwned === true || raw?.includeOwned === "1" || raw?.includeOwned === "true",
  };
}

function positionTokens(position) {
  return String(position || "")
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
}

// Multi-position listings ("SS/3B") match any listed position; two-way players
// (TWP) count as both hitters and pitchers.
function matchesFinderPosition(position, filter) {
  const tokens = positionTokens(position);
  if (tokens.length === 0) return false;

  switch (filter) {
    case "HIT":
      return tokens.some((token) => token === "TWP" || !PITCHER_POSITION_TOKENS.has(token));
    case "PIT":
      return tokens.some((token) => PITCHER_POSITION_TOKENS.has(token));
    case "OF":
      return tokens.some((token) => OUTFIELD_POSITION_TOKENS.has(token));
    case "RHP":
      return tokens.some((token) => token.startsWith("RH"));
    case "LHP":
      return tokens.some((token) => token.startsWith("LH"));
    default:
      return tokens.includes(filter);
  }
}

// MLB profile fallback when a service list has no position for a player.
function profileFinderPosition(profile) {
  const abbreviation = profile?.primaryPosition?.abbreviation || "";
  if (abbreviation === "P") {
    const hand = profile?.pitchHand?.code;
    return hand === "L" ? "LHP" : hand === "R" ? "RHP" : "P";
  }
  return abbreviation;
}

// ID-first, then normalized-name fallback. Never matches two missing IDs to each other.
function findProspectMatch(prospects, { playerId, name }) {
  if (playerId) {
    const byId = prospects.find((prospect) => prospect.playerId === playerId);
    if (byId) return byId;
  }
  const normalizedName = normalizePlayerName(name);
  if (!normalizedName) return null;
  return prospects.find((prospect) => normalizePlayerName(prospect.name) === normalizedName) || null;
}

// Pure: filter each org's primary-service list by grade and listed position, and attach
// the other service's grade. Players whose position isn't listed by either service stay
// in the result (position: "") so the caller can resolve it from the MLB profile.
function collectFinderCandidates(teamLists, criteria) {
  const primaryLabel = criteria.source === "ba" ? "BA" : "MLB";
  const otherLabel = criteria.source === "ba" ? "MLB" : "BA";
  const byKey = new Map();

  for (const { team, primary, other } of teamLists) {
    for (const entry of primary || []) {
      const overall = parseFloat(entry?.grade?.overall);
      if (!Number.isFinite(overall) || overall < criteria.minGrade) continue;

      const otherMatch = findProspectMatch(other || [], entry);
      const position = entry.position || otherMatch?.position || "";
      if (position && !matchesFinderPosition(position, criteria.position)) continue;

      const candidate = {
        playerId: entry.playerId || otherMatch?.playerId || null,
        name: entry.name,
        org: team.org,
        rank: entry.rank || null,
        position,
        overall,
        grade: serializeProspectGrade(entry, primaryLabel),
        otherGrade: serializeProspectGrade(otherMatch, otherLabel),
      };

      const key = candidate.playerId ? `id:${candidate.playerId}` : `name:${normalizePlayerName(candidate.name)}`;
      const existing = byKey.get(key);
      if (!existing || existing.overall < candidate.overall) byKey.set(key, candidate);
    }
  }

  return Array.from(byKey.values());
}

// Pure: resolve profile context and ownership, apply the ownership filter, and sort.
// ownership = { checked, mine: Set<name>, rostered: Set<name>, otherTeams: Map<name, team> }.
// A player is only "available" when the league roster was read and none of their names match.
function finalizeFinderRows(candidates, { profiles, teamMap, ownership, criteria }) {
  const rows = [];
  const unresolved = [];

  for (const candidate of candidates) {
    const profile = candidate.playerId ? profiles.get(candidate.playerId) || null : null;
    const position = candidate.position || profileFinderPosition(profile);

    if (!position) {
      unresolved.push({ name: candidate.name, org: candidate.org, reason: "No position listed" });
      continue;
    }
    if (!matchesFinderPosition(position, criteria.position)) continue;

    const names = [
      candidate.name,
      profile?.fullName,
      profile?.useName && profile?.lastName ? `${profile.useName} ${profile.lastName}` : "",
    ]
      .map(normalizePlayerName)
      .filter(Boolean);

    let ownershipStatus = "unknown";
    let ownedBy = null;
    if (ownership.checked) {
      if (names.some((name) => ownership.mine.has(name))) {
        ownershipStatus = "mine";
      } else if (names.some((name) => ownership.rostered.has(name))) {
        ownershipStatus = "other";
        ownedBy = names.map((name) => ownership.otherTeams.get(name)).find(Boolean) || "Another team";
      } else {
        ownershipStatus = "available";
      }
    }
    if (ownershipStatus === "other" && !criteria.includeOwned) continue;

    const currentTeam = profile?.currentTeam || null;
    const teamDetails = currentTeam?.id ? teamMap.get(currentTeam.id) : null;

    rows.push({
      playerId: candidate.playerId,
      name: profile?.fullName || candidate.name,
      nameSlug: profile?.nameSlug || null,
      position,
      org: candidate.org,
      rank: candidate.rank,
      team: currentTeam?.name || teamDetails?.name || "",
      level: SPORT_ABBREVIATIONS[teamDetails?.sport?.id] || "",
      age: profile?.currentAge || null,
      grade: candidate.grade,
      otherGrade: candidate.otherGrade,
      ownership: ownershipStatus,
      ownedBy,
      trackedPlayer: profile ? profileToTrackedPlayer(profile) : null,
    });
  }

  rows.sort(
    (a, b) =>
      parseFloat(b.grade?.overall) - parseFloat(a.grade?.overall) ||
      (a.rank || 99) - (b.rank || 99) ||
      a.name.localeCompare(b.name)
  );
  return { rows, unresolved };
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function getFinderOwnership() {
  if (!isFantraxConfigured()) {
    return { checked: false, error: "Fantrax isn't configured, so ownership wasn't checked." };
  }

  const [leagueSets, mine, otherTeams] = await Promise.all([
    getLeagueRosterSets(),
    getFantraxOwnedNameSet(),
    getFantraxOtherOwnedMap(),
  ]);
  // Single-league assumption: the first league defines availability.
  const league = leagueSets[0];
  if (!league) {
    return { checked: false, error: "Couldn't read your Fantrax league rosters, so ownership wasn't checked." };
  }

  return {
    checked: true,
    leagueName: league.leagueName,
    rostered: league.rosteredNames,
    mine,
    otherTeams,
  };
}

async function findProspects(rawCriteria) {
  const criteria = sanitizeFinderCriteria(rawCriteria);
  const loadBa = (team) => getBaProspectTeamGrades(team);
  const loadMlb = (team) => getMlbProspectTeamGrades(team);
  const loadPrimary = criteria.source === "ba" ? loadBa : loadMlb;
  const loadOther = criteria.source === "ba" ? loadMlb : loadBa;

  const [teamLists, ownership] = await Promise.all([
    mapWithConcurrency(PROSPECT_TEAMS, FINDER_TEAM_CONCURRENCY, async (team) => {
      const [primary, other] = await Promise.all([loadPrimary(team), loadOther(team)]);
      return { team, primary, other };
    }),
    getFinderOwnership(),
  ]);

  const candidates = collectFinderCandidates(teamLists, criteria);
  const ids = Array.from(new Set(candidates.map((candidate) => candidate.playerId).filter(Boolean)));
  const [profiles, teamMap] = await Promise.all([
    ids.length > 0 ? getPlayerProfilesBatch(ids) : new Map(),
    getAllTeamsMap(),
  ]);
  const { rows, unresolved } = finalizeFinderRows(candidates, { profiles, teamMap, ownership, criteria });

  const countLoaded = (key) => teamLists.filter((list) => list[key].length > 0).length;
  const baKey = criteria.source === "ba" ? "primary" : "other";
  const mlbKey = criteria.source === "ba" ? "other" : "primary";
  const baError = baProspectGradesAuthError;

  return {
    generatedAt: new Date().toISOString(),
    criteria,
    rows,
    unresolved,
    sources: {
      ba: {
        teamsLoaded: countLoaded(baKey),
        teamsTotal: PROSPECT_TEAMS.length,
        error: baError?.message || null,
        needsAuth: Boolean(baError && ["no-cookie", "blocked", "auth"].includes(baError.code)),
      },
      mlb: {
        teamsLoaded: countLoaded(mlbKey),
        teamsTotal: PROSPECT_TEAMS.length,
        error: null,
        needsAuth: false,
      },
    },
    ownership: {
      checked: ownership.checked,
      leagueName: ownership.leagueName || null,
      error: ownership.error || null,
    },
  };
}

// Per-league set of every rostered player name (all teams, including the user's own),
// so we can tell which league(s) a Top 100 prospect is a free agent in.
async function getLeagueRosterSets() {
  if (!isFantraxConfigured()) return [];

  return getCached(["league-roster-sets"], async () => {
    let leagues = [];
    try {
      leagues = await getFantraxLeagues();
    } catch (error) {
      console.error("Could not resolve Fantrax league:", error.message);
    }
    const result = [];

    for (const league of leagues) {
      const { leagueId, leagueName, sport } = league;
      if (!leagueId) continue;

      try {
        const [rostersPayload, playerMap] = await Promise.all([
          fetchFantrax("getTeamRosters", { leagueId }),
          getFantraxPlayerMap(sport || "MLB"),
        ]);
        const rosters = rostersPayload.rosters || {};
        const rosteredNames = new Set();

        for (const roster of Object.values(rosters)) {
          for (const item of roster.rosterItems || []) {
            const rawName = playerMap[item.id]?.name || "";
            const commaIdx = rawName.indexOf(",");
            const name =
              commaIdx >= 0
                ? `${rawName.slice(commaIdx + 1).trim()} ${rawName.slice(0, commaIdx).trim()}`
                : rawName;
            const normalized = normalizePlayerName(name);
            if (normalized) rosteredNames.add(normalized);
          }
        }

        result.push({
          leagueId,
          leagueName: leagueName || "League",
          rosteredNames,
        });
      } catch (error) {
        console.error(`Could not read rosters for league ${leagueId}:`, error.message);
      }
    }

    return result;
  });
}

// A Top 100 player is "available" in a league iff their normalized name is NOT in that
// league's rostered set. We only ever claim availability on a confirmed absence, so any
// name-matching miss hides a prospect rather than falsely listing an owned player as free.
function computeAvailability(top100Players, leagueRosterSets) {
  const available = [];

  for (const player of top100Players) {
    const normalized = normalizePlayerName(player.name);
    if (!normalized) continue;

    const availableIn = leagueRosterSets
      .filter((league) => !league.rosteredNames.has(normalized))
      .map((league) => ({ leagueId: league.leagueId, leagueName: league.leagueName }));

    if (availableIn.length > 0) {
      available.push({
        rank: player.rank,
        name: player.name,
        position: player.position || "",
        org: player.org || "",
        school: player.school || "",
        availableIn,
      });
    }
  }

  available.sort((a, b) => a.rank - b.rank);
  return available;
}

// Shared shape for the two-source availability endpoints (Top 100 and draft).
function buildAvailabilityPayload(baSnapshot, mlbSnapshot, leagueRosterSets) {
  const hasFantrax = leagueRosterSets.length > 0;
  const buildSource = (snapshot) => {
    const errorCode = snapshot.errorCode || null;
    let status = "ok";
    if (snapshot.players.length === 0) status = "no-snapshot";
    else if (snapshot.stale) status = "stale";
    return {
      status,
      snapshotDate: snapshot.fetchedAt || null,
      listUpdated: snapshot.listUpdated || null,
      season: snapshot.season,
      total: snapshot.players.length,
      available: hasFantrax ? computeAvailability(snapshot.players, leagueRosterSets) : [],
      error: snapshot.error || null,
      errorCode,
      needsAuth: ["no-cookie", "blocked", "auth"].includes(errorCode),
    };
  };
  return {
    fantrax: hasFantrax,
    ba: buildSource(baSnapshot),
    mlb: buildSource(mlbSnapshot),
  };
}

async function serveStaticFile(requestPath, response) {
  const normalizedPath = requestPath === "/" ? "/index.html" : requestPath;
  const filePath = path.join(publicDir, normalizedPath);
  const resolvedPath = path.resolve(filePath);

  if (!resolvedPath.startsWith(publicDir)) {
    sendError(response, 403, "Forbidden");
    return;
  }

  try {
    await access(resolvedPath);
  } catch {
    sendError(response, 404, "Not found");
    return;
  }

  const ext = path.extname(resolvedPath);
  response.writeHead(200, {
    "Content-Type": staticMimeTypes[ext] || "application/octet-stream",
  });
  createReadStream(resolvedPath).pipe(response);
}

const server = http.createServer(async (request, response) => {
  try {
    const requestUrl = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    const isHeadRequest = request.method === "HEAD";
    const readMethod = isHeadRequest ? "GET" : request.method;

    if (requestUrl.pathname === "/api/baseball-america/session") {
      if (readMethod === "GET") {
        sendJson(
          response,
          200,
          { configured: Boolean(baCookie), userAgent: baUserAgent },
          { includeBody: !isHeadRequest }
        );
        return;
      }

      if (request.method === "POST") {
        if (!isLocalRequest(request) || !isSameOriginRequest(request)) {
          sendError(response, 403, "Baseball America credentials can only be updated locally.");
          return;
        }

        const payload = await readJsonBody(request);
        const savedSession = saveBaSession(payload);
        try {
          await validateBaProspectGradesAccess();
        } catch (error) {
          if (error instanceof BaFetchError) {
            sendError(
              response,
              403,
              `${error.message} Confirm the Cookie header and User-Agent came from the same logged-in browser tab.`
            );
            return;
          }
          throw error;
        }
        sendJson(response, 200, savedSession);
        return;
      }

      sendError(response, 405, "Method not allowed");
      return;
    }

    if (requestUrl.pathname === "/api/preferences") {
      if (readMethod === "GET") {
        const savedState = await readAppState();
        sendJson(response, 200, savedState, { includeBody: !isHeadRequest });
        return;
      }

      if (request.method === "PUT") {
        const payload = await readJsonBody(request);
        const savedState = await writeAppState(payload);
        sendJson(response, 200, savedState);
        return;
      }

      sendError(response, 405, "Method not allowed");
      return;
    }

    if (requestUrl.pathname === "/api/fantrax/import") {
      if (request.method !== "POST") {
        sendError(response, 405, "Method not allowed");
        return;
      }
      const result = await importFantraxToWatchlist();
      sendJson(response, 200, result);
      return;
    }

    if (readMethod !== "GET") {
      sendError(response, 405, "Method not allowed");
      return;
    }

    if (requestUrl.pathname === "/api/fantrax/my-teams") {
      const teams = await getFantraxMyTeams();
      sendJson(response, 200, { teams }, { includeBody: !isHeadRequest });
      return;
    }

    if (requestUrl.pathname === "/api/fantrax/eligibility-progress") {
      const teams = await getFantraxMyTeams();
      const season = new Date().getFullYear();
      const progress = await buildEligibilityProgress(teams, season);
      sendJson(response, 200, progress, { includeBody: !isHeadRequest });
      return;
    }

    if (requestUrl.pathname === "/api/prospects/top100-availability") {
      const forceRefresh = requestUrl.searchParams.get("refresh") === "1";
      const [baSnapshot, mlbSnapshot, leagueRosterSets] = await Promise.all([
        getTop100({ forceRefresh }),
        getMlbTop100({ forceRefresh }),
        getLeagueRosterSets(),
      ]);

      sendJson(
        response,
        200,
        buildAvailabilityPayload(baSnapshot, mlbSnapshot, leagueRosterSets),
        { includeBody: !isHeadRequest }
      );
      return;
    }

    if (requestUrl.pathname === "/api/prospects/draft-availability") {
      const forceRefresh = requestUrl.searchParams.get("refresh") === "1";
      const [baSnapshot, mlbSnapshot, leagueRosterSets] = await Promise.all([
        getBaDraft({ forceRefresh }),
        getMlbDraft({ forceRefresh }),
        getLeagueRosterSets(),
      ]);

      sendJson(
        response,
        200,
        buildAvailabilityPayload(baSnapshot, mlbSnapshot, leagueRosterSets),
        { includeBody: !isHeadRequest }
      );
      return;
    }

    if (requestUrl.pathname === "/api/prospects/find") {
      if (readMethod !== "GET") {
        sendError(response, 405, "Method not allowed");
        return;
      }
      const report = await findProspects({
        source: requestUrl.searchParams.get("source"),
        position: requestUrl.searchParams.get("position"),
        minGrade: requestUrl.searchParams.get("minGrade"),
        includeOwned: requestUrl.searchParams.get("includeOwned"),
      });
      sendJson(response, 200, report, { includeBody: !isHeadRequest });
      return;
    }

    if (requestUrl.pathname === "/api/health") {
      sendJson(response, 200, { ok: true, now: new Date().toISOString() }, {
        includeBody: !isHeadRequest,
      });
      return;
    }

    if (requestUrl.pathname === "/api/players/search") {
      const query = requestUrl.searchParams.get("q") || "";

      if (query.trim().length < 2 && !extractPlayerId(query)) {
        sendJson(response, 200, { items: [] }, { includeBody: !isHeadRequest });
        return;
      }

      const results = await getSearchResults(query);
      const [ownedNames, otherOwnedMap] = await Promise.all([
        getFantraxOwnedNameSet(),
        getFantraxOtherOwnedMap(),
      ]);
      const items = await Promise.all(
        results.map((player) => mapPlayerSearchResult(player, ownedNames, otherOwnedMap))
      );
      sendJson(response, 200, { items }, {
        includeBody: !isHeadRequest,
      });
      return;
    }

    if (requestUrl.pathname === "/api/players/summaries") {
      const playerIds = sanitizePlayerIdList(requestUrl.searchParams.get("playerIds"));
      const season = Number(requestUrl.searchParams.get("season") || new Date().getFullYear());
      const period = requestUrl.searchParams.get("period") || "last7";
      const startDate = requestUrl.searchParams.get("startDate") || "";
      const endDate = requestUrl.searchParams.get("endDate") || "";

      if (playerIds.length === 0) {
        sendJson(response, 200, {
          generatedAt: new Date().toISOString(),
          items: [],
          season,
        }, {
          includeBody: !isHeadRequest,
        });
        return;
      }

      const range = resolveRange({ period, startDate, endDate, season });

      // Batched fetch: one profile call + per-group log calls, instead of ~9 calls/player.
      const [ownedNames, otherOwnedMap, profiles] = await Promise.all([
        getFantraxOwnedNameSet(),
        getFantraxOtherOwnedMap(),
        getPlayerProfilesBatch(playerIds),
      ]);

      const groupById = new Map();
      const hitterIds = [];
      const pitcherIds = [];
      for (const id of playerIds) {
        const profile = profiles.get(id);
        if (!profile) continue;
        const group = inferStatGroup(profile);
        groupById.set(id, group);
        (group === "pitching" ? pitcherIds : hitterIds).push(id);
      }

      const [hitterLogs, pitcherLogs, teamMap] = await Promise.all([
        getSeasonLogsBatch(hitterIds, season, "hitting"),
        getSeasonLogsBatch(pitcherIds, season, "pitching"),
        getAllTeamsMap(),
      ]);
      const logsFor = (id) =>
        (groupById.get(id) === "pitching" ? pitcherLogs : hitterLogs).get(id) || [];

      // Preserve request order; include every player that has a profile (no silent drops).
      const items = [];
      const missingIds = [];
      for (const id of playerIds) {
        const profile = profiles.get(id);
        if (!profile) {
          missingIds.push(id);
          continue;
        }
        items.push(
          buildSummaryFromData(profile, logsFor(id), teamMap, season, range, ownedNames, otherOwnedMap)
        );
      }
      const gradedItems = await attachProspectGrades(items);

      sendJson(response, 200, {
        generatedAt: new Date().toISOString(),
        season,
        range,
        items: gradedItems,
        missingIds,
      }, {
        includeBody: !isHeadRequest,
      });
      return;
    }


    await serveStaticFile(requestUrl.pathname, response);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected server error";
    sendError(response, 500, message);
  }
});

// Only start listening when run directly (not when imported by a test).
if (process.argv[1] === __filename) {
  server.listen(PORT, () => {
    console.log(`Minor Leaguers app running at http://localhost:${PORT}`);
  });
}

export {
  server,
  parseBaTop100,
  parseBaListUpdated,
  extractProspectGradeFromText,
  parseBaProspectTeam,
  mapMlbProspectTeamEntries,
  mapMlbRankings,
  computeAvailability,
  resolveDetectedUpdate,
  sanitizeAppState,
  sanitizeFinderCriteria,
  matchesFinderPosition,
  collectFinderCandidates,
  finalizeFinderRows,
};
