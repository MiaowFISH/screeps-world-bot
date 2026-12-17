/**
 * Analyze cached Screeps room terrain.
 *
 * Reads `.cache/map/<shard>/<room>.json` written by scripts/map-pull.ts.
 *
 * Terrain encoding (official `room-terrain?encoded=1`): a 2500-character string,
 * index `y * 50 + x` (row-major, the same order the engine uses in
 * `staticTerrainData[id][y*50+x]`): "0" plain, "1" wall, "2" swamp.
 *
 * Natural objects (source/controller/mineral) may be generated on wall tiles.
 * REST object coordinates use the same `y*50+x` engine grid as the terrain;
 * paths to those objects therefore end on a walkable adjacent tile.
 *
 * Exit / path cost model: moves are 4-directional; entering plain costs 1,
 * swamp costs 2, walls are impassable. The path starts at the room center
 * (25,25), or the nearest walkable cell if the center is a wall. Boundary
 * cells (x/y = 0 or 49) are exits.
 *
 * Usage:
 *   bun scripts/map-analyze.ts --room W22N19
 *   bun scripts/map-analyze.ts --room W22N19 --radius 1
 *   bun scripts/map-analyze.ts --room W22N19 --radius 1 --json
 *   bun scripts/map-analyze.ts --room W22N19 --radius 1 --compare
 */

import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

type Side = "N" | "S" | "W" | "E";
const SIDES: Side[] = ["N", "S", "W", "E"];
const SIZE = 50;

interface SourceSummary {
  x: number;
  y: number;
  energyCapacity: number | null;
}

interface ControllerSummary {
  x: number;
  y: number;
  level: number | null;
  user: string | null;
  reservation: string | null;
}

interface MineralSummary {
  x: number;
  y: number;
  mineralType: string | null;
}

interface SpawnSummary {
  x: number;
  y: number;
}

interface ObjectSummary {
  sources: SourceSummary[];
  controller: ControllerSummary | null;
  mineral: MineralSummary | null;
  spawns: SpawnSummary[];
  counts: Record<string, number>;
}

interface RoomCache {
  shard: string;
  room: string;
  fetchedAt: string;
  terrain: string;
  objects: ObjectSummary;
}

interface ObjectAlignment {
  type: string;
  x: number;
  y: number;
  terrainAt: string;
}

interface ExitStats {
  openCells: number;
  segments: number;
  minCost: number | null;
  target: [number, number] | null;
}

interface RoomAnalysis {
  room: string;
  fetchedAt: string;
  sources: SourceSummary[];
  controller: ControllerSummary | null;
  mineral: MineralSummary | null;
  terrain: {
    wall: number;
    swamp: number;
    plain: number;
    wallRatio: number;
    swampRatio: number;
    plainRatio: number;
  };
  exits: Record<Side, ExitStats>;
  nearestExit: { side: Side; cost: number; target: [number, number] } | null;
  start: [number, number];
  startAdjusted: boolean;
  objectAlignment: ObjectAlignment[];
  spawns: SpawnSummary[];
}

interface AnalyzeArgs {
  shard: string;
  room: string | null;
  current: boolean;
  radius: number;
  compare: boolean;
  json: boolean;
  paths: boolean;
}

interface RoadSuggestion {
  x: number;
  y: number;
  terrain: "plain" | "swamp";
  score: number;
  fatigueSaved: number;
  straightRun: number;
  standingTile: string | null;
  reason: string;
}

interface PathProfile {
  label: string;
  target: { x: number; y: number };
  standingTile: { x: number; y: number };
  cells: Array<{ x: number; y: number }>;
  cost: number;
  steps: number;
  plainCells: number;
  swampCells: number;
  fatigueWithoutRoads: number;
  standingCells: Array<{ x: number; y: number; label: string }>;
  roadSuggestions: RoadSuggestion[];
}

interface CurrentMetadata {
  shard: string;
  fetchedAt: string;
  rooms: string[];
}

interface TerrainCounts {
  wall: number;
  swamp: number;
  plain: number;
}

const TERRAIN_LABEL: Record<string, string> = { "0": "plain", "1": "wall", "2": "swamp" };
const TERRAIN_SYMBOL: Record<string, string> = { "0": ".", "1": "#", "2": "~" };
const INFINITY = 1_000_000_000;

