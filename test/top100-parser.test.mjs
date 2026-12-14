import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseBaTop100,
  parseBaListUpdated,
  extractProspectGradeFromText,
  parseBaProspectTeam,
  mapMlbProspectTeamEntries,
  mapMlbRankings,
  computeAvailability,
  resolveDetectedUpdate,
} from "../server.js";

// Builds a page resembling Baseball America's: the Top 100 is a server-rendered JSON
// `"rankings":[...]` array embedded in the HTML. Mirrors the real field paths:
// entry.rank, entry.player.person.fullName, entry.player.primaryPosition.code, entry.team.name.
function buildSampleHtml(count) {
  const positions = ["SS", "RHP", "OF", "C", "LHP", "3B"];
  const orgs = ["Milwaukee Brewers", "Athletics", "Seattle Mariners", "Pittsburgh Pirates"];
  const rankings = Array.from({ length: count }, (_, i) => ({
    rank: i + 1,
    player: {
      primaryPositionCode: positions[i % positions.length],
      person: { fullName: `Prospect Number ${i + 1}`, id: 1000 + i },
      primaryPosition: { code: positions[i % positions.length], name: "X" },
    },
    // Scouting body intentionally contains brackets/quotes to exercise string-aware
    // bracket matching in the extractor.
    report: { body: "Grades [60/High] \"plus\" power; see notes ]] here." },
    team: { mlbId: i, name: orgs[i % orgs.length] },
  }));
  return `<!doctype html><html><head><title>2026 Top 100 MLB Prospects</title></head>
    <body><script id="data">window.__DATA__ = {"meta":[1,2,3],"rankings":${JSON.stringify(
      rankings
    )},"trailing":[9]}</script></body></html>`;
}

test("parses all 100 ranked players with mapped fields", () => {
  const players = parseBaTop100(buildSampleHtml(100));
  assert.equal(players.length, 100);
  assert.deepEqual(players[0], {
    rank: 1,
    name: "Prospect Number 1",
    position: "SS",
    org: "Milwaukee Brewers",
    school: "",
  });
  // Sorted ascending, ranks 1..100 unique and complete.
  const ranks = players.map((p) => p.rank);
  assert.equal(ranks[0], 1);
  assert.equal(ranks[99], 100);
  assert.equal(new Set(ranks).size, 100);
  // No field dropped.
  assert.equal(players.filter((p) => !p.name || !p.position || !p.org).length, 0);
});

test("uses common first+last name, not fullName with middle names", () => {
  // BA's person.fullName includes middle names; rosters use first+last. The parser must
  // produce the matchable common name so cross-referencing works.
  const rankings = [
    {
      rank: 1,
      // playerDisplayName present → preferred.
      playerDisplayName: "Walker Jenkins",
      player: {
        person: { firstName: "Walker", middleName: "Clay", lastName: "Jenkins", fullName: "Walker Clay Jenkins" },
        primaryPosition: { code: "OF" },
      },
      team: { name: "Minnesota Twins" },
    },
    {
      rank: 2,
      // no playerDisplayName → build from useName + lastName, dropping the middle name.
      player: {
        person: { firstName: "Colt", useName: "Colt", middleName: "Walker", lastName: "Emerson", fullName: "Colt Walker Emerson" },
        primaryPosition: { code: "SS" },
      },
      team: { name: "Seattle Mariners" },
    },
  ];
  const html = `<script>x={"rankings":${JSON.stringify(rankings)}}</script>`;
  // Pad to clear the 50-row validity threshold without affecting the two asserted rows.
  const padded = html.replace(
    '"rankings":[',
    `"rankings":[${JSON.stringify(
      Array.from({ length: 60 }, (_, i) => ({
        rank: i + 10,
        playerDisplayName: `Filler ${i}`,
        player: { person: { firstName: "F", lastName: `${i}` }, primaryPosition: { code: "C" } },
        team: { name: "Team" },
      }))
    ).slice(1, -1)},`
  );
  const players = parseBaTop100(padded);
  const byRank = Object.fromEntries(players.map((p) => [p.rank, p.name]));
  assert.equal(byRank[1], "Walker Jenkins");
  assert.equal(byRank[2], "Colt Emerson");
});

test("string-aware bracket matching survives brackets inside scouting text", () => {
  // If extraction naively matched the first ']', the report body ']]' would truncate it.
  const players = parseBaTop100(buildSampleHtml(60));
  assert.equal(players.length, 60);
});

test("throws a typed parse error when the list is missing / too short", () => {
  assert.throws(() => parseBaTop100("<html>no rankings here</html>"), /format may have changed/);
  assert.throws(() => parseBaTop100(buildSampleHtml(10)), /format may have changed/);
});

