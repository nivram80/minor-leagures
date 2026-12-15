const LEGACY_STORAGE_KEY = "minor-leaguers-state-v1";

const state = {
  currentPage: "home",
  theme: "system",
  trackedPlayers: [],
  searchResults: [],
  summaries: [],
  period: "last7",
  season: String(new Date().getFullYear()),
  customStart: "",
  customEnd: "",
  ownershipFilter: "all",
  levelFilter: "all",
  rangeLabel: "Last 7 Days",
  updatedAt: "",
  loading: false,
  status: "",
  statusType: "info",
  searchQuery: "",
  hitterSort: { column: "ops", direction: "desc" },
  pitcherSort: { column: "era", direction: "asc" },
  searchHighlightIndex: -1,
  fantraxTeams: null,
  fantraxError: "",
  fantraxLoaded: false,
  fantraxEligibility: null,
  top100: null,
  top100Loaded: false,
  draft: null,
  draftLoaded: false,
  baAuthPrompted: false,
  finderCriteria: getDefaultFinderCriteria(),
  finder: { loading: false, report: null, error: "", addedIds: new Set() },
  finderSort: { column: "grade", direction: "desc" },
};

const elements = {
  appShell: document.querySelector("#app-shell"),
  customEnd: document.querySelector("#custom-end"),
  customEndField: document.querySelector("#custom-end-field"),
  customStart: document.querySelector("#custom-start"),
  customStartField: document.querySelector("#custom-start-field"),
  hittersBody: document.querySelector("#hitters-body"),
  hittersTable: document.querySelector("#hitters-table"),
  pageViews: document.querySelectorAll("[data-page-view]"),
  periodSelect: document.querySelector("#period-select"),
  pitcherBody: document.querySelector("#pitchers-body"),
  pitchersTable: document.querySelector("#pitchers-table"),
  playerSearch: document.querySelector("#player-search"),
  pageLinks: document.querySelectorAll("[data-page-link]"),
  refreshButton: document.querySelector("#refresh-button"),
  searchResults: document.querySelector("#search-results"),
  seasonSelect: document.querySelector("#season-select"),
  themeToggle: document.querySelector("#theme-toggle"),
  statusBanner: document.querySelector("#status-banner"),
  updatedAt: document.querySelector("#updated-at"),
  baAccessModal: document.querySelector("#ba-access-modal"),
  baAccessForm: document.querySelector("#ba-access-form"),
  baAccessCookie: document.querySelector("#ba-cookie"),
  baAccessUserAgent: document.querySelector("#ba-user-agent"),
  baAccessError: document.querySelector("#ba-access-error"),
  baAccessSave: document.querySelector("#ba-access-save"),
  baAccessCancel: document.querySelector("#ba-access-cancel"),
  finderCard: document.querySelector("#finder-card"),
  finderForm: document.querySelector("#finder-form"),
  finderPosition: document.querySelector("#finder-position"),
  finderSource: document.querySelector("#finder-source"),
  finderMinGrade: document.querySelector("#finder-min-grade"),
  finderIncludeOwned: document.querySelector("#finder-include-owned"),
  finderRun: document.querySelector("#finder-run"),
  finderClear: document.querySelector("#finder-clear"),
  finderResults: document.querySelector("#finder-results"),
  openFinder: document.querySelector("#open-finder"),
};

function getDefaultFinderCriteria() {
  return { source: "mlb", position: "HIT", minGrade: 50, includeOwned: false };
}

function normalizeFinderCriteria(raw) {
  const defaults = getDefaultFinderCriteria();
  const minGrade = Number(raw?.minGrade);
  return {
    source: ["ba", "mlb"].includes(raw?.source) ? raw.source : defaults.source,
    position: raw?.position || defaults.position,
    minGrade: Number.isInteger(minGrade) ? minGrade : defaults.minGrade,
    includeOwned: raw?.includeOwned === true,
  };
}

let searchDebounceTimer = null;
let statusDismissTimer = null;
let stateSaveChain = Promise.resolve();

function getPageFromHash() {
  const page = window.location.hash.replace("#", "").trim();
  if (page === "watchlist" || page === "stats") return "watchlist";
  if (page === "my-team") return "my-team";
  return "home";
}

function buildSeasonOptions() {
  const currentYear = new Date().getFullYear();
  const seasons = [];

  for (let offset = 0; offset < 6; offset += 1) {
    seasons.push(String(currentYear - offset));
  }

  elements.seasonSelect.innerHTML = seasons
    .map((season) => `<option value="${season}">${season}</option>`)
    .join("");
}

function getDefaultSeason() {
  return String(new Date().getFullYear());
}

function applySavedState(savedState = {}) {
  state.trackedPlayers = Array.isArray(savedState.trackedPlayers) ? savedState.trackedPlayers : [];
  state.period = savedState.period || "last7";
  state.season = savedState.season || getDefaultSeason();
  state.customStart = savedState.customStart || "";
  state.customEnd = savedState.customEnd || "";
  state.ownershipFilter = savedState.ownershipFilter || "all";
  state.levelFilter = savedState.levelFilter || "all";
  state.finderCriteria = normalizeFinderCriteria(savedState.finderCriteria);
  state.theme = window.localStorage.getItem("theme") || "system";
}

function getSerializableState() {
  return {
    trackedPlayers: state.trackedPlayers,
    period: state.period,
    season: state.season,
    customStart: state.customStart,
    customEnd: state.customEnd,
    ownershipFilter: state.ownershipFilter,
    levelFilter: state.levelFilter,
    finderCriteria: state.finderCriteria,
  };
}

function loadLegacyState() {
  const saved = window.localStorage.getItem(LEGACY_STORAGE_KEY);

  if (!saved) {
    return null;
  }

  try {
    return JSON.parse(saved);
  } catch {
    window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    return null;
  }
}

function clearLegacyState() {
  window.localStorage.removeItem(LEGACY_STORAGE_KEY);
}

function isDefaultServerState(savedState) {
  const defaultSeason = getDefaultSeason();

  return (
    Array.isArray(savedState?.trackedPlayers) &&
    savedState.trackedPlayers.length === 0 &&
    (savedState?.period || "last7") === "last7" &&
    (savedState?.season || defaultSeason) === defaultSeason &&
    !savedState?.customStart &&
    !savedState?.customEnd
  );
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  const payload = await response.json();

  if (!response.ok) {
    throw new Error(payload.error || "Request failed.");
  }

  return payload;
}

async function loadServerState() {
  return fetchJson("/api/preferences");
}

function persistState() {
  const snapshot = getSerializableState();

  stateSaveChain = stateSaveChain
    .catch(() => undefined)
    .then(() =>
      fetchJson("/api/preferences", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(snapshot),
      })
    );

  return stateSaveChain;
}

async function persistStateWithFeedback() {
  try {
    await persistState();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not save app state to the server.";
    setStatus(`${message} Changes in this tab may not persist to the JSON file.`, "error");
    throw error;
  }
}

async function hydrateState() {
  let serverState = null;

  try {
    serverState = await loadServerState();
    applySavedState(serverState);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not load the server-saved watchlist.";
    setStatus(message, "error");
  }

  const legacyState = loadLegacyState();

  if (legacyState && (!serverState || isDefaultServerState(serverState))) {
    applySavedState(legacyState);

    try {
      await persistState();
      clearLegacyState();
      setStatus("Moved your old browser-saved watchlist into the server JSON file.", "info");
    } catch {
      setStatus(
        "Loaded your old browser-saved watchlist, but could not write it to the server JSON file.",
        "error"
      );
    }
  }

  applyTheme();
}

function setStatus(message, type = "info") {
  state.status = message;
  state.statusType = type;

  if (statusDismissTimer) {
    window.clearTimeout(statusDismissTimer);
    statusDismissTimer = null;
  }

  if (!message) {
    elements.statusBanner.hidden = true;
    elements.statusBanner.textContent = "";
    elements.statusBanner.className = "status-banner";
    return;
  }

  elements.statusBanner.hidden = false;
  elements.statusBanner.innerHTML = `<span>${message}</span><button class="status-banner-dismiss" type="button" title="Dismiss">&times;</button>`;
  elements.statusBanner.className = `status-banner ${type}`;

  if (type !== "error") {
    statusDismissTimer = window.setTimeout(() => {
      statusDismissTimer = null;
      setStatus("", "info");
    }, 5000);
  }
}

function getInitials(name) {
  return String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || "")
    .join("");
}

function formatShortDate(value) {
  if (!value) {
    return "No games";
  }

  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(new Date(`${value}T12:00:00`));
}

function renderLevelBadges(levels, fallback) {
  const level = fallback || (levels && levels[levels.length - 1]) || "";
  if (!level) return "";
  const title =
    level === "NCAA"
      ? ' title="MLB Stats API only exposes partial NCAA data — stats shown may be incomplete."'
      : "";
  return `<span class="table-badge is-primary"${title}>${level}</span>`;
}

function renderSearchResults() {
  const hasResults = state.searchResults.length > 0;
  const showNoResults = !hasResults && state.searchPerformed;
  elements.searchResults.hidden = !hasResults && !showNoResults;

  if (showNoResults) {
    elements.searchResults.innerHTML =
      '<div class="search-no-results">No players found. Try pasting their MiLB player page URL or player ID.</div>';
    return;
  }

  if (!hasResults) {
    elements.searchResults.innerHTML = "";
    return;
  }

  elements.searchResults.innerHTML = state.searchResults
    .map(
      (player) => `
        <button class="search-result" type="button" data-player-id="${player.id}">
          <span class="search-result-copy">
            <span class="search-result-name">${player.fullName}</span>
            <span class="search-result-meta">${[player.primaryPosition, player.parentOrgName]
              .filter(Boolean)
              .join(" • ")} ${renderOwnedIndicator(player)}</span>
          </span>
        </button>
      `
    )
    .join("");

  for (const result of elements.searchResults.querySelectorAll(".search-result")) {
    result.addEventListener("click", () => {
      const player = state.searchResults.find(
        (item) => String(item.id) === result.dataset.playerId
      );
      if (player) {
        void addTrackedPlayer(player);
        clearSearch();
      }
    });
  }
}

