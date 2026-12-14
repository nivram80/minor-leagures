import assert from "node:assert/strict";
import { test } from "node:test";

import {
  parseBaProspectTeam,
  mapMlbProspectTeamEntries,
  sanitizeAppState,
  sanitizeFinderCriteria,
  matchesFinderPosition,
  collectFinderCandidates,
  finalizeFinderRows,
} from "../server.js";

const grade = (overall, details = []) => ({ overall: String(overall), details });

test("per-team parsers keep the provider's listed position", () => {
  const rankings = [
    {
      rank: 3,
      playerDisplayName: "Kevin Alvarez",
      player: {
        person: { firstName: "Kevin", lastName: "Alvarez", mlbId: 829037 },
        primaryPosition: { code: "SS" },
      },
      report: { body: "<p><strong>BA Grade/Risk:</strong> 55/High</p>" },
    },
  ];
  const html = `<script>x={"rankings":${JSON.stringify(rankings)}}</script>`;
  assert.equal(parseBaProspectTeam(html, "https://example.test/")[0].position, "SS");

  const [mlb] = mapMlbProspectTeamEntries(
    [
      {
        rank: 1,
        playerEntity: {
          position: "SS/3B",
          prospectBio: [{ contentText: "<p><strong>Scouting grades:</strong> Hit: 55 | Overall: 55</p>" }],
          player: { id: 829037, useName: "Kevin", lastName: "Alvarez" },
        },
      },
    ],
    "https://example.test/"
  );
  assert.equal(mlb.position, "SS/3B");
});

test("matchesFinderPosition handles multi-position, outfield, and pitcher groups", () => {
  assert.ok(matchesFinderPosition("SS/3B", "3B"));
  assert.ok(matchesFinderPosition("SS/3B", "SS"));
  assert.ok(!matchesFinderPosition("SS/3B", "2B"));
  assert.ok(matchesFinderPosition("CF", "OF"));
  assert.ok(matchesFinderPosition("1B/OF", "OF"));
  assert.ok(matchesFinderPosition("C", "HIT"));
  assert.ok(!matchesFinderPosition("RHP", "HIT"));
  assert.ok(matchesFinderPosition("RHP", "PIT"));
  assert.ok(matchesFinderPosition("LHP", "LHP"));
  assert.ok(!matchesFinderPosition("LHP", "RHP"));
  assert.ok(matchesFinderPosition("TWP", "HIT"));
  assert.ok(matchesFinderPosition("TWP", "PIT"));
  assert.ok(!matchesFinderPosition("", "HIT"));
});

test("sanitizeFinderCriteria falls back to defaults for invalid input", () => {
  assert.deepEqual(sanitizeFinderCriteria({ source: "ba", position: "SS", minGrade: "55", includeOwned: "1" }), {
    source: "ba",
    position: "SS",
    minGrade: 55,
    includeOwned: true,
  });
  assert.deepEqual(sanitizeFinderCriteria({ source: "x", position: "DH", minGrade: 99, includeOwned: "yes" }), {
    source: "mlb",
    position: "HIT",
    minGrade: 50,
    includeOwned: false,
  });
  assert.deepEqual(sanitizeAppState({}).finderCriteria, sanitizeFinderCriteria(undefined));
});

test("collectFinderCandidates filters by grade/position and joins the other service ID-first", () => {
  const team = { org: "Los Angeles Dodgers" };
  const primary = [
    { rank: 1, playerId: null, name: "José Pérez", position: "SS", grade: grade(60), sourceUrl: "ba" },
    { rank: 2, playerId: 2, name: "Low Grade", position: "SS", grade: grade(45), sourceUrl: "ba" },
    { rank: 3, playerId: 3, name: "Arm Guy", position: "RHP", grade: grade(55), sourceUrl: "ba" },
    { rank: 4, playerId: null, name: "No Match", position: "", grade: grade(55), sourceUrl: "ba" },
  ];
  const other = [
    // A different player also missing an ID must never match "No Match" by null ID.
    { rank: 9, playerId: null, name: "Someone Else", position: "SS", grade: grade(70), sourceUrl: "mlb" },
    { rank: 5, playerId: 101, name: "Jose Perez", position: "SS/2B", grade: grade(55), sourceUrl: "mlb" },
  ];

  const candidates = collectFinderCandidates([{ team, primary, other }], {
    source: "ba",
    position: "SS",
    minGrade: 50,
  });

  assert.deepEqual(
    candidates.map((c) => c.name),
    ["José Pérez", "No Match"]
  );
  const [jose, noMatch] = candidates;
  assert.equal(jose.playerId, 101); // ID resolved from the other service by name
  assert.equal(jose.grade.source, "BA");
  assert.equal(jose.otherGrade.source, "MLB");
  assert.equal(jose.otherGrade.overall, "55");
  assert.equal(noMatch.otherGrade, null);
  assert.equal(noMatch.position, ""); // left for the profile fallback
});