test("mapMlbRankings builds common name + org from the GraphQL shape", () => {
  const entries = [
    {
      rank: 2,
      playerEntity: {
        position: "SS",
        player: {
          id: 815908,
          useName: "Jesús",
          firstName: "Jesús",
          lastName: "Made",
          // boxscoreName is intentionally the unreliable "Last, F" form — must NOT be used.
          boxscoreName: "Made, J",
          nameSlug: "jesus-made-815908",
          activeRoster: { name: "Biloxi Shuckers", parentOrgName: "Milwaukee Brewers" },
        },
      },
    },
    {
      rank: 1,
      playerEntity: {
        position: "RHP",
        // No useName/boxscore → fall back to nameSlug; activeRoster is an MLB club (no parentOrgName).
        player: { id: 1, nameSlug: "seth-hernandez-815825", activeRoster: { name: "Pittsburgh Pirates", parentOrgName: null } },
      },
    },
  ];
  const players = mapMlbRankings(entries);
  // Sorted by rank.
  assert.deepEqual(players[0], { rank: 1, name: "seth hernandez", position: "RHP", org: "Pittsburgh Pirates", school: "" });
  assert.deepEqual(players[1], { rank: 2, name: "Jesús Made", position: "SS", org: "Milwaukee Brewers", school: "" });
});

test("mapMlbRankings derives school from education (HS name/city/state, college name)", () => {
  const players = mapMlbRankings([
    {
      rank: 1,
      playerEntity: {
        position: "OF",
        player: { useName: "Eric", lastName: "Booth", education: { highschools: [{ name: "Oak Grove", city: "Hattiesburg", state: "MS" }], colleges: null } },
      },
    },
    {
      rank: 2,
      playerEntity: {
        position: "RHP",
        player: { useName: "Vahn", lastName: "Lackey", education: { highschools: null, colleges: [{ name: "Georgia Tech" }] } },
      },
    },
  ]);
  assert.equal(players[0].school, "Oak Grove, Hattiesburg, MS");
  assert.equal(players[1].school, "Georgia Tech");
});

test("mapMlbRankings prefers college over high school (current school)", () => {
  const players = mapMlbRankings([
    {
      rank: 1,
      playerEntity: {
        position: "C",
        // College player who also has a high school on record — show the college.
        player: { useName: "Ryder", lastName: "Helfrick", education: { highschools: [{ name: "Clayton Valley", city: "Concord", state: "CA" }], colleges: [{ name: "Arkansas" }] } },
      },
    },
  ]);
  assert.equal(players[0].school, "Arkansas");
});

test("mapMlbRankings shows the amateur team, not 'Office of the Commissioner'", () => {
  const players = mapMlbRankings([
    {
      rank: 1,
      playerEntity: {
        position: "C",
        player: {
          useName: "Ryder",
          lastName: "Helfrick",
          // Amateurs sit under the catch-all Office of the Commissioner (org id 11).
          activeRoster: { name: "USA Baseball 18U National Team", parentOrgName: "Office of the Commissioner", parentOrgId: 11 },
        },
      },
    },
  ]);
  assert.equal(players[0].org, "USA Baseball 18U National Team");
});

test("parseBaListUpdated returns the latest revision but never a future date", () => {
  const html = (updated) =>
    `<script>x={"rankings":${JSON.stringify([
      { rank: 1, report: { updatedDate: updated + "T00:00:00" } },
      { rank: 2, report: { updatedDate: "2026-06-10T00:00:00" } },
    ])}}</script>`;
  // Normal past date -> that date.
  assert.equal(parseBaListUpdated(html("2026-06-11"), "2026-06-24"), "2026-06-11");
  // BA forward-dated the whole list (draft board) -> clamp to today.
  assert.equal(parseBaListUpdated(html("2026-06-26"), "2026-06-24"), "2026-06-24");
});

test("extractProspectGradeFromText parses BA grade/risk and tool grades", () => {
  const grade = extractProspectGradeFromText(
    "<p><strong>BA Grade/Risk:</strong> 55/High</p><p><strong>Scouting Grades:</strong> Hit: 50 | Power: 60 | Run: 45 | Arm: 55 | Field: 50</p>"
  );
  assert.equal(grade.overall, "55");
  assert.deepEqual(grade.details, [
    { label: "BA Grade", value: "55" },
    { label: "Risk", value: "High" },
    { label: "Hit", value: "50" },
    { label: "Power", value: "60" },
    { label: "Run", value: "45" },
    { label: "Arm", value: "55" },
    { label: "Field", value: "50" },
  ]);
});

test("extractProspectGradeFromText parses MLB scouting grades", () => {
  const grade = extractProspectGradeFromText(
    "<p><strong>Scouting grades:</strong> Fastball: 60 | Curveball: 55 | Slider: 50 | Changeup: 45 | Control: 50 | Overall: 50</p>"
  );
  assert.equal(grade.overall, "50");
  assert.deepEqual(grade.details, [
    { label: "Fastball", value: "60" },
    { label: "Curveball", value: "55" },
    { label: "Slider", value: "50" },
    { label: "Changeup", value: "45" },
    { label: "Control", value: "50" },
    { label: "Overall", value: "50" },
  ]);
});