function updateSearchHighlight() {
  const items = elements.searchResults.querySelectorAll(".search-result");
  items.forEach((item, index) => {
    item.classList.toggle("is-highlighted", index === state.searchHighlightIndex);
  });

  const highlighted = items[state.searchHighlightIndex];
  if (highlighted) {
    highlighted.scrollIntoView({ block: "nearest" });
  }
}

function renderSummaryMeta() {
  elements.updatedAt.textContent = state.updatedAt || "Waiting for data";
}

function renderSummaryTables() {
  const visible = state.summaries.filter((item) => {
    if (state.ownershipFilter === "owned" && !item.owned) return false;
    // "Not Owned" means available: hide players on your roster and on other teams in the league.
    if (state.ownershipFilter === "unowned" && (item.owned || item.ownedByOther)) return false;
    if (state.levelFilter === "mlb" && item.latestLevel !== "MLB") return false;
    if (state.levelFilter === "minors" && item.latestLevel === "MLB") return false;
    return true;
  });
  const hitters = visible.filter((item) => item.group !== "pitching");
  const pitchers = visible.filter((item) => item.group === "pitching");

  sortItems(hitters, state.hitterSort);
  sortItems(pitchers, state.pitcherSort);

  const hitterEmpty = state.loading
    ? '<tr><td colspan="22" class="loading-cell"><span class="spinner"></span>Loading stats&hellip;</td></tr>'
    : '<tr><td colspan="22" class="empty-table">No hitter data for this range.</td></tr>';
  const pitcherEmpty = state.loading
    ? '<tr><td colspan="20" class="loading-cell"><span class="spinner"></span>Loading stats&hellip;</td></tr>'
    : '<tr><td colspan="20" class="empty-table">No pitcher data for this range.</td></tr>';

  elements.hittersBody.innerHTML = hitters.map(renderHitterRow).join("") || hitterEmpty;
  elements.pitcherBody.innerHTML = pitchers.map(renderPitcherRow).join("") || pitcherEmpty;

  updateSortIndicators();
}

function sortItems(items, sortConfig) {
  const { column, direction } = sortConfig;
  const multiplier = direction === "asc" ? 1 : -1;

  items.sort((a, b) => {
    let valA = getSortValue(a, column);
    let valB = getSortValue(b, column);

    if (valA < valB) return -1 * multiplier;
    if (valA > valB) return 1 * multiplier;
    return 0;
  });
}

function getSortValue(item, column) {
  if (column === "fullName") return item.fullName.toLowerCase();
  if (column === "latestTeam") return item.latestTeam.toLowerCase();
  if (column === "age") return item.age || 0;
  if (column === "latestLevel") {
    const order = { MLB: 0, AAA: 1, AA: 2, "A+": 3, A: 4, ROK: 5, NCAA: 6 };
    return order[item.latestLevel] ?? 7;
  }
  if (column === "baGrade" || column === "mlbGrade") {
    const grade = column === "baGrade" ? item.baGrade : item.mlbGrade;
    const numeric = parseFloat(grade?.overall);
    return Number.isFinite(numeric) ? numeric : 0;
  }

  // Check in stats
  if (item.stats && column in item.stats) {
    const val = item.stats[column];
    return typeof val === "string" ? parseFloat(val) || 0 : val;
  }

  return 0;
}

function updateSortIndicators() {
  [
    { table: elements.hittersTable, sort: state.hitterSort },
    { table: elements.pitchersTable, sort: state.pitcherSort },
  ].forEach(({ table, sort }) => {
    if (!table || !sort) return;
    table.querySelectorAll("th[data-sort]").forEach((th) => {
      th.classList.toggle("sort-active", th.dataset.sort === sort.column);
      th.classList.toggle("sort-asc", th.dataset.sort === sort.column && sort.direction === "asc");
      th.classList.toggle("sort-desc", th.dataset.sort === sort.column && sort.direction === "desc");
    });
  });
}

function getMascotSuffix(fullName, teamName) {
  if (!fullName) return "";
  if (fullName === teamName) return "";
  const parts = fullName.split(" ");
  const mascot = parts[parts.length - 1];
  return ` (${mascot})`;
}

function renderStatusBadge(status, description) {
  if (!status) return "";
  const titleAttr = description ? ` title="${description}"` : "";
  return ` <span class="status-badge"${titleAttr}>${status}</span>`;
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/\n/g, "&#10;");
}

function renderProspectGradeCell(grade) {
  if (!grade?.overall) {
    return '<td class="prospect-grade-cell prospect-grade-empty">—</td>';
  }

  const details = Array.isArray(grade.details) ? grade.details : [];
  const detailLines = details
    .filter((detail) => detail?.label && detail?.value && detail.label !== "Overall")
    .map((detail) => `${detail.label}: ${detail.value}`);
  const heading = [
    grade.source || "Prospect",
    grade.rank ? `#${grade.rank}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const title = [heading, `Overall: ${grade.overall}`, ...detailLines].filter(Boolean).join("\n");

  return `<td class="prospect-grade-cell"><span class="prospect-grade" title="${escapeAttr(
    title
  )}">${escapeHtml(grade.overall)}</span></td>`;
}