test("finalizeFinderRows applies ownership, profile fallback, and reports unresolved players", () => {
  const candidate = (overrides) => ({
    playerId: null,
    name: "X",
    org: "Org",
    rank: 1,
    position: "SS",
    overall: 55,
    grade: { source: "MLB", overall: "55", details: [] },
    otherGrade: null,
    ...overrides,
  });
  const candidates = [
    candidate({ playerId: 1, name: "Free Agent", rank: 2 }),
    candidate({ playerId: 2, name: "My Guy" }),
    candidate({ playerId: 3, name: "Their Guy" }),
    candidate({ playerId: 4, name: "Lefty", position: "" }),
    candidate({ playerId: null, name: "Mystery", position: "" }),
  ];
  const profiles = new Map([
    [1, { id: 1, fullName: "Free Agent", currentAge: 20, currentTeam: { id: 10, name: "Tulsa Drillers" }, primaryPosition: { abbreviation: "SS" } }],
    [2, { id: 2, fullName: "My Guy", primaryPosition: { abbreviation: "SS" } }],
    [3, { id: 3, fullName: "Their Guy", primaryPosition: { abbreviation: "SS" } }],
    [4, { id: 4, fullName: "Lefty", primaryPosition: { abbreviation: "P" }, pitchHand: { code: "L" } }],
  ]);
  const teamMap = new Map([[10, { id: 10, name: "Tulsa Drillers", sport: { id: 12 } }]]);
  const ownership = {
    checked: true,
    mine: new Set(["my guy"]),
    rostered: new Set(["my guy", "their guy"]),
    otherTeams: new Map([["their guy", "Rival Team"]]),
  };

  const shortstops = finalizeFinderRows(candidates, {
    profiles,
    teamMap,
    ownership,
    criteria: { position: "SS", includeOwned: false },
  });
  assert.deepEqual(
    shortstops.rows.map((row) => [row.name, row.ownership]),
    [
      ["My Guy", "mine"],
      ["Free Agent", "available"],
    ]
  );
  const free = shortstops.rows.find((row) => row.playerId === 1);
  assert.equal(free.level, "AA");
  assert.equal(free.age, 20);
  assert.equal(free.trackedPlayer.id, 1);
  assert.deepEqual(shortstops.unresolved, [{ name: "Mystery", org: "Org", reason: "No position listed" }]);

  const withOwned = finalizeFinderRows(candidates, {
    profiles,
    teamMap,
    ownership,
    criteria: { position: "SS", includeOwned: true },
  });
  const theirs = withOwned.rows.find((row) => row.playerId === 3);
  assert.equal(theirs.ownership, "other");
  assert.equal(theirs.ownedBy, "Rival Team");

  const lefties = finalizeFinderRows(candidates, {
    profiles,
    teamMap,
    ownership,
    criteria: { position: "LHP", includeOwned: false },
  });
  assert.deepEqual(lefties.rows.map((row) => [row.name, row.position]), [["Lefty", "LHP"]]);

  const unchecked = finalizeFinderRows(candidates, {
    profiles,
    teamMap,
    ownership: { checked: false },
    criteria: { position: "SS", includeOwned: false },
  });
  assert.ok(unchecked.rows.every((row) => row.ownership === "unknown"));
  assert.equal(unchecked.rows.length, 3);
});