test("parseBaProspectTeam maps embedded ranking grades", () => {
  const rankings = [
    {
      rank: 1,
      playerDisplayName: "Kevin Alvarez",
      player: { person: { firstName: "Kevin", lastName: "Alvarez", mlbId: 829037 } },
      report: {
        body: "<p><strong>BA Grade/Risk:</strong> 55/High</p><p><strong>Scouting Grades:</strong> Hit: 50 | Power: 60 | Run: 45</p>",
      },
    },
  ];
  const html = `<script>x={"rankings":${JSON.stringify(rankings)}}</script>`;
  assert.deepEqual(parseBaProspectTeam(html, "https://example.test/prospects/"), [
    {
      rank: 1,
      playerId: 829037,
      name: "Kevin Alvarez",
      position: "",
      grade: {
        overall: "55",
        details: [
          { label: "BA Grade", value: "55" },
          { label: "Risk", value: "High" },
          { label: "Hit", value: "50" },
          { label: "Power", value: "60" },
          { label: "Run", value: "45" },
        ],
      },
      sourceUrl: "https://example.test/prospects/",
    },
  ]);
});

test("mapMlbProspectTeamEntries maps prospectBio scouting grades", () => {
  const entries = [
    {
      rank: 2,
      playerEntity: {
        prospectBio: [
          {
            contentText:
              "<p><strong>Scouting grades:</strong> Hit: 55 | Power: 50 | Run: 50 | Arm: 50 | Field: 50 | Overall: 45</p>",
          },
        ],
        player: { id: 829037, useName: "Kevin", lastName: "Alvarez" },
      },
    },
  ];
  assert.deepEqual(mapMlbProspectTeamEntries(entries, "https://example.test/mlb/"), [
    {
      rank: 2,
      playerId: 829037,
      name: "Kevin Alvarez",
      position: "",
      grade: {
        overall: "45",
        details: [
          { label: "Hit", value: "55" },
          { label: "Power", value: "50" },
          { label: "Run", value: "50" },
          { label: "Arm", value: "50" },
          { label: "Field", value: "50" },
          { label: "Overall", value: "45" },
        ],
      },
      sourceUrl: "https://example.test/mlb/",
    },
  ]);
});

test("mapMlbProspectTeamEntries uses the last/current prospectBio scouting grades", () => {
  const entries = [
    {
      rank: 14,
      playerEntity: {
        prospectBio: [
          {
            contentText:
              "<p><strong>Scouting grades:</strong> Hit: 50 | Power: 65 | Run: 60 | Arm: 65 | Field: 55 | Overall: 55</p>",
          },
          {
            contentText:
              "<p><strong>Scouting grades:</strong> Hit: 50 | Power: 60 | Run: 60 | Arm: 65 | Field: 55 | Overall: 45</p>",
          },
        ],
        player: { id: 829045, useName: "Yorger", lastName: "Bautista" },
      },
    },
  ];

  const [player] = mapMlbProspectTeamEntries(entries, "https://example.test/mlb/");
  assert.equal(player.grade.overall, "45");
  assert.deepEqual(player.grade.details, [
    { label: "Hit", value: "50" },
    { label: "Power", value: "60" },
    { label: "Run", value: "60" },
    { label: "Arm", value: "65" },
    { label: "Field", value: "55" },
    { label: "Overall", value: "45" },
  ]);
});

test("resolveDetectedUpdate stamps today on change/first-capture, carries date otherwise", () => {
  const players = [{ rank: 1, name: "A" }, { rank: 2, name: "B" }];
  // First capture (no prior snapshot) -> today.
  assert.equal(resolveDetectedUpdate(null, players, "2026-06-24"), "2026-06-24");
  // Unchanged ranking -> carry the prior date, do NOT bump.
  const prior = { listUpdated: "2026-05-01", players };
  assert.equal(resolveDetectedUpdate(prior, players, "2026-06-24"), "2026-05-01");
  // Re-ranked -> today.
  const reranked = [{ rank: 1, name: "B" }, { rank: 2, name: "A" }];
  assert.equal(resolveDetectedUpdate(prior, reranked, "2026-06-24"), "2026-06-24");
  // New player added -> today.
  const added = [...players, { rank: 3, name: "C" }];
  assert.equal(resolveDetectedUpdate(prior, added, "2026-06-24"), "2026-06-24");
  // Prior snapshot from before this feature (listUpdated null), unchanged -> seed to today.
  assert.equal(resolveDetectedUpdate({ listUpdated: null, players }, players, "2026-06-24"), "2026-06-24");
});

test("computeAvailability hides rostered players and tags free-agent leagues", () => {
  const players = parseBaTop100(buildSampleHtml(100)).slice(0, 3);
  const leagues = [
    { leagueId: "L1", leagueName: "League One", rosteredNames: new Set(["prospect number 1"]) },
    { leagueId: "L2", leagueName: "League Two", rosteredNames: new Set() },
  ];
  const available = computeAvailability(players, leagues);
  // Rank 1 is rostered in L1 (so available only in L2); ranks 2 & 3 free in both.
  const byRank = Object.fromEntries(available.map((p) => [p.rank, p.availableIn.map((l) => l.leagueId)]));
  assert.deepEqual(byRank[1], ["L2"]);
  assert.deepEqual(byRank[2], ["L1", "L2"]);
  assert.deepEqual(byRank[3], ["L1", "L2"]);
});