function renderOwnedIndicator(item) {
  if (item.owned) {
    return `<span class="owned-indicator" title="Owned in Fantrax">★</span>`;
  }
  if (item.ownedByOther) {
    const label = String(item.ownedByOther).replace(/"/g, "&quot;");
    return `<span class="owned-by-other-badge" title="Owned by ${label}">Owned: ${label}</span>`;
  }
  return "";
}

function renderHitterRow(item) {
  const { stats } = item;
  const mutedClass = item.hasData ? "" : "muted-row";
  const levelBadges = renderLevelBadges(item.levels, item.latestLevel);
  const mlbClubSuffix = getMascotSuffix(item.mlbClubName, item.latestTeam);
  const teamDisplay = item.latestTeam + (mlbClubSuffix ? ` <span class="team-meta">${mlbClubSuffix}</span>` : "");

  return `
    <tr class="${mutedClass}">
      <td>
        <div class="player-cell">
          <button class="remove-player" type="button" data-player-id="${item.playerId}" title="Remove ${item.fullName}">&times;</button>
          ${renderOwnedIndicator(item)}
          <a class="player-link" href="https://www.milb.com/player/${item.nameSlug}" target="_blank" rel="noopener">${item.fullName}</a>
          <span class="player-meta">${item.primaryPosition || "BAT"}</span>${renderStatusBadge(item.rosterStatus, item.rosterStatusDescription)}
        </div>
      </td>
      <td>
        <div class="team-cell">${teamDisplay}</div>
      </td>
      <td><div class="badge-stack">${levelBadges}</div></td>
      <td>${item.age || "—"}</td>
      ${renderProspectGradeCell(item.baGrade)}
      ${renderProspectGradeCell(item.mlbGrade)}
      <td>${stats.games}</td>
      <td>${stats.plateAppearances}</td>
      <td>${stats.atBats}</td>
      <td>${stats.hits}</td>
      <td>${stats.doubles}</td>
      <td>${stats.triples}</td>
      <td>${stats.homeRuns}</td>
      <td>${stats.rbi}</td>
      <td>${stats.runs}</td>
      <td>${stats.walks}</td>
      <td>${stats.strikeOuts}</td>
      <td>${stats.stolenBases}</td>
      <td>${stats.avg}</td>
      <td>${stats.obp}</td>
      <td>${stats.slg}</td>
      <td>${stats.ops}</td>
    </tr>
  `;
}

function renderPitcherRow(item) {
  const { stats } = item;
  const mutedClass = item.hasData ? "" : "muted-row";
  const levelBadges = renderLevelBadges(item.levels, item.latestLevel);
  const mlbClubSuffix = getMascotSuffix(item.mlbClubName, item.latestTeam);
  const teamDisplay = item.latestTeam + (mlbClubSuffix ? ` <span class="team-meta">${mlbClubSuffix}</span>` : "");

  return `
    <tr class="${mutedClass}">
      <td>
        <div class="player-cell">
          <button class="remove-player" type="button" data-player-id="${item.playerId}" title="Remove ${item.fullName}">&times;</button>
          ${renderOwnedIndicator(item)}
          <a class="player-link" href="https://www.milb.com/player/${item.nameSlug}" target="_blank" rel="noopener">${item.fullName}</a>
          <span class="player-meta">${item.primaryPosition || "P"}</span>${renderStatusBadge(item.rosterStatus, item.rosterStatusDescription)}
        </div>
      </td>
      <td>
        <div class="team-cell">${teamDisplay}</div>
      </td>
      <td><div class="badge-stack">${levelBadges}</div></td>
      <td>${item.age || "—"}</td>
      ${renderProspectGradeCell(item.baGrade)}
      ${renderProspectGradeCell(item.mlbGrade)}
      <td>${stats.games}</td>
      <td>${stats.gamesStarted}</td>
      <td>${stats.inningsPitched}</td>
      <td>${stats.hits}</td>
      <td>${stats.runs}</td>
      <td>${stats.earnedRuns}</td>
      <td>${stats.walks}</td>
      <td>${stats.strikeOuts}</td>
      <td>${stats.homeRuns}</td>
      <td>${stats.wins}</td>
      <td>${stats.losses}</td>
      <td>${stats.saves}</td>
      <td>${stats.era}</td>
      <td>${stats.whip}</td>
    </tr>
  `;
}

function render() {
  state.currentPage = getPageFromHash();
  elements.periodSelect.value = state.period;
  elements.seasonSelect.value = state.season;
  elements.customStart.value = state.customStart;
  elements.customEnd.value = state.customEnd;
  const ownershipSelect = document.querySelector("#ownership-select");
  if (ownershipSelect) ownershipSelect.value = state.ownershipFilter;
  const levelSelect = document.querySelector("#level-select");
  if (levelSelect) levelSelect.value = state.levelFilter;

  const showCustom = state.period === "custom";
  elements.customStartField.hidden = !showCustom;
  elements.customEndField.hidden = !showCustom;

  renderSearchResults();
  renderSummaryMeta();
  renderSummaryTables();
  renderFinder();
  renderPageNavigation();

  elements.refreshButton.disabled = state.loading;
  elements.refreshButton.textContent = state.loading ? "Refreshing..." : "Refresh Stats";
}

async function loadFantraxTeams() {
  if (state.fantraxLoaded) return;
  state.fantraxLoaded = true;
  try {
    const payload = await fetchJson("/api/fantrax/my-teams");
    state.fantraxTeams = payload.teams || [];
    renderMyTeamPage();
  } catch (error) {
    state.fantraxError = error.message || "Could not load Fantrax team.";
    renderMyTeamPage();
  }

  // Load eligibility progress in the background — it's slower
  try {
    const progress = await fetchJson("/api/fantrax/eligibility-progress");
    state.fantraxEligibility = progress;
    renderMyTeamPage();
  } catch {
    // ignore — main team data is still usable
  }
}

function renderMyTeamPage() {
  const container = document.querySelector("#my-team-content");
  if (!container) return;

  if (state.fantraxError) {
    container.innerHTML = `<div class="status-banner error"><span>${state.fantraxError}</span></div>`;
    return;
  }

  if (!state.fantraxTeams) {
    container.innerHTML = '<div class="my-team-loading"><span class="spinner spinner-lg"></span><span>Loading your Fantrax team&hellip;</span></div>';
    return;
  }

  if (state.fantraxTeams.length === 0) {
    container.innerHTML =
      '<div class="card"><p>No Fantrax teams found. Check that FANTRAX_API_KEY and FANTRAX_TEAM_NAME are set correctly in .env.</p></div>';
    return;
  }

  const HITTER_SLOTS = ["C", "1B", "2B", "3B", "SS", "INF", "INF", "INF", "LF", "CF", "RF", "OF", "OF", "UT"];
  const PITCHER_SLOTS = ["SP", "SP", "SP", "SP", "SP", "RP", "RP", "RP", "RP", "P", "P"];
  const HITTER_COVERAGE_POS = ["C", "1B", "2B", "3B", "SS", "LF", "CF", "RF"];
  const PITCHER_COVERAGE_POS = ["SP", "RP"];
  const COVERAGE_STATUSES = ["ACTIVE", "RESERVE", "INJURED_RESERVE", "MINORS"];
  const isPitcher = (player) =>
    ["P", "SP", "RP"].includes(player.primaryPosition);

  const FANTRAX_STATUS_LABELS = {
    ACTIVE: "ACTIVE",
    RESERVE: "RESERVE",
    INJURED_RESERVE: "IR",
    MINORS: "MINORS",
  };
  const statusLabel = (status) => FANTRAX_STATUS_LABELS[status] || status || "";

  function parseEligible(player) {
    return (player.eligiblePositions || player.primaryPosition || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function buildCoverageGroups(players, positions, includeUtFallback) {
    const groups = {};
    const positionList = includeUtFallback ? [...positions, "UT"] : [...positions];
    for (const pos of positionList) {
      groups[pos] = [];
    }

    for (const player of players) {
      const eligible = parseEligible(player);
      let matchedAny = false;
      for (const pos of positions) {
        if (eligible.includes(pos)) {
          groups[pos].push(player);
          matchedAny = true;
        }
      }
      if (includeUtFallback && !matchedAny && eligible.includes("UT")) {
        groups.UT.push(player);
      }
    }

    const statusOrder = { ACTIVE: 0, RESERVE: 1, INJURED_RESERVE: 2, MINORS: 3 };
    for (const pos of positionList) {
      groups[pos].sort((a, b) => {
        const diff = (statusOrder[a.status] ?? 99) - (statusOrder[b.status] ?? 99);
        if (diff !== 0) return diff;
        return a.name.localeCompare(b.name);
      });
    }

    return { groups, positionList };
  }

  function renderCoverageTable(title, players, positions, includeUtFallback, extraColumn) {
    if (players.length === 0) return "";

    const { groups, positionList } = buildCoverageGroups(
      players,
      positions,
      includeUtFallback
    );

    const columns = positionList
      .map((pos) => {
        const playersAt = groups[pos];
        if (playersAt.length === 0) return "";
        const rows = playersAt
          .map(
            (player) => `
              <li>
                <span class="coverage-player-name">${player.name}</span>
                <span class="coverage-player-team">${player.team || "—"}</span>
                ${player.status === "MINORS" || player.status === "INJURED_RESERVE" ? `<span class="fantrax-status status-${player.status}">${statusLabel(player.status)}</span>` : ""}
              </li>`
          )
          .join("");
        return `
          <div class="coverage-col">
            <h3>${pos} <span class="coverage-col-count">${playersAt.length}</span></h3>
            <ul>${rows}</ul>
          </div>
        `;
      })
      .filter(Boolean)
      .join("");

    return `
      <article class="card">
        <div class="my-team-header">
          <h2>${title}</h2>
        </div>
        <div class="coverage-grid">${columns}${extraColumn || ""}</div>
      </article>
    `;
  }

  function assignSlots(activePlayers, slotTemplate) {
    const available = [...activePlayers];
    const slots = slotTemplate.map((slotName) => {
      const idx = available.findIndex((p) => p.rosterPosition === slotName);
      return {
        slotName,
        player: idx >= 0 ? available.splice(idx, 1)[0] : null,
      };
    });
    // Any active players whose slot didn't match (shouldn't normally happen)
    // get appended as extra rows using their own rosterPosition as the label.
    for (const player of available) {
      slots.push({ slotName: player.rosterPosition || "—", player });
    }
    return slots;
  }

  const renderPlayerCells = (player) => {
    if (!player) {
      return `<td class="empty-slot" colspan="4">—</td>`;
    }
    const raw = player.eligiblePositions || player.primaryPosition || "";
    const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    const nonUT = parts.filter((p) => p !== "UT");
    const eligible = (nonUT.length > 0 ? nonUT : parts).join(",");
    const contract = player.contract || "";
    return `
      <td>
        <strong>${player.name || player.fantraxId}</strong>
        ${eligible ? `<span class="eligible-pos">${eligible}</span>` : ""}
      </td>
      <td>${player.team || "—"}</td>
      <td class="contract-cell">${contract ? `<span class="contract-badge contract-${contract}">${contract}</span>` : "—"}</td>
      <td><span class="fantrax-status status-${player.status}">${statusLabel(player.status)}</span></td>
    `;
  };

  const renderSlotRow = (slotName, player) => `
    <tr>
      <td class="slot-cell">${slotName}</td>
      ${renderPlayerCells(player)}
    </tr>`;

  const renderGroupTable = (title, activePlayers, reserves, il, minors, slotTemplate) => {
    if (activePlayers.length + reserves.length + il.length + minors.length === 0) return "";

    const slots = assignSlots(activePlayers, slotTemplate);
    const activeRows = slots.map((s) => renderSlotRow(s.slotName, s.player)).join("");
    const reserveRows = reserves.map((p) => renderSlotRow("RES", p)).join("");
    const ilRows = il.map((p) => renderSlotRow("IL", p)).join("");
    const minorsRows = minors.map((p) => renderSlotRow("MIN", p)).join("");

    return `
      <article class="card table-card">
        <div class="my-team-header">
          <h2>${title}</h2>
          <span class="my-team-league">${activePlayers.length + reserves.length + il.length + minors.length} players</span>
        </div>
        <div class="table-wrap">
          <table class="my-team-table">
            <thead>
              <tr>
                <th>Slot</th>
                <th>Player</th>
                <th>Team</th>
                <th>Contract</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>${activeRows}${reserveRows}${ilRows}${minorsRows}</tbody>
          </table>
        </div>
      </article>
    `;
  };

  const statusLabels = {
    ACTIVE: "Active",
    RESERVE: "Reserve",
    INJURED_RESERVE: "IR",
    MINORS: "Minors",
  };
  const statusOrder = { ACTIVE: 0, RESERVE: 1, INJURED_RESERVE: 2, MINORS: 3 };
  const byName = (a, b) => a.name.localeCompare(b.name);

  const renderEligibilityColumn = (teamId, forPitchers) => {
    // While the (slower) eligibility call is still in flight, reserve the column with a
    // placeholder so it doesn't pop in and shift the layout once the data arrives.
    if (!state.fantraxEligibility) {
      return `
        <div class="coverage-col eligibility-col is-loading">
          <h3>Nearing Eligibility</h3>
          <div class="eligibility-loading"><span class="spinner"></span><span>Checking…</span></div>
        </div>
      `;
    }
    const team = (state.fantraxEligibility.teams || []).find((t) => t.teamId === teamId);
    if (!team) return "";

    const filtered = team.players.filter((p) => {
      const isPitcherProgress = p.progress.some((pr) => pr.position === "SP" || pr.position === "RP");
      return forPitchers ? isPitcherProgress : !isPitcherProgress;
    });
    if (filtered.length === 0) return "";

    const isQualified = (player) => player.progress.some((pr) => pr.qualified);

    const rows = filtered
      .sort((a, b) => {
        // Qualified (just hit threshold) first
        const aQual = isQualified(a) ? 0 : 1;
        const bQual = isQualified(b) ? 0 : 1;
        if (aQual !== bQual) return aQual - bQual;
        // Then non-minors before minors
        const aMinors = a.status === "MINORS" ? 1 : 0;
        const bMinors = b.status === "MINORS" ? 1 : 0;
        if (aMinors !== bMinors) return aMinors - bMinors;
        // Then by remaining (closest first)
        return a.progress[0].remaining - b.progress[0].remaining;
      })
      .map((p) => {
        const chips = p.progress
          .map((pr) => {
            if (pr.qualified) {
              return `<span class="eligibility-chip is-qualified" title="Qualified — waiting for Fantrax to update eligibility">${pr.position} ✓</span>`;
            }
            return `<span class="eligibility-chip">${pr.position} ${pr.current}/${pr.needed}</span>`;
          })
          .join(" ");
        const badge =
          p.status === "MINORS" || p.status === "INJURED_RESERVE"
            ? `<span class="fantrax-status status-${p.status}">${statusLabel(p.status)}</span>`
            : "";
        return `
          <li>
            <span class="coverage-player-name">${p.name}</span>
            <span class="coverage-player-team">${p.team || "—"}</span>
            ${badge}
            ${chips}
          </li>`;
      })
      .join("");

    return `
      <div class="coverage-col eligibility-col">
        <h3>Nearing Eligibility <span class="coverage-col-count">${filtered.length}</span></h3>
        <ul>${rows}</ul>
      </div>
    `;
  };

  container.innerHTML = state.fantraxTeams
    .map((team) => {
      const hitters = team.players.filter((p) => !isPitcher(p));
      const pitchers = team.players.filter(isPitcher);

      const splitByStatus = (players) => ({
        active: players.filter((p) => p.status === "ACTIVE"),
        reserve: players.filter((p) => p.status === "RESERVE").sort(byName),
        il: players.filter((p) => p.status === "INJURED_RESERVE").sort(byName),
        minors: players.filter((p) => p.status === "MINORS").sort(byName),
      });

      const h = splitByStatus(hitters);
      const p = splitByStatus(pitchers);

      const counts = team.players.reduce((acc, pl) => {
        acc[pl.status] = (acc[pl.status] || 0) + 1;
        return acc;
      }, {});

      const countPills = Object.keys(statusOrder)
        .filter((key) => counts[key])
        .map(
          (key) =>
            `<span class="fantrax-status status-${key}">${statusLabels[key]}: ${counts[key]}</span>`
        )
        .join("");

      const contractOrder = ["0", "1", "2", "C"];
      const contractCounts = team.players.reduce((acc, pl) => {
        const c = pl.contract;
        if (c) acc[c] = (acc[c] || 0) + 1;
        return acc;
      }, {});
      const contractPills = contractOrder
        .filter((key) => contractCounts[key])
        .map(
          (key) =>
            `<span class="contract-badge contract-${key}">${key}: ${contractCounts[key]}</span>`
        )
        .join("");

      return `
        <article class="card">
          <div class="my-team-header">
            <div class="my-team-title">
              <h2>${team.teamName}</h2>
              <span class="my-team-league">${team.leagueName}</span>
            </div>
            <div class="my-team-counts">
              <span class="my-team-total">${team.players.length} players</span>
              ${countPills}
              ${contractPills ? `<div class="my-team-contracts">${contractPills}</div>` : ""}
            </div>
          </div>
        </article>
        ${renderCoverageTable(
          "Hitter Coverage",
          hitters,
          HITTER_COVERAGE_POS,
          true,
          renderEligibilityColumn(team.teamId, false)
        )}
        ${renderCoverageTable(
          "Pitcher Coverage",
          pitchers,
          PITCHER_COVERAGE_POS,
          false,
          renderEligibilityColumn(team.teamId, true)
        )}
        <div class="my-team-lineup-grid">
          ${renderGroupTable("Hitters", h.active, h.reserve, h.il, h.minors, HITTER_SLOTS)}
          ${renderGroupTable("Pitchers", p.active, p.reserve, p.il, p.minors, PITCHER_SLOTS)}
        </div>
      `;
    })
    .join("");
}

function renderPageNavigation() {
  for (const pageView of elements.pageViews) {
    const isActive = pageView.dataset.pageView === state.currentPage;
    pageView.hidden = !isActive;
  }

  for (const pageLink of elements.pageLinks) {
    const isActive = pageLink.dataset.pageLink === state.currentPage;
    pageLink.classList.toggle("active", isActive);
    pageLink.setAttribute("aria-current", isActive ? "page" : "false");
  }
}

function showConfirm(message, options = {}) {
  return new Promise((resolve) => {
    const overlay = document.querySelector("#confirm-modal");
    const messageEl = document.querySelector("#confirm-message");
    const okBtn = document.querySelector("#confirm-ok");
    const cancelBtn = document.querySelector("#confirm-cancel");

    const okLabel = options.okLabel || "Remove";
    const okVariant = options.okVariant || "danger-button";
    okBtn.textContent = okLabel;
    okBtn.className = okVariant;

    messageEl.textContent = message;
    overlay.hidden = false;
    okBtn.focus();

    function cleanup(result) {
      overlay.hidden = true;
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      overlay.removeEventListener("click", onOverlay);
      document.removeEventListener("keydown", onKey);
      resolve(result);
    }

    function onOk() { cleanup(true); }
    function onCancel() { cleanup(false); }
    function onOverlay(e) { if (e.target === overlay) cleanup(false); }
    function onKey(e) {
      if (e.key === "Escape") { e.preventDefault(); cleanup(false); }
    }

    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
    overlay.addEventListener("click", onOverlay);
    document.addEventListener("keydown", onKey);
  });
}

function showBaAccessError(message = "") {
  if (!elements.baAccessError) return;

  elements.baAccessError.textContent = message;
  elements.baAccessError.hidden = !message;
}

function closeBaAccessModal() {
  if (!elements.baAccessModal) return;

  elements.baAccessModal.hidden = true;
  showBaAccessError("");
}

async function openBaAccessModal() {
  if (!elements.baAccessModal) return;

  showBaAccessError("");
  elements.baAccessModal.hidden = false;
  if (elements.baAccessCookie) elements.baAccessCookie.value = "";

  let savedUserAgent = "";
  try {
    const session = await fetchJson("/api/baseball-america/session");
    savedUserAgent = session.userAgent || "";
  } catch {
    // The modal can still save credentials even if status hydration fails.
  }

  if (elements.baAccessUserAgent) {
    elements.baAccessUserAgent.value = navigator.userAgent || savedUserAgent || "";
  }

  elements.baAccessCookie?.focus();
}

async function saveBaAccess() {
  const cookie = elements.baAccessCookie?.value || "";
  const userAgent = elements.baAccessUserAgent?.value || navigator.userAgent || "";

  elements.baAccessSave.disabled = true;
  elements.baAccessSave.textContent = "Saving...";
  showBaAccessError("");

  try {
    await fetchJson("/api/baseball-america/session", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ cookie, userAgent }),
    });

    if (state.currentPage === "home") {
      elements.baAccessSave.textContent = "Refreshing...";
      const refreshed = await Promise.all([
        loadAvailabilitySection("top100", { forceRefresh: true }),
        loadAvailabilitySection("draft", { forceRefresh: true }),
      ]);
      const authError = refreshed.map((data) => data?.ba).find((source) => source?.needsAuth);
      if (authError) {
        showBaAccessError(
          `${authError.error || "Baseball America still rejected the request."} Confirm the Cookie header and User-Agent came from the same logged-in browser tab.`
        );
        return;
      }
    } else if (state.currentPage === "watchlist") {
      elements.baAccessSave.textContent = "Refreshing...";
      await refreshSummaries();
    }

    if (elements.baAccessCookie) elements.baAccessCookie.value = "";
    closeBaAccessModal();
    setStatus("Baseball America access updated.", "info");
  } catch (error) {
    showBaAccessError(error.message || "Could not save Baseball America access.");
  } finally {
    elements.baAccessSave.disabled = false;
    elements.baAccessSave.textContent = "Save & Refresh";
  }
}