const USAGE = `Usage:
  bun scripts/map-analyze.ts                         # current rooms + radius 1
  bun scripts/map-analyze.ts --current [--radius N]
  bun scripts/map-analyze.ts --room <room> [--radius N]
  bun scripts/map-analyze.ts --room <room> [--compare] [--json]

Options:
  --shard <name>   Screeps shard (default: shard3)
  --current        Analyze the rooms recorded by map-pull --current (default)
  --room <room>    Anchor room, e.g. W22N19
  --radius <N>     Square radius (current default: 1; --room default: 0)
  --compare        Rank every cached room of the shard by suitability
  --paths          Path profiles from spawn to each source and the controller
  --json           Print machine-readable JSON
`;

const parseArgs = (argv: string[]): AnalyzeArgs => {
  const args: AnalyzeArgs = { shard: "shard3", room: null, current: false, radius: -1, compare: false, json: false, paths: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = (): string => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} requires a value\n\n${USAGE}`);
      index += 1;
      return value;
    };
    switch (arg) {
      case "--shard":
        args.shard = next();
        break;
      case "--room":
        args.room = next().toUpperCase();
        break;
      case "--current":
        args.current = true;
        break;
      case "--radius": {
        const raw = Number(next());
        if (!Number.isInteger(raw) || raw < 0) throw new Error(`--radius must be a non-negative integer\n\n${USAGE}`);
        args.radius = raw;
        break;
      }
      case "--compare":
        args.compare = true;
        break;
      case "--paths":
        args.paths = true;
        break;
      case "--json":
        args.json = true;
        break;
      case "--help":
      case "-h":
        console.log(USAGE);
        process.exit(0);
        break;
      default:
        throw new Error(`Unknown argument: ${arg}\n\n${USAGE}`);
    }
  }
  if (args.room) {
    if (args.current) throw new Error(`--room and --current are mutually exclusive\n\n${USAGE}`);
    if (args.radius < 0) args.radius = 0;
    return args;
  }
  args.current = true;
  if (args.radius < 0) args.radius = 1;
  return args;
};

const ROOM_NAME = /^([WE])(\d+)([NS])(\d+)$/;

const roomToXY = (room: string): { x: number; y: number } | null => {
  const match = ROOM_NAME.exec(room.toUpperCase());
  if (!match) return null;
  const hNumber = Number(match[2]);
  const vNumber = Number(match[4]);
  return {
    x: match[1] === "W" ? -hNumber - 1 : hNumber,
    y: match[3] === "S" ? -vNumber - 1 : vNumber,
  };
};

const xyToRoom = (x: number, y: number): string => {
  const horizontal = x < 0 ? `W${-x - 1}` : `E${x}`;
  const vertical = y < 0 ? `S${-y - 1}` : `N${y}`;
  return `${horizontal}${vertical}`;
};

const roomSquare = (anchor: string, radius: number): string[] => {
  const xy = roomToXY(anchor);
  if (!xy) throw new Error(`Invalid room name: ${anchor}`);
  const rooms: string[] = [];
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) rooms.push(xyToRoom(xy.x + dx, xy.y + dy));
  }
  return rooms;
};

const terrainAt = (terrain: string, x: number, y: number): string => terrain[y * SIZE + x] ?? "?";

const countTerrain = (terrain: string): TerrainCounts => {
  let wall = 0;
  let swamp = 0;
  let plain = 0;
  for (const char of terrain) {
    if (char === "1") wall += 1;
    else if (char === "2") swamp += 1;
    else plain += 1;
  }
  return { wall, swamp, plain };
};

const nearestWalkable = (terrain: string, cx: number, cy: number): [number, number] => {
  for (let radius = 0; radius < SIZE; radius += 1) {
    for (let dy = -radius; dy <= radius; dy += 1) {
      for (let dx = -radius; dx <= radius; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) continue;
        if (terrainAt(terrain, x, y) !== "1") return [x, y];
      }
    }
  }
  throw new Error("Room has no walkable cell");
};

// Dijkstra over the 2,500 cells; plain entry 1, swamp entry 2, wall blocked.
const shortestPaths = (terrain: string, start: [number, number]): Int32Array => {
  const dist = new Int32Array(SIZE * SIZE).fill(INFINITY);
  const done = new Uint8Array(SIZE * SIZE);
  dist[start[1] * SIZE + start[0]] = 0;
  const stepX = [0, 0, -1, 1];
  const stepY = [-1, 1, 0, 0];
  for (;;) {
    let current = -1;
    let currentDist = INFINITY;
    for (let index = 0; index < dist.length; index += 1) {
      if (done[index] === 0 && dist[index] < currentDist) {
        current = index;
        currentDist = dist[index];
      }
    }
    if (current < 0) break;
    done[current] = 1;
    const x = current % SIZE;
    const y = Math.floor(current / SIZE);
    for (let direction = 0; direction < 4; direction += 1) {
      const nx = x + stepX[direction];
      const ny = y + stepY[direction];
      if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) continue;
      const char = terrainAt(terrain, nx, ny);
      if (char === "1") continue;
      const cost = char === "2" ? 2 : 1;
      const nextIndex = ny * SIZE + nx;
      if (currentDist + cost < dist[nextIndex]) dist[nextIndex] = currentDist + cost;
    }
  }
  return dist;
};

const boundaryCells = (side: Side): Array<[number, number]> => {
  const cells: Array<[number, number]> = [];
  for (let offset = 0; offset < SIZE; offset += 1) {
    if (side === "N") cells.push([offset, 0]);
    else if (side === "S") cells.push([offset, SIZE - 1]);
    else if (side === "W") cells.push([0, offset]);
    else cells.push([SIZE - 1, offset]);
  }
  return cells;
};

const exitStats = (terrain: string, dist: Int32Array): Record<Side, ExitStats> => {
  const result: Record<Side, ExitStats> = {
    N: { openCells: 0, segments: 0, minCost: null, target: null },
    S: { openCells: 0, segments: 0, minCost: null, target: null },
    W: { openCells: 0, segments: 0, minCost: null, target: null },
    E: { openCells: 0, segments: 0, minCost: null, target: null },
  };

  for (const side of SIDES) {
    let previousOpen = false;
    for (const [x, y] of boundaryCells(side)) {
      const open = terrainAt(terrain, x, y) !== "1";
      if (!open) {
        previousOpen = false;
        continue;
      }
      const stats = result[side];
      stats.openCells += 1;
      if (!previousOpen) stats.segments += 1;
      previousOpen = true;
      const cost = dist[y * SIZE + x];
      if (cost < INFINITY && (stats.minCost === null || cost < stats.minCost)) {
        stats.minCost = cost;
        stats.target = [x, y];
      }
    }
  }
  return result;
};

const alignObject = (terrain: string, type: string, x: number, y: number): ObjectAlignment => ({
  type,
  x,
  y,
  terrainAt: TERRAIN_LABEL[terrainAt(terrain, x, y)] ?? terrainAt(terrain, x, y),
});

const analyzeRoom = (cache: RoomCache): RoomAnalysis => {
  const terrain = cache.terrain;
  if (terrain.length !== SIZE * SIZE) throw new Error(`${cache.room}: cached terrain has ${terrain.length} chars, expected ${SIZE * SIZE}`);
  const counts = countTerrain(terrain);
  const center: [number, number] = [SIZE / 2, SIZE / 2];
  const centerWalkable = terrainAt(terrain, center[0], center[1]) !== "1";
  const start = centerWalkable ? center : nearestWalkable(terrain, center[0], center[1]);
  const distances = shortestPaths(terrain, start);
  const exits = exitStats(terrain, distances);

  let nearestExit: RoomAnalysis["nearestExit"] = null;
  for (const side of SIDES) {
    const stats = exits[side];
    if (stats.minCost === null || stats.target === null) continue;
    if (nearestExit === null || stats.minCost < nearestExit.cost) {
      nearestExit = { side, cost: stats.minCost, target: stats.target };
    }
  }

  const objectAlignment: ObjectAlignment[] = [];
  if (cache.objects.controller) {
    const { x, y } = cache.objects.controller;
    objectAlignment.push(alignObject(terrain, "controller", x, y));
  }
  for (const source of cache.objects.sources) objectAlignment.push(alignObject(terrain, "source", source.x, source.y));
  if (cache.objects.mineral) {
    const { x, y } = cache.objects.mineral;
    objectAlignment.push(alignObject(terrain, "mineral", x, y));
  }

  return {
    room: cache.room,
    fetchedAt: cache.fetchedAt,
    sources: cache.objects.sources,
    controller: cache.objects.controller,
    mineral: cache.objects.mineral,
    terrain: {
      ...counts,
      wallRatio: counts.wall / (SIZE * SIZE),
      swampRatio: counts.swamp / (SIZE * SIZE),
      plainRatio: counts.plain / (SIZE * SIZE),
    },
    exits,
    nearestExit,
    start,
    startAdjusted: !centerWalkable,
    objectAlignment,
    spawns: cache.objects.spawns ?? [],
  };
};

const percent = (ratio: number): string => `${(ratio * 100).toFixed(1)}%`;
const pad = (value: string | number, width: number): string => String(value).padEnd(width);
const padLeft = (value: string | number, width: number): string => String(value).padStart(width);

const NEIGHBORS_8: Array<[number, number]> = [
  [0, -1],
  [0, 1],
  [-1, 0],
  [1, 0],
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
];

interface DistanceField {
  distances: Int32Array;
  previous: Int32Array;
}

// 8-directional Dijkstra with PathFinder-like costs: plain 1, swamp 5, walls
// blocked. Diagonal moves are rejected between two walls (creep movement rule).
const pathDistances = (terrain: string, start: SpawnSummary): DistanceField => {
  const distances = new Int32Array(SIZE * SIZE).fill(INFINITY);
  const previous = new Int32Array(SIZE * SIZE).fill(-1);
  const done = new Uint8Array(SIZE * SIZE);
  distances[start.y * SIZE + start.x] = 0;

  for (;;) {
    let current = -1;
    let currentDistance = INFINITY;
    for (let index = 0; index < distances.length; index += 1) {
      if (done[index] === 0 && distances[index] < currentDistance) {
        current = index;
        currentDistance = distances[index];
      }
    }
    if (current < 0) break;
    done[current] = 1;
    const cx = current % SIZE;
    const cy = Math.floor(current / SIZE);
    for (const [dx, dy] of NEIGHBORS_8) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE) continue;
      if (dx !== 0 && dy !== 0 && terrainAt(terrain, cx + dx, cy) === "1" && terrainAt(terrain, cx, cy + dy) === "1") continue;
      const char = terrainAt(terrain, nx, ny);
      if (char === "1") continue;
      const cost = char === "2" ? 5 : 1;
      const nextIndex = ny * SIZE + nx;
      if (currentDistance + cost < distances[nextIndex]) {
        distances[nextIndex] = currentDistance + cost;
        previous[nextIndex] = current;
      }
    }
  }

  return { distances, previous };
};

const reconstructPath = (previous: Int32Array, target: SpawnSummary): Array<{ x: number; y: number }> => {
  const cells: Array<{ x: number; y: number }> = [];
  let index = target.y * SIZE + target.x;
  while (index >= 0) {
    cells.push({ x: index % SIZE, y: Math.floor(index / SIZE) });
    index = previous[index];
  }
  return cells.reverse();
};

const sourceLabel = (index: number, total: number): string => {
  if (total === 2) return index === 0 ? "upper source" : "lower source";
  return `source ${index + 1}`;
};

// Walkable 8-neighbours of sources/controller are the tiles where creeps stand
// to harvest/upgrade. Roads there do not block standing and speed transit.
const buildStandingMap = (analysis: RoomAnalysis, terrain: string): Map<number, string> => {
  const standing = new Map<number, string>();
  const add = (x: number, y: number, label: string): void => {
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE || terrainAt(terrain, x, y) === "1") return;
    const index = y * SIZE + x;
    const existing = standing.get(index);
    standing.set(index, existing ? `${existing} / ${label}` : label);
  };
  analysis.sources.forEach((source, index) => {
    const label = `${sourceLabel(index, analysis.sources.length)} harvest spot`;
    for (const [dx, dy] of NEIGHBORS_8) add(source.x + dx, source.y + dy, label);
  });
  if (analysis.controller) {
    for (const [dx, dy] of NEIGHBORS_8) add(analysis.controller.x + dx, analysis.controller.y + dy, "controller upgrade spot");
  }
  return standing;
};

const standingCell = (terrain: string, field: DistanceField, target: { x: number; y: number }): { x: number; y: number } | null => {
  let best: { x: number; y: number } | null = null;
  let bestCost = INFINITY;
  for (const [dx, dy] of NEIGHBORS_8) {
    const x = target.x + dx;
    const y = target.y + dy;
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE || terrainAt(terrain, x, y) === "1") continue;
    const cost = field.distances[y * SIZE + x];
    if (cost < bestCost) {
      bestCost = cost;
      best = { x, y };
    }
  }
  return best;
};

// Road value is expressed in creep fatigue units, not PathFinder cost: without a
// road a move costs 2 fatigue on plain, 10 on swamp; a road tile costs 1. So a
// swamp road tile saves 9 fatigue per traversal, a plain tile saves 1. Ties are
// broken by straight-run length (sustained traffic), matching the priority in
// the task. The score is a ranking number only, not a speed prediction.
const roadSuggestionsFor = (terrain: string, cells: Array<{ x: number; y: number }>, standing: Map<number, string>): RoadSuggestion[] => {
  const moves = cells.length - 1;
  const directions: Array<[number, number]> = [];
  for (let index = 0; index < moves; index += 1) {
    directions.push([Math.sign(cells[index + 1].x - cells[index].x), Math.sign(cells[index + 1].y - cells[index].y)]);
  }

  const runLengths = Array.from({ length: cells.length }, () => 0);
  let index = 0;
  while (index < moves) {
    let end = index;
    while (end + 1 < moves && directions[end + 1][0] === directions[index][0] && directions[end + 1][1] === directions[index][1]) end += 1;
    const length = end - index + 1;
    if (length >= 3) {
      for (let cell = index; cell <= end + 1; cell += 1) runLengths[cell] = Math.max(runLengths[cell], length);
    }
    index = end + 1;
  }

  const candidates: Array<{ order: number; suggestion: RoadSuggestion }> = [];
  for (let cell = 1; cell < cells.length; cell += 1) {
    const { x, y } = cells[cell];
    const char = terrainAt(terrain, x, y);
    if (char === "1") continue;
    const swamp = char === "2";
    const fatigueSaved = swamp ? 9 : 1;
    const straightRun = runLengths[cell];
    const standingTile = standing.get(y * SIZE + x) ?? null;
    const score = fatigueSaved * 10 + Math.min(straightRun, 9);
    const reasons = [`${swamp ? "swamp" : "plain"}: fatigue ${swamp ? 10 : 2}→1 with road (saves ${fatigueSaved}/move)`];
    if (straightRun >= 3) reasons.push(`part of a ${straightRun}-move straight run`);
    if (standingTile) reasons.push(`also ${standingTile}`);
    candidates.push({
      order: cell,
      suggestion: { x, y, terrain: swamp ? "swamp" : "plain", score, fatigueSaved, straightRun, standingTile, reason: reasons.join("; ") },
    });
  }

  candidates.sort((a, b) => b.suggestion.score - a.suggestion.score || b.suggestion.fatigueSaved - a.suggestion.fatigueSaved || a.order - b.order);
  return candidates.slice(0, 5).map((candidate) => candidate.suggestion);
};

interface PathData {
  spawn: SpawnSummary;
  profiles: PathProfile[];
}

const buildPathProfiles = (analysis: RoomAnalysis, terrain: string): PathData => {
  const spawn = analysis.spawns[0];
  if (!spawn) {
    throw new Error(`${analysis.room}: cache has no spawn coordinates; re-run: bun run map:pull --current --max-age-hours 0`);
  }
  const field = pathDistances(terrain, spawn);
  const standing = buildStandingMap(analysis, terrain);
  const targets: Array<{ label: string; x: number; y: number }> = analysis.sources.map((source, index) => ({
    label: sourceLabel(index, analysis.sources.length),
    x: source.x,
    y: source.y,
  }));
  if (analysis.controller) targets.push({ label: "controller", x: analysis.controller.x, y: analysis.controller.y });

  const profiles: PathProfile[] = [];
  for (const target of targets) {
    const stand = standingCell(terrain, field, target);
    if (!stand) throw new Error(`${analysis.room}: no walkable tile adjacent to ${target.label} (${target.x},${target.y})`);
    const distance = field.distances[stand.y * SIZE + stand.x];
    if (distance >= INFINITY) throw new Error(`${analysis.room}: ${target.label} (${target.x},${target.y}) is unreachable from spawn (${spawn.x},${spawn.y})`);
    const cells = reconstructPath(field.previous, stand);
    let plainCells = 0;
    let swampCells = 0;
    let fatigueWithoutRoads = 0;
    const standingCells: Array<{ x: number; y: number; label: string }> = [];
    for (const [index, cell] of cells.entries()) {
      const char = terrainAt(terrain, cell.x, cell.y);
      if (char === "2") swampCells += 1;
      else plainCells += 1;
      if (index > 0) fatigueWithoutRoads += char === "2" ? 10 : 2;
      const label = standing.get(cell.y * SIZE + cell.x);
      if (label) standingCells.push({ x: cell.x, y: cell.y, label });
    }
    profiles.push({
      label: target.label,
      target: { x: target.x, y: target.y },
      standingTile: stand,
      cells,
      cost: distance,
      steps: cells.length - 1,
      plainCells,
      swampCells,
      fatigueWithoutRoads,
      standingCells,
      roadSuggestions: roadSuggestionsFor(terrain, cells, standing),
    });
  }

  return { spawn, profiles };
};

const printPaths = (room: string, data: PathData): void => {
  console.log(`Path profiles — ${room} (spawn (${data.spawn.x},${data.spawn.y}))`);
  console.log("  PathFinder cost model: plain 1 / swamp 5 / wall blocked, 8-directional; each target is a walkable tile adjacent to the object.");
  console.log("  Speed caveat: PathFinder cost is NOT creep speed. Fatigue per move is plain 2 / swamp 10 / road 1; each MOVE part removes 2 fatigue.");
  console.log(
    "  Road suggestions below are ranked by fatigue saved per traversal, then straight-run length; the score is a ranking value, not a speed forecast.",
  );
  console.log("  Coordinate note: terrain uses y*50+x; natural objects may sit on wall tiles, so paths end on an adjacent walkable tile.");
  for (const profile of data.profiles) {
    console.log("");
    console.log(
      `  spawn (${data.spawn.x},${data.spawn.y}) → ${profile.label} (${profile.target.x},${profile.target.y}); stand at (${profile.standingTile.x},${profile.standingTile.y})`,
    );
    console.log(
      `    cost ${profile.cost}, steps ${profile.steps}, plain cells ${profile.plainCells}, swamp cells ${profile.swampCells}, fatigue without roads ${profile.fatigueWithoutRoads}`,
    );
    console.log(`    cells: ${profile.cells.map((cell) => `(${cell.x},${cell.y})`).join(" ")}`);
    if (profile.standingCells.length > 0) {
      console.log(`    standing tiles on path: ${profile.standingCells.map((cell) => `(${cell.x},${cell.y}) ${cell.label}`).join("; ")}`);
    }
    console.log("    road suggestions (top 5):");
    for (const [index, suggestion] of profile.roadSuggestions.entries()) {
      console.log(`      ${index + 1}. (${suggestion.x},${suggestion.y}) ${suggestion.terrain} — score ${suggestion.score}: ${suggestion.reason}`);
    }
  }
};

const describeController = (controller: ControllerSummary | null): string => {
  if (!controller) return "none";
  const owner = controller.user ?? "neutral";
  return `${owner}, level ${controller.level ?? "?"}, at (${controller.x},${controller.y})`;
};

// ASCII map: terrain base with object markers. Lowercase markers highlight an
// object standing on a wall tile (normal for natural sources/controller/mineral).
const renderMap = (analysis: RoomAnalysis, terrain: string): string[] => {
  const grid: string[][] = [];
  for (let y = 0; y < SIZE; y += 1) {
    const row: string[] = [];
    for (let x = 0; x < SIZE; x += 1) row.push(TERRAIN_SYMBOL[terrainAt(terrain, x, y)] ?? "?");
    grid.push(row);
  }

  const mark = (x: number, y: number, symbol: string): void => {
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
    grid[y][x] = grid[y][x] === "#" ? symbol.toLowerCase() : symbol;
  };

  for (const source of analysis.sources) mark(source.x, source.y, "S");
  if (analysis.controller) mark(analysis.controller.x, analysis.controller.y, "C");
  if (analysis.mineral) mark(analysis.mineral.x, analysis.mineral.y, "M");
  mark(analysis.start[0], analysis.start[1], "@");

  const header = "    " + Array.from({ length: SIZE }, (_, index) => (index % 10 === 0 ? String(index / 10) : " ")).join("");
  const lines = [header];
  for (const [y, row] of grid.entries()) lines.push(`${padLeft(y, 3)} ${row.join("")}`);
  return lines;
};

const printDetail = (analysis: RoomAnalysis, terrain: string): void => {
  console.log(
    `${analysis.room} — ${analysis.sources.length} source(s), controller ${analysis.controller ? "yes" : "no"}, mineral ${analysis.mineral ? "yes" : "no"}`,
  );
  console.log(`  cached: ${analysis.fetchedAt}`);
  console.log(
    `  Terrain: wall ${analysis.terrain.wall} (${percent(analysis.terrain.wallRatio)}), swamp ${analysis.terrain.swamp} (${percent(analysis.terrain.swampRatio)}), plain ${analysis.terrain.plain} (${percent(analysis.terrain.plainRatio)})`,
  );
  const sources = analysis.sources.map((source) => `(${source.x},${source.y})${source.energyCapacity === null ? "" : ` ${source.energyCapacity}`}`).join(", ");
  console.log(`  Sources: ${analysis.sources.length}${sources ? ` — ${sources}` : ""}`);
  console.log(`  Controller: ${describeController(analysis.controller)}`);
  console.log(`  Mineral: ${analysis.mineral ? `${analysis.mineral.mineralType ?? "?"} at (${analysis.mineral.x},${analysis.mineral.y})` : "none"}`);
  const startNote = analysis.startAdjusted ? " (center was a wall, moved to nearest walkable)" : "";
  console.log(`  Path origin: (${analysis.start[0]},${analysis.start[1]})${startNote}`);

  console.log("  Exits (boundary cells, plain=1, swamp=2, walls blocked):");
  console.log(`    ${pad("side", 5)}${padLeft("open", 6)}${padLeft("segments", 10)}${padLeft("minCost", 9)}  target`);
  for (const side of SIDES) {
    const stats = analysis.exits[side];
    console.log(
      `    ${pad(side, 5)}${padLeft(stats.openCells, 6)}${padLeft(stats.segments, 10)}${padLeft(stats.minCost ?? "-", 9)}  ${stats.target ? `(${stats.target[0]},${stats.target[1]})` : "-"}`,
    );
  }
  if (analysis.nearestExit) {
    console.log(
      `  Nearest exit: ${analysis.nearestExit.side} cost ${analysis.nearestExit.cost} at (${analysis.nearestExit.target[0]},${analysis.nearestExit.target[1]})`,
    );
  } else {
    console.log("  Nearest exit: none (fully walled)");
  }

  console.log("  Object terrain (natural objects may sit on wall tiles):");
  for (const object of analysis.objectAlignment) {
    console.log(`    ${pad(object.type, 11)}(${object.x},${object.y})  y*50+x=${object.terrainAt}`);
  }

  console.log("");
  console.log("  Map: # wall, ~ swamp, . plain, S source, C controller, M mineral, @ start");
  console.log("       lowercase marker = object sits on wall terrain");
  for (const line of renderMap(analysis, terrain)) console.log(`  ${line}`);
};

const summaryRow = (analysis: RoomAnalysis): string => {
  const controller = analysis.controller ? `L${analysis.controller.level ?? "?"}` : "-";
  const nearest = analysis.nearestExit ? `${analysis.nearestExit.side}:${analysis.nearestExit.cost}` : "-";
  const exits = SIDES.map((side) => padLeft(analysis.exits[side].openCells, 3)).join("");
  return `${pad(analysis.room, 9)}${padLeft(analysis.sources.length, 5)}${padLeft(controller, 5)}${padLeft(percent(analysis.terrain.wallRatio), 8)}${padLeft(percent(analysis.terrain.swampRatio), 8)}${padLeft(percent(analysis.terrain.plainRatio), 8)}${exits}${padLeft(nearest, 9)}`;
};

const printSummary = (analyses: RoomAnalysis[]): void => {
  console.log(
    `  ${pad("room", 9)}${padLeft("src", 5)}${padLeft("ctrl", 5)}${padLeft("wall", 8)}${padLeft("swamp", 8)}${padLeft("plain", 8)}${SIDES.map((side) => padLeft(side, 3)).join("")}${padLeft("nearest", 9)}`,
  );
  for (const analysis of analyses) console.log(`  ${summaryRow(analysis)}`);
};

const loadCache = async (shard: string, room: string): Promise<RoomCache | null> => {
  const file = path.join(".cache", "map", shard, `${room}.json`);
  if (!existsSync(file)) return null;
  return JSON.parse(await readFile(file, "utf8")) as RoomCache;
};

const isRoomCacheFile = (name: string): boolean => name.endsWith(".json") && ROOM_NAME.test(name.slice(0, -5));

const loadCurrentRooms = async (shard: string): Promise<CurrentMetadata> => {
  const file = path.join(".cache", "map", shard, "_current.json");
  if (!existsSync(file)) throw new Error(`No current-room snapshot at ${file}; run: bun run map:pull --shard ${shard} --current`);
  const metadata = JSON.parse(await readFile(file, "utf8")) as CurrentMetadata;
  if (!Array.isArray(metadata.rooms) || metadata.rooms.length === 0)
    throw new Error(`${file} lists no rooms; re-run: bun run map:pull --shard ${shard} --current`);
  return metadata;
};

const loadAllCaches = async (shard: string): Promise<RoomCache[]> => {
  const dir = path.join(".cache", "map", shard);
  if (!existsSync(dir)) return [];
  const caches: RoomCache[] = [];
  for (const name of await readdir(dir)) {
    if (!isRoomCacheFile(name)) continue;
    caches.push(JSON.parse(await readFile(path.join(dir, name), "utf8")) as RoomCache);
  }
  return caches;
};

// Suitability heuristic for --compare: fewer walls, then more sources, then a
// shorter path to an exit. Descriptive only; not a game-rule recommendation.
const compareRooms = (analyses: RoomAnalysis[]): RoomAnalysis[] =>
  [...analyses].sort((a, b) => {
    if (a.terrain.wallRatio !== b.terrain.wallRatio) return a.terrain.wallRatio - b.terrain.wallRatio;
    if (a.sources.length !== b.sources.length) return b.sources.length - a.sources.length;
    return (a.nearestExit?.cost ?? 10_000) - (b.nearestExit?.cost ?? 10_000);
  });

const args = parseArgs(process.argv.slice(2));
let anchorRoom = args.room;
let rooms: string[];
let currentSnapshot: string | null = null;
if (args.current) {
  const current = await loadCurrentRooms(args.shard);
  anchorRoom = current.rooms[0];
  currentSnapshot = current.fetchedAt;
  if (!args.json) console.log(`Current rooms (${args.shard}, snapshot ${current.fetchedAt}): ${current.rooms.join(", ")}`);
  rooms = [...new Set(current.rooms.flatMap((room) => roomSquare(room, args.radius)))];
} else {
  rooms = roomSquare(anchorRoom ?? "", args.radius);
}

const caches: RoomCache[] = [];
const missing: string[] = [];
for (const room of rooms) {
  const cache = await loadCache(args.shard, room);
  if (cache) caches.push(cache);
  else missing.push(room);
}
if (missing.length > 0) {
  const hint = args.current ? `--shard ${args.shard} --current` : `--shard ${args.shard} --room ${anchorRoom} --radius ${args.radius}`;
  throw new Error(`Missing cache for ${missing.join(", ")}; run: bun run map:pull ${hint}`);
}

const analyses = caches.map(analyzeRoom);
const detailCache = caches.find((cache) => cache.room === anchorRoom) ?? caches[0];
const detail = analyses.find((analysis) => analysis.room === detailCache.room) ?? analyses[0];
const comparison = args.compare ? compareRooms((await loadAllCaches(args.shard)).map(analyzeRoom)) : null;
const pathData = args.paths ? buildPathProfiles(detail, detailCache.terrain) : null;

if (args.json) {
  console.log(
    JSON.stringify(
      {
        shard: args.shard,
        generatedAt: new Date().toISOString(),
        anchor: anchorRoom,
        current: args.current,
        currentSnapshot,
        radius: args.radius,
        coordinateNote:
          "Terrain is indexed y*50+x (engine). Natural objects (source/controller/mineral) may sit on wall tiles; objects keep their engine coordinates and paths end on an adjacent walkable tile.",
        rooms: analyses,
        comparison,
        paths: pathData
          ? {
              room: detail.room,
              costModel: "PathFinder: plain 1, swamp 5, wall blocked, 8-directional; targets are walkable tiles adjacent to the object.",
              fatigueNote:
                "PathFinder cost is not creep speed. Fatigue per move without roads: plain 2, swamp 10; road tile 1; each MOVE part removes 2 fatigue.",
              ...pathData,
            }
          : null,
      },
      null,
      2,
    ),
  );
} else {
  const mode = args.current ? "current rooms" : `anchor ${anchorRoom}`;
  console.log(`Map analysis — ${args.shard}, ${mode}, radius ${args.radius} (${analyses.length} room(s))`);
  console.log(
    "Coordinate note: terrain is indexed y*50+x (engine); natural objects (source/controller/mineral) may sit on wall tiles, so paths end on an adjacent walkable tile.",
  );
  console.log("");
  printDetail(detail, detailCache.terrain);
  if (pathData) {
    console.log("");
    printPaths(detail.room, pathData);
  }
  console.log("");
  console.log(`Summary (${analyses.length} room(s)); nearest = path cost from room center to the cheapest exit:`);
  printSummary(analyses);
  if (comparison) {
    console.log("");
    console.log(`Comparison — cached rooms ranked by wall ratio, then sources (${comparison.length} room(s)):`);
    printSummary(comparison.slice(0, 20));
    if (comparison.length > 20) console.log(`  … ${comparison.length - 20} more room(s)`);
  }
}