function clearSearch() {
  state.searchQuery = "";
  state.searchResults = [];
  state.searchPerformed = false;
  state.searchHighlightIndex = -1;
  elements.playerSearch.value = "";
  renderSearchResults();
}

async function searchPlayers(query) {
  state.searchQuery = query;

  if (query.trim().length < 2 && !/^\d+$/.test(query.trim()) && !query.includes("/player/")) {
    state.searchResults = [];
    state.searchPerformed = false;
    state.searchHighlightIndex = -1;
    renderSearchResults();
    return;
  }

  try {
    const payload = await fetchJson(`/api/players/search?q=${encodeURIComponent(query)}`);

    if (query !== state.searchQuery) {
      return;
    }

    state.searchResults = payload.items || [];
    state.searchPerformed = true;
    state.searchHighlightIndex = -1;
    renderSearchResults();
  } catch (error) {
    setStatus(error.message || "Player search failed.", "error");
  }
}

async function addTrackedPlayer(player) {
  const exists = state.trackedPlayers.some((item) => item.id === player.id);
  if (exists) {
    setStatus(`${player.fullName} is already in your watchlist.`, "info");
    return;
  }

  state.trackedPlayers = [...state.trackedPlayers, player];
  render();

  try {
    await persistStateWithFeedback();
  } catch {
    return;
  }

  await refreshSummaries();
}

async function removePlayer(playerId) {
  state.trackedPlayers = state.trackedPlayers.filter((player) => player.id !== playerId);
  render();

  try {
    await persistStateWithFeedback();
  } catch {
    return;
  }

  await refreshSummaries();
}

function formatUpdatedAt(value) {
  if (!value) {
    return "";
  }

  const date = new Date(value);
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

async function refreshSummaries() {
  if (state.trackedPlayers.length === 0) {
    state.summaries = [];
    state.rangeLabel = "Waiting for players";
    state.updatedAt = "";
    setStatus("", "info");
    render();
    return;
  }

  if (state.period === "custom" && (!state.customStart || !state.customEnd)) {
    state.summaries = [];
    state.rangeLabel = "Custom Range";
    state.updatedAt = "";
    setStatus("Choose both a start date and end date for a custom range.", "info");
    render();
    return;
  }

  state.loading = true;
  setStatus("", "info");
  render();

  try {
    const params = new URLSearchParams({
      playerIds: state.trackedPlayers.map((player) => player.id).join(","),
      season: state.season,
      period: state.period,
    });

    if (state.period === "custom") {
      params.set("startDate", state.customStart);
      params.set("endDate", state.customEnd);
    }

    const payload = await fetchJson(`/api/players/summaries?${params.toString()}`);

    const summaryOrder = new Map(
      state.trackedPlayers.map((player, index) => [String(player.id), index])
    );

    state.summaries = (payload.items || []).sort(
      (left, right) =>
        (summaryOrder.get(String(left.playerId)) ?? 999) -
        (summaryOrder.get(String(right.playerId)) ?? 999)
    );
    state.rangeLabel = payload.range?.label || "Season To Date";
    state.updatedAt = formatUpdatedAt(payload.generatedAt);

    const missingCount = Array.isArray(payload.missingIds) ? payload.missingIds.length : 0;
    if (missingCount > 0) {
      setStatus(
        `${missingCount} player${missingCount === 1 ? "" : "s"} couldn't be loaded — try Refresh again.`,
        "info"
      );
    }
  } catch (error) {
    state.summaries = [];
    setStatus(error.message || "Could not load stat summaries.", "error");
  } finally {
    state.loading = false;
    render();
  }
}

function toggleTheme() {
  const modes = ["system", "light", "dark"];
  const currentIndex = modes.indexOf(state.theme);
  const nextIndex = (currentIndex + 1) % modes.length;
  state.theme = modes[nextIndex];
  window.localStorage.setItem("theme", state.theme);
  applyTheme();
}

const THEME_CONFIG = {
  system: { label: "System", icon: "◐" },
  light: { label: "Light", icon: "☀" },
  dark: { label: "Dark", icon: "☾" },
};

function applyTheme() {
  if (state.theme === "system") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = state.theme;
  }

  const config = THEME_CONFIG[state.theme] || THEME_CONFIG.system;
  const iconEl = document.querySelector(".theme-icon");
  const labelEl = document.querySelector("#theme-label");
  if (iconEl) iconEl.textContent = config.icon;
  if (labelEl) labelEl.textContent = config.label;
}

function bindEvents() {
  window.addEventListener("hashchange", () => {
    render();
    if (state.currentPage === "my-team") void loadFantraxTeams();
    if (state.currentPage === "home") {
      void loadTop100Availability();
      void loadDraftAvailability();
    }
  });

  elements.themeToggle.addEventListener("click", () => {
    toggleTheme();
  });

  elements.playerSearch.addEventListener("input", (event) => {
    const query = event.target.value;
    window.clearTimeout(searchDebounceTimer);
    searchDebounceTimer = window.setTimeout(() => searchPlayers(query), 250);
  });

  elements.playerSearch.addEventListener("keydown", (event) => {
    const resultCount = state.searchResults.length;

    if (event.key === "ArrowDown" && resultCount > 0) {
      event.preventDefault();
      state.searchHighlightIndex = (state.searchHighlightIndex + 1) % resultCount;
      updateSearchHighlight();
      return;
    }

    if (event.key === "ArrowUp" && resultCount > 0) {
      event.preventDefault();
      state.searchHighlightIndex =
        state.searchHighlightIndex <= 0 ? resultCount - 1 : state.searchHighlightIndex - 1;
      updateSearchHighlight();
      return;
    }

    if (event.key === "Enter" && resultCount > 0) {
      event.preventDefault();
      const index = state.searchHighlightIndex >= 0 ? state.searchHighlightIndex : 0;
      const player = state.searchResults[index];
      if (player) {
        void addTrackedPlayer(player);
        clearSearch();
      }
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      state.searchResults = [];
      state.searchPerformed = false;
      state.searchHighlightIndex = -1;
      renderSearchResults();
      elements.playerSearch.focus();
      return;
    }
  });

  document.addEventListener("click", (event) => {
    const clickedInsideSearch =
      elements.playerSearch.contains(event.target) || elements.searchResults.contains(event.target);

    if (!clickedInsideSearch) {
      state.searchResults = [];
      renderSearchResults();
    }
  });

  elements.periodSelect.addEventListener("change", async (event) => {
    state.period = event.target.value;
    render();

    try {
      await persistStateWithFeedback();
    } catch {
      return;
    }

    if (state.period === "custom" && (!state.customStart || !state.customEnd)) {
      setStatus("Choose both a start date and end date for a custom range.", "info");
      return;
    }

    await refreshSummaries();
  });

  elements.seasonSelect.addEventListener("change", async (event) => {
    state.season = event.target.value;
    try {
      await persistStateWithFeedback();
    } catch {
      return;
    }

    await refreshSummaries();
  });

  elements.customStart.addEventListener("change", async (event) => {
    state.customStart = event.target.value;

    try {
      await persistStateWithFeedback();
    } catch {
      return;
    }

    if (state.period === "custom" && state.customStart && state.customEnd) {
      await refreshSummaries();
    }
  });

  elements.customEnd.addEventListener("change", async (event) => {
    state.customEnd = event.target.value;

    try {
      await persistStateWithFeedback();
    } catch {
      return;
    }

    if (state.period === "custom" && state.customStart && state.customEnd) {
      await refreshSummaries();
    }
  });

  elements.refreshButton.addEventListener("click", () => {
    void refreshSummaries();
  });

  const importBtn = document.querySelector("#import-fantrax");
  if (importBtn) {
    importBtn.addEventListener("click", async () => {
      const confirmed = await showConfirm(
        "Import your Fantrax roster into the watchlist? This may take a moment.",
        { okLabel: "Import", okVariant: "primary-button" }
      );
      if (!confirmed) return;

      importBtn.disabled = true;
      const originalText = importBtn.textContent;
      importBtn.textContent = "Importing...";
      setStatus("", "info");

      try {
        const result = await fetchJson("/api/fantrax/import", { method: "POST" });
        applySavedState(result.state);
        render();
        const msg =
          `Imported ${result.imported} new player(s) from Fantrax. ` +
          `${result.alreadyInWatchlist} were already in your watchlist` +
          (result.unresolved > 0 ? `, ${result.unresolved} could not be matched.` : ".");
        setStatus(msg, "info");
        await refreshSummaries();
      } catch (error) {
        setStatus(error.message || "Fantrax import failed.", "error");
      }

      importBtn.disabled = false;
      importBtn.textContent = originalText;
    });
  }

  const ownershipSelect = document.querySelector("#ownership-select");
  if (ownershipSelect) {
    ownershipSelect.value = state.ownershipFilter;
    ownershipSelect.addEventListener("change", async (event) => {
      state.ownershipFilter = event.target.value;
      renderSummaryTables();
      try {
        await persistStateWithFeedback();
      } catch {
        // ignore
      }
    });
  }

  const levelSelect = document.querySelector("#level-select");
  if (levelSelect) {
    levelSelect.value = state.levelFilter;
    levelSelect.addEventListener("change", async (event) => {
      state.levelFilter = event.target.value;
      renderSummaryTables();
      try {
        await persistStateWithFeedback();
      } catch {
        // ignore
      }
    });
  }

  document.addEventListener("click", (event) => {
    const toggle = event.target.closest(".table-toggle");
    if (toggle) toggle.classList.toggle("is-collapsed");
  });


  document.addEventListener("click", async (event) => {
    const btn = event.target.closest(".remove-player");
    if (!btn) return;
    const playerId = Number(btn.dataset.playerId);
    const playerName = btn.title.replace("Remove ", "");
    if (playerId && (await showConfirm(`Remove ${playerName} from your watchlist?`))) {
      void removePlayer(playerId);
    }
  });

  document.addEventListener("click", (event) => {
    if (event.target.closest(".status-banner-dismiss")) {
      setStatus("", "info");
    }
  });

  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-ba-access-open]")) {
      void openBaAccessModal();
    }
  });

  if (elements.baAccessCancel) {
    elements.baAccessCancel.addEventListener("click", closeBaAccessModal);
  }

  if (elements.baAccessModal) {
    elements.baAccessModal.addEventListener("click", (event) => {
      if (event.target === elements.baAccessModal) closeBaAccessModal();
    });
  }

  if (elements.baAccessForm) {
    elements.baAccessForm.addEventListener("submit", (event) => {
      event.preventDefault();
      void saveBaAccess();
    });
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && elements.baAccessModal && !elements.baAccessModal.hidden) {
      event.preventDefault();
      closeBaAccessModal();
    }
  });

  [
    { table: elements.hittersTable, sortKey: "hitterSort" },
    { table: elements.pitchersTable, sortKey: "pitcherSort" },
  ].forEach(({ table, sortKey }) => {
    if (!table) return;
    table.querySelector("thead").addEventListener("click", (event) => {
      const th = event.target.closest("th[data-sort]");
      if (!th) return;

      const column = th.dataset.sort;
      if (state[sortKey].column === column) {
        state[sortKey].direction = state[sortKey].direction === "asc" ? "desc" : "asc";
      } else {
        state[sortKey].column = column;
        state[sortKey].direction = "desc";
      }

      renderSummaryTables();
    });
  });
}

// Per-club Top Prospects pages from two sources, shown side by side:
//  - ba:  https://www.baseballamerica.com/teams/{ba}/prospects/  (subscription)
//         The numeric prefix is BA's stable internal team ID (NOT a year), so the URL
//         never needs a seasonal bump. BA blocks bots, so slugs can't be auto-derived —
//         they were pulled by running the extractor in DevTools on /teams.
//  - mlb: https://www.mlb.com/milb/prospects/{mlb}/  (free)
//         MLB.com's slug is just the club's URL nickname. All 30 verified live.
const PROSPECT_DIVISIONS = [
  { name: "AL East", teams: [
    { name: "Orioles", ba: "2003-baltimore-orioles", mlb: "orioles" },
    { name: "Red Sox", ba: "2004-boston-red-sox", mlb: "redsox" },
    { name: "Yankees", ba: "2029-new-york-yankees", mlb: "yankees" },
    { name: "Rays", ba: "2021-tampa-bay-rays", mlb: "rays" },
    { name: "Blue Jays", ba: "2023-toronto-blue-jays", mlb: "bluejays" },
  ] },
  { name: "AL Central", teams: [
    { name: "White Sox", ba: "2027-chicago-white-sox", mlb: "whitesox" },
    { name: "Guardians", ba: "2007-cleveland-guardians", mlb: "guardians" },
    { name: "Tigers", ba: "2009-detroit-tigers", mlb: "tigers" },
    { name: "Royals", ba: "2011-kansas-city-royals", mlb: "royals" },
    { name: "Twins", ba: "2024-minnesota-twins", mlb: "twins" },
  ] },
  { name: "AL West", teams: [
    { name: "Astros", ba: "2010-houston-astros", mlb: "astros" },
    { name: "Angels", ba: "2001-los-angeles-angels", mlb: "angels" },
    { name: "Athletics", ba: "2015-athletics", mlb: "athletics" },
    { name: "Mariners", ba: "2018-seattle-mariners", mlb: "mariners" },
    { name: "Rangers", ba: "2022-texas-rangers", mlb: "rangers" },
  ] },
  { name: "NL East", teams: [
    { name: "Braves", ba: "2026-atlanta-braves", mlb: "braves" },
    { name: "Marlins", ba: "2028-miami-marlins", mlb: "marlins" },
    { name: "Mets", ba: "2014-new-york-mets", mlb: "mets" },
    { name: "Phillies", ba: "2025-philadelphia-phillies", mlb: "phillies" },
    { name: "Nationals", ba: "2013-washington-nationals", mlb: "nationals" },
  ] },
  { name: "NL Central", teams: [
    { name: "Cubs", ba: "2005-chicago-cubs", mlb: "cubs" },
    { name: "Reds", ba: "2006-cincinnati-reds", mlb: "reds" },
    { name: "Brewers", ba: "2030-milwaukee-brewers", mlb: "brewers" },
    { name: "Pirates", ba: "2016-pittsburgh-pirates", mlb: "pirates" },
    { name: "Cardinals", ba: "2020-st-louis-cardinals", mlb: "cardinals" },
  ] },
  { name: "NL West", teams: [
    { name: "Diamondbacks", ba: "2002-arizona-diamondbacks", mlb: "dbacks" },
    { name: "Rockies", ba: "2008-colorado-rockies", mlb: "rockies" },
    { name: "Dodgers", ba: "2012-los-angeles-dodgers", mlb: "dodgers" },
    { name: "Padres", ba: "2017-san-diego-padres", mlb: "padres" },
    { name: "Giants", ba: "2019-san-francisco-giants", mlb: "giants" },
  ] },
];

function renderProspectLinks() {
  const grid = document.querySelector("#prospects-grid");
  if (!grid) return;

  grid.innerHTML = PROSPECT_DIVISIONS.map((division) => {
    const teams = division.teams
      .map((team) => {
        const baHref = `https://www.baseballamerica.com/teams/${team.ba}/prospects/`;
        const mlbHref = `https://www.mlb.com/milb/prospects/${team.mlb}/`;
        return `
          <div class="prospect-team">
            <span class="prospect-team-name">${team.name}</span>
            <span class="prospect-team-sources">
              <a class="prospect-source-link" href="${baHref}" target="_blank" rel="noopener noreferrer">BA</a>
              <a class="prospect-source-link" href="${mlbHref}" target="_blank" rel="noopener noreferrer">MLB</a>
            </span>
          </div>`;
      })
      .join("");
    return `
      <div class="prospect-division">
        <h3 class="prospect-division-title">${division.name}</h3>
        <div class="prospect-team-list">${teams}</div>
      </div>`;
  }).join("");
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Two availability sections share all rendering/loading logic; only the endpoint,
// state slot, container, source links, and loading label differ.
const AVAILABILITY_SECTIONS = {
  top100: {
    stateKey: "top100",
    endpoint: "/api/prospects/top100-availability",
    containerId: "#top100-availability",
    loadingLabel: "Checking the Top 100",
    sources: [
      { key: "ba", label: "Baseball America", url: "https://www.baseballamerica.com/rankings/2026-top-100-prospects/" },
      { key: "mlb", label: "MLB.com", url: "https://www.mlb.com/milb/prospects/top100/" },
    ],
  },
  draft: {
    stateKey: "draft",
    endpoint: "/api/prospects/draft-availability",
    containerId: "#draft-availability",
    loadingLabel: "Checking the draft lists",
    preferSchool: true,
    sources: [
      { key: "ba", label: "Baseball America", url: "https://www.baseballamerica.com/rankings/2026-top-mlb-draft-prospects/" },
      { key: "mlb", label: "MLB.com", url: "https://www.mlb.com/milb/prospects/draft/" },
    ],
  },
};

async function loadAvailabilitySection(name, options = {}) {
  const config = AVAILABILITY_SECTIONS[name];
  const loadedKey = `${config.stateKey}Loaded`;
  const forceRefresh = Boolean(options.forceRefresh);
  if (state[loadedKey] && !forceRefresh) return;
  state[loadedKey] = true;
  if (forceRefresh) {
    state[config.stateKey] = null;
  }

  renderAvailabilitySection(name); // ensure spinner is showing
  try {
    const endpoint = forceRefresh ? `${config.endpoint}?refresh=1` : config.endpoint;
    state[config.stateKey] = await fetchJson(endpoint);
  } catch (error) {
    state[config.stateKey] = { status: "error", error: error.message || "Could not load the list." };
  }
  renderAvailabilitySection(name);
  return state[config.stateKey];
}

const loadTop100Availability = () => loadAvailabilitySection("top100");
const loadDraftAvailability = () => loadAvailabilitySection("draft");

function renderBaAccessButton() {
  return '<button class="inline-action-button" type="button" data-ba-access-open>Update BA Access</button>';
}

function renderBaAuthPrompt(source) {
  if (!source?.needsAuth) return "";
  return `<div class="top100-actions">${renderBaAccessButton()}</div>`;
}

function renderSourceColumn(source, { preferSchool = false } = {}) {
  if (!source) {
    return '<div class="status-banner info"><span>No data.</span></div>';
  }

  // No saved list yet (e.g. BA cookie missing/expired with no prior snapshot).
  if (source.status === "no-snapshot" || !source.total) {
    return `<div class="status-banner info top100-source-status"><span>${escapeHtml(
      source.error || "No list available yet."
    )}</span>${renderBaAuthPrompt(source)}</div>`;
  }

  const available = Array.isArray(source.available) ? source.available : [];
  const multiLeague = available.some((p) => (p.availableIn || []).length > 1);

  const staleNote =
    source.status === "stale" && source.error
      ? `<p class="top100-note">Last saved list${
          source.snapshotDate ? ` (${formatSnapshotDate(source.snapshotDate)})` : ""
        }. ${escapeHtml(source.error)}</p>${renderBaAuthPrompt(source)}`
      : "";

  if (available.length === 0) {
    return `${staleNote}<div class="status-banner info"><span>None available right now. 😔</span></div>`;
  }

  const rows = available
    .map((player) => {
      // Draft prospects: show their school (amateurs have no pro org); otherwise the org.
      const location = preferSchool ? player.school || player.org : player.org;
      const meta = [player.position, location].filter(Boolean).map(escapeHtml).join(" · ");
      const leagues = multiLeague
        ? `<span class="top100-leagues">${player.availableIn
            .map((l) => `<span class="top100-league-chip">${escapeHtml(l.leagueName)}</span>`)
            .join("")}</span>`
        : "";
      return `
        <li class="top100-row">
          <span class="top100-rank">${player.rank}</span>
          <span class="top100-name">${escapeHtml(player.name)}</span>
          ${meta ? `<span class="top100-meta">${meta}</span>` : ""}
          ${leagues}
        </li>`;
    })
    .join("");

  return `
    ${staleNote}
    <p class="top100-summary">${available.length} of ${source.total} available</p>
    <ol class="top100-list">${rows}</ol>`;
}

function renderAvailabilitySection(name) {
  const config = AVAILABILITY_SECTIONS[name];
  const container = document.querySelector(config.containerId);
  if (!container) return;

  const data = state[config.stateKey];
  if (!data) {
    container.innerHTML = `<div class="top100-loading"><span class="spinner"></span><span>${config.loadingLabel}&hellip;</span></div>`;
    return;
  }

  // Whole-request failure.
  if (data.status === "error") {
    container.innerHTML = `<div class="status-banner info"><span>${escapeHtml(
      data.error || "Couldn't load the list."
    )}</span></div>`;
    return;
  }

  if (data.ba?.needsAuth && !state.baAuthPrompted) {
    state.baAuthPrompted = true;
    window.setTimeout(() => {
      void openBaAccessModal();
    }, 0);
  }

  // No Fantrax configured — nothing to cross-reference against either list.
  if (!data.fantrax) {
    container.innerHTML =
      '<div class="status-banner info"><span>Connect Fantrax (set FANTRAX_API_KEY in .env) to see which prospects are available in your leagues.</span></div>';
    return;
  }

  const columns = config.sources
    .map((src) => {
      const updated = data[src.key]?.listUpdated;
      const updatedNote = updated
        ? `<span class="top100-updated">Updated ${formatSnapshotDate(updated)}</span>`
        : "";
      const accessButton = src.key === "ba" ? renderBaAccessButton() : "";
      return `
      <div class="top100-column">
        <h3 class="top100-source">
          <a href="${src.url}" target="_blank" rel="noopener noreferrer">${src.label}</a>
          ${updatedNote}
          ${accessButton}
        </h3>
        ${renderSourceColumn(data[src.key], { preferSchool: config.preferSchool })}
      </div>`;
    })
    .join("");

  container.innerHTML = `<div class="top100-columns">${columns}</div>`;
}

const renderTop100Availability = () => renderAvailabilitySection("top100");

function formatSnapshotDate(iso) {
  try {
    // Anchor date-only strings (yyyy-mm-dd) to midday so they don't shift a day by timezone.
    const value = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00` : iso;
    return new Date(value).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// Find Players report
// ---------------------------------------------------------------------------

const FINDER_SOURCE_LABELS = { ba: "BA", mlb: "MLB" };
const FINDER_POSITION_LABELS = {
  HIT: "hitters",
  PIT: "pitchers",
  OF: "outfielders",
  RHP: "RHP",
  LHP: "LHP",
};
const LEVEL_SORT_ORDER = { MLB: 0, AAA: 1, AA: 2, "A+": 3, A: 4, ROK: 5, NCAA: 6 };
const OWNERSHIP_SORT_ORDER = { available: 0, mine: 1, other: 2, unknown: 3 };

function isTrackedPlayer(playerId) {
  return state.trackedPlayers.some((player) => player.id === playerId);
}

function finderCriteriaEqual(a, b) {
  return (
    a?.source === b?.source &&
    a?.position === b?.position &&
    Number(a?.minGrade) === Number(b?.minGrade) &&
    Boolean(a?.includeOwned) === Boolean(b?.includeOwned)
  );
}

function readFinderForm() {
  return normalizeFinderCriteria({
    source: elements.finderSource.value,
    position: elements.finderPosition.value,
    minGrade: elements.finderMinGrade.value,
    includeOwned: elements.finderIncludeOwned.checked,
  });
}

function syncFinderForm() {
  const criteria = state.finderCriteria;
  elements.finderSource.value = criteria.source;
  elements.finderPosition.value = criteria.position;
  elements.finderMinGrade.value = String(criteria.minGrade);
  elements.finderIncludeOwned.checked = criteria.includeOwned;
}

function getFinderSortValue(row, column) {
  const grade = (value) => {
    const numeric = parseFloat(value?.overall);
    return Number.isFinite(numeric) ? numeric : -1;
  };
  switch (column) {
    case "name":
      return row.name.toLowerCase();
    case "team":
      return `${row.org} ${row.team}`.toLowerCase();
    case "level":
      return LEVEL_SORT_ORDER[row.level] ?? 7;
    case "age":
      return row.age ?? 99;
    case "grade":
      return grade(row.grade);
    case "otherGrade":
      return grade(row.otherGrade);
    case "ownership":
      return OWNERSHIP_SORT_ORDER[row.ownership] ?? 9;
    default:
      return 0;
  }
}

function sortFinderRows(rows) {
  const { column, direction } = state.finderSort;
  const multiplier = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const left = getFinderSortValue(a, column);
    const right = getFinderSortValue(b, column);
    if (left < right) return -1 * multiplier;
    if (left > right) return 1 * multiplier;
    return (a.rank || 99) - (b.rank || 99);
  });
}

function renderFinderDetails(grade) {
  const details = (Array.isArray(grade?.details) ? grade.details : []).filter(
    (detail) => detail?.label && detail?.value && !["Overall", "BA Grade"].includes(detail.label)
  );
  if (details.length === 0) return '<span class="finder-muted">—</span>';
  return `<div class="finder-details">${details
    .map(
      (detail) =>
        `<span class="finder-detail"><span class="finder-detail-label">${escapeHtml(
          detail.label
        )}</span> ${escapeHtml(detail.value)}</span>`
    )
    .join("")}</div>`;
}

function renderFinderOwnership(row) {
  if (row.ownership === "available") return '<span class="finder-available">Available</span>';
  if (row.ownership === "mine") return '<span class="owned-indicator" title="On your Fantrax team">★</span> Mine';
  if (row.ownership === "other") {
    return `<span class="owned-by-other-badge" title="Owned by ${escapeAttr(row.ownedBy)}">Owned: ${escapeHtml(
      row.ownedBy
    )}</span>`;
  }
  return '<span class="finder-muted" title="Ownership not checked">—</span>';
}

function renderFinderAction(row) {
  if (!row.trackedPlayer || !row.playerId) {
    return '<span class="finder-muted" title="No MLB player ID was found, so this player can\'t be added.">No MLB ID</span>';
  }
  if (isTrackedPlayer(row.playerId)) {
    if (state.finder.addedIds.has(row.playerId)) return '<span class="finder-added">Added</span>';
    // Your own players are already obvious from the Fantrax column; leave the action blank.
    return row.ownership === "mine" ? "" : '<span class="finder-added">On watchlist</span>';
  }
  return `<button class="inline-action-button finder-add" type="button" data-finder-add="${row.playerId}" aria-label="Add ${escapeAttr(
    row.name
  )} to watchlist">Add</button>`;
}

function otherSourceLabel(row) {
  return row.grade?.source === "BA" ? "MLB" : "BA";
}

const FINDER_SORT_OPTIONS = [
  ["grade:desc", "Grade (high to low)"],
  ["otherGrade:desc", "Other service grade"],
  ["age:asc", "Age (youngest)"],
  ["level:asc", "Level (highest)"],
  ["name:asc", "Player name"],
  ["team:asc", "Organization"],
  ["ownership:asc", "Fantrax status"],
];

function renderFinderSortSelect() {
  const current = `${state.finderSort.column}:${state.finderSort.direction}`;
  const options = [...FINDER_SORT_OPTIONS];
  if (!options.some(([value]) => value === current)) {
    options.push([current, "Custom (from column header)"]);
  }
  return `
    <label class="field finder-sort-field">
      <span>Sort by</span>
      <select id="finder-sort">${options
        .map(
          ([value, label]) =>
            `<option value="${value}"${value === current ? " selected" : ""}>${escapeHtml(label)}</option>`
        )
        .join("")}</select>
    </label>`;
}

function renderFinderRow(row) {
  const link = row.nameSlug
    ? `<a class="player-link" href="https://www.milb.com/player/${encodeURIComponent(
        row.nameSlug
      )}" target="_blank" rel="noopener">${escapeHtml(row.name)}</a>`
    : `<span class="player-link">${escapeHtml(row.name)}</span>`;
  const rank = row.rank ? `#${row.rank} ` : "";
  const teamLine = row.team && row.team !== row.org ? `<span class="team-meta">${escapeHtml(row.team)}</span>` : "";

  const labelCell = (html, label) =>
    html.replace(
      '<td class="prospect-grade-cell',
      `<td data-label="${escapeAttr(label)}" class="finder-col-grade prospect-grade-cell`
    );

  return `
    <tr>
      <td class="finder-col-player">
        <div class="player-cell">
          ${link}
          <span class="player-meta">${escapeHtml(row.position)}</span>
        </div>
      </td>
      <td class="finder-col-team">
        <div class="team-cell finder-team-cell">
          <span>${escapeHtml(rank)}${escapeHtml(row.org)}</span>
          ${teamLine}
        </div>
      </td>
      <td class="finder-col-level">${row.level ? `<span class="table-badge is-primary">${escapeHtml(row.level)}</span>` : "—"}</td>
      <td class="finder-col-age" data-label="Age">${row.age ?? "—"}</td>
      ${labelCell(renderProspectGradeCell(row.grade), row.grade?.source || "Grade")}
      ${labelCell(renderProspectGradeCell(row.otherGrade), row.otherGrade?.source || otherSourceLabel(row))}
      <td class="finder-col-details">${renderFinderDetails(row.grade)}</td>
      <td class="finder-col-owner">${renderFinderOwnership(row)}</td>
      <td class="finder-col-action">${renderFinderAction(row)}</td>
    </tr>`;
}

function renderFinderNotes(report) {
  const notes = [];
  const { sources, ownership, criteria } = report;
  const primary = sources?.[criteria.source];
  const otherKey = criteria.source === "ba" ? "mlb" : "ba";
  const other = sources?.[otherKey];

  if (sources?.ba?.needsAuth) {
    notes.push(
      `<div class="status-banner info finder-note"><span>${escapeHtml(
        sources.ba.error || "Baseball America access is needed."
      )}</span>${renderBaAccessButton()}</div>`
    );
  }
  for (const [key, source] of [[criteria.source, primary], [otherKey, other]]) {
    if (source && source.teamsLoaded < source.teamsTotal && !(key === "ba" && sources.ba.needsAuth)) {
      notes.push(
        `<p class="top100-note">${FINDER_SOURCE_LABELS[key]}: only ${source.teamsLoaded} of ${source.teamsTotal} team lists loaded — results may be incomplete.</p>`
      );
    }
  }
  if (!ownership?.checked) {
    notes.push(
      `<p class="top100-note">${escapeHtml(ownership?.error || "Ownership wasn't checked.")} Every player is shown.</p>`
    );
  }
  if (report.unresolved?.length) {
    const names = report.unresolved.map((item) => `${item.name} (${item.org})`).join(", ");
    notes.push(
      `<p class="top100-note">${report.unresolved.length} graded player${
        report.unresolved.length === 1 ? "" : "s"
      } skipped because no position could be found: ${escapeHtml(names)}.</p>`
    );
  }
  if (!finderCriteriaEqual(criteria, state.finderCriteria)) {
    notes.push('<p class="top100-note">Criteria changed since this report ran. Run it again to update.</p>');
  }
  return notes.join("");
}

function renderFinder() {
  if (!elements.finderResults) return;
  syncFinderForm();

  const { loading, report, error } = state.finder;
  elements.finderRun.disabled = loading;
  elements.finderRun.textContent = loading ? "Running..." : report ? "Rerun Report" : "Run Report";
  elements.finderClear.hidden = loading || (!report && !error);

  if (loading) {
    elements.finderResults.innerHTML =
      '<div class="top100-loading"><span class="spinner"></span><span>Searching all 30 organizations&hellip; the first run can take a little while.</span></div>';
    return;
  }
  if (error) {
    elements.finderResults.innerHTML = `<div class="status-banner error"><span>${escapeHtml(error)}</span></div>`;
    return;
  }
  if (!report) {
    elements.finderResults.innerHTML = "";
    return;
  }

  const { criteria } = report;
  const primaryLabel = FINDER_SOURCE_LABELS[criteria.source];
  const otherLabel = FINDER_SOURCE_LABELS[criteria.source === "ba" ? "mlb" : "ba"];
  const positionLabel = FINDER_POSITION_LABELS[criteria.position] || criteria.position;
  const scope = report.ownership?.checked
    ? criteria.includeOwned
      ? "available and owned"
      : "available"
    : "all";
  const summary = `${report.rows.length} ${scope} ${escapeHtml(positionLabel)} graded ${criteria.minGrade}+ by ${primaryLabel}${
    report.ownership?.leagueName ? ` · ${escapeHtml(report.ownership.leagueName)}` : ""
  } · ${escapeHtml(formatUpdatedAt(report.generatedAt))}`;

  const headers = [
    ["name", "Player"],
    ["team", "Org / Team"],
    ["level", "Lvl"],
    ["age", "Age"],
    ["grade", primaryLabel],
    ["otherGrade", otherLabel],
    [null, `${primaryLabel} Grades`],
    ["ownership", "Fantrax"],
    [null, ""],
  ]
    .map(([key, label]) => {
      if (!key) return `<th>${escapeHtml(label)}</th>`;
      const active = state.finderSort.column === key;
      const classes = active ? ` class="sort-active sort-${state.finderSort.direction}"` : "";
      return `<th data-finder-sort="${key}" data-sort="${key}"${classes}>${escapeHtml(label)}</th>`;
    })
    .join("");

  const rows = sortFinderRows(report.rows).map(renderFinderRow).join("");
  const body =
    rows || '<tr><td colspan="9" class="empty-table">No players matched these criteria.</td></tr>';

  elements.finderResults.innerHTML = `
    ${renderFinderNotes(report)}
    <p class="top100-summary">${summary}</p>
    ${report.rows.length > 1 ? renderFinderSortSelect() : ""}
    <div class="table-wrap finder-table-wrap">
      <table class="finder-table">
        <thead><tr>${headers}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`;
}

async function runFinder() {
  state.finderCriteria = readFinderForm();
  state.finder = { ...state.finder, loading: true, error: "" };
  renderFinder();
  void persistStateWithFeedback().catch(() => undefined);

  const criteria = state.finderCriteria;
  const params = new URLSearchParams({
    source: criteria.source,
    position: criteria.position,
    minGrade: String(criteria.minGrade),
    includeOwned: criteria.includeOwned ? "1" : "0",
  });

  try {
    const report = await fetchJson(`/api/prospects/find?${params.toString()}`);
    state.finder = { ...state.finder, loading: false, report, error: "" };
  } catch (error) {
    state.finder = {
      ...state.finder,
      loading: false,
      error: error.message || "Could not run the report.",
    };
  }
  renderFinder();
}

function clearFinder() {
  state.finder = { loading: false, report: null, error: "", addedIds: new Set() };
  renderFinder();
}

function bindFinderEvents() {
  if (!elements.finderForm) return;

  elements.finderForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void runFinder();
  });

  elements.finderForm.addEventListener("change", () => {
    state.finderCriteria = readFinderForm();
    void persistStateWithFeedback().catch(() => undefined);
    renderFinder();
  });

  elements.finderClear.addEventListener("click", clearFinder);

  elements.finderResults.addEventListener("change", (event) => {
    if (event.target.id !== "finder-sort") return;
    const [column, direction] = event.target.value.split(":");
    state.finderSort = { column, direction };
    renderFinder();
  });

  elements.openFinder?.addEventListener("click", () => {
    elements.finderCard.querySelector(".table-toggle")?.classList.remove("is-collapsed");
    elements.finderCard.scrollIntoView({ behavior: "smooth", block: "start" });
    elements.finderPosition.focus({ preventScroll: true });
  });

  elements.finderResults.addEventListener("click", async (event) => {
    const header = event.target.closest("th[data-finder-sort]");
    if (header) {
      const column = header.dataset.finderSort;
      if (state.finderSort.column === column) {
        state.finderSort.direction = state.finderSort.direction === "asc" ? "desc" : "asc";
      } else {
        state.finderSort = {
          column,
          direction: ["name", "team", "level", "age", "ownership"].includes(column) ? "asc" : "desc",
        };
      }
      renderFinder();
      return;
    }

    const addButton = event.target.closest("[data-finder-add]");
    if (!addButton) return;
    const playerId = Number(addButton.dataset.finderAdd);
    const row = state.finder.report?.rows.find((item) => item.playerId === playerId);
    if (!row?.trackedPlayer) return;

    addButton.disabled = true;
    state.finder.addedIds.add(playerId);
    await addTrackedPlayer(row.trackedPlayer);
    renderFinder();
  });
}

// ---------------------------------------------------------------------------
// Header menus (narrow screens): hamburger for page nav, "⋯" for settings.
// On wide screens the buttons are hidden by CSS and the nav/actions render inline.
// ---------------------------------------------------------------------------

const CHROME_MENUS = [
  { buttonId: "nav-menu-button", panelId: "primary-nav" },
  { buttonId: "settings-menu-button", panelId: "chrome-actions" },
];

function setChromeMenuOpen(menu, open) {
  const button = document.getElementById(menu.buttonId);
  const panel = document.getElementById(menu.panelId);
  if (!button || !panel) return;
  button.setAttribute("aria-expanded", String(open));
  panel.classList.toggle("is-open", open);
}

function closeChromeMenus() {
  CHROME_MENUS.forEach((menu) => setChromeMenuOpen(menu, false));
}

function bindChromeMenus() {
  for (const menu of CHROME_MENUS) {
    const button = document.getElementById(menu.buttonId);
    button?.addEventListener("click", () => {
      const open = button.getAttribute("aria-expanded") !== "true";
      closeChromeMenus();
      setChromeMenuOpen(menu, open);
    });
  }

  document.addEventListener("click", (event) => {
    if (event.target.closest(".chrome-menu-button, #chrome-actions")) return;
    // Following a nav link or clicking anywhere else closes the menus.
    closeChromeMenus();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const openMenu = CHROME_MENUS.find(
      (menu) => document.getElementById(menu.buttonId)?.getAttribute("aria-expanded") === "true"
    );
    if (!openMenu) return;
    closeChromeMenus();
    document.getElementById(openMenu.buttonId)?.focus();
  });

  window.addEventListener("hashchange", closeChromeMenus);
}

async function initialize() {
  if (window.location.hash === "#stats") {
    window.location.replace("#watchlist");
  } else if (!window.location.hash) {
    window.location.hash = "#home";
  }

  buildSeasonOptions();
  renderProspectLinks();
  await hydrateState();
  bindEvents();
  bindFinderEvents();
  bindChromeMenus();
  render();
  if (state.currentPage === "my-team") void loadFantraxTeams();
  if (state.currentPage === "home") {
    void loadTop100Availability();
    void loadDraftAvailability();
  }
  await refreshSummaries();
}

void initialize();
