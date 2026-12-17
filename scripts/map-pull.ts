/**
 * Pull Screeps room terrain (and a compact object summary) into the local cache.
 *
 * Cache layout: `.cache/map/<shard>/<room>.json`
 *   {
 *     shard, room, fetchedAt,
 *     terrain: "<2500 chars>",            // encoded=1, index = y*50+x
 *     objects: {
 *       sources: [{ x, y, energyCapacity }],
 *       controller: { x, y, level, user, reservation } | null,
 *       mineral: { x, y, mineralType } | null,
 *       counts: { [objectType]: number }
 *     }
 *   }
 *
 * Terrain encoding (official API `?encoded=1`): "0" plain, "1" wall, "2" swamp,
 * row-major (`y * 50 + x`). `/api/game/room-objects` uses the same engine grid;
 * natural objects (source/controller/mineral) may sit on wall tiles.
 *
 * Usage:
 *   bun scripts/map-pull.ts                        # current rooms + radius 1
 *   bun scripts/map-pull.ts --current [--radius N] # rooms from /api/user/overview
 *   bun scripts/map-pull.ts --room W22N19 [--radius N]
 *   bun scripts/map-pull.ts --all                  # prints the plan only
 *   bun scripts/map-pull.ts --all --yes            # full snapshot (not recommended)
 *
 * Incremental: a cache file younger than `--max-age-hours` (default 24) is
 * skipped; stale or missing rooms (including missing neighbors) are fetched.
 * `--force` refetches everything in scope.
 *
 * The default token from screeps.json is used as `X-Token`; it is never printed.
 */

import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

interface ScreepsConfig {
  token?: string;
  username?: string;
  protocol: string;
  hostname: string;
  port: number;
  path: string;
}

interface TerrainResponse {
  ok: 1;
  terrain?: Array<{ room?: string; terrain?: string }>;
  error?: string;
}

interface RoomObjectsResponse {
  ok: 1;
  objects?: RoomObject[];
  error?: string;
}

interface OverviewResponse {
  ok: 1;
  shards?: Record<string, { rooms?: unknown[] }>;
  error?: string;
}

interface RoomObject {
  type: string;
  x: number;
  y: number;
  level?: number;
  user?: string | null;
  reservation?: { user?: string | null; endTime?: number } | null;
  energyCapacity?: number;
  mineralType?: string;
}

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

interface WorldBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface PullArgs {
  shard: string;
  room: string | null;
  current: boolean;
  radius: number;
  all: boolean;
  yes: boolean;
  force: boolean;
  rate: number;
  maxAgeHours: number;
}

interface CurrentMetadata {
  shard: string;
  fetchedAt: string;
  rooms: string[];
}

// Screeps room-name <-> world coordinates. The engine maps W/E to the negative/
// positive x axis and N/S to the positive/negative y axis:
//   W0 -> -1, W1 -> -2, ... ; E0 -> 0, E1 -> 1, ...
//   N0 -> 0, N1 -> 1, ...    ; S0 -> -1, S1 -> -2, ...
const ROOM_NAME = /^([WE])(\d+)([NS])(\d+)$/;

const roomToXY = (room: string): { x: number; y: number } | null => {
  const match = ROOM_NAME.exec(room.toUpperCase());
  if (!match) return null;
  const hNumber = Number(match[2]);
  const vNumber = Number(match[4]);
  const x = match[1] === "W" ? -hNumber - 1 : hNumber;
  const y = match[3] === "S" ? -vNumber - 1 : vNumber;
  return { x, y };
};

const xyToRoom = (x: number, y: number): string => {
  const horizontal = x < 0 ? `W${-x - 1}` : `E${x}`;
  const vertical = y < 0 ? `S${-y - 1}` : `N${y}`;
  return `${horizontal}${vertical}`;
};

// Known shard3 extents, verified against /api/game/room-terrain (W60/E60/N60/S60
// valid, W61/E61/N61/S61 "invalid room"). 122 vectors per axis => 14,884 rooms.
const WORLD_BOUNDS: Record<string, WorldBounds> = {
  shard3: { minX: -61, maxX: 60, minY: -61, maxY: 60 },
};

const USAGE = `Usage:
  bun scripts/map-pull.ts                          # current rooms + radius 1
  bun scripts/map-pull.ts --current [--radius N]
  bun scripts/map-pull.ts --room <room> [--radius N]
  bun scripts/map-pull.ts --all [--yes]

Options:
  --shard <name>         Screeps shard (default: shard3)
  --current              Rooms from /api/user/overview (default when --room is omitted)
  --room <room>          Anchor room, e.g. W22N19
  --radius <N>           Square radius (current default: 1; --room default: 0)
  --max-age-hours <n>    Cache freshness window in hours (default: 24; 0 = always refetch)
  --force                Refetch every room in scope regardless of age
  --all                  Full shard snapshot; not recommended (~41h / ~40 MiB); needs --yes
  --yes                  Confirm --all (without it, only the plan is printed)
  --rate <N>             Requests per second (default: 5)
`;

const parseArgs = (argv: string[]): PullArgs => {
  const args: PullArgs = { shard: "shard3", room: null, current: false, radius: -1, all: false, yes: false, force: false, rate: 5, maxAgeHours: 24 };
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
      case "--max-age-hours": {
        const raw = Number(next());
        if (!Number.isFinite(raw) || raw < 0) throw new Error(`--max-age-hours must be a non-negative number\n\n${USAGE}`);
        args.maxAgeHours = raw;
        break;
      }
      case "--rate": {
        const raw = Number(next());
        if (!Number.isFinite(raw) || raw <= 0) throw new Error(`--rate must be a positive number\n\n${USAGE}`);
        args.rate = raw;
        break;
      }
      case "--all":
        args.all = true;
        break;
      case "--yes":
        args.yes = true;
        break;
      case "--force":
        args.force = true;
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

  if (args.all) {
    if (args.room || args.current) throw new Error(`--all cannot be combined with --room/--current\n\n${USAGE}`);
    return args;
  }
  if (args.room) {
    if (args.current) throw new Error(`--room and --current are mutually exclusive\n\n${USAGE}`);
    if (args.radius < 0) args.radius = 0;
    return args;
  }
  // Default path: current room(s) plus a 3x3 neighborhood.
  args.current = true;
  if (args.radius < 0) args.radius = 1;
  return args;
};

const sleep = (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
};

const configs = JSON.parse(await readFile("screeps.json", "utf8")) as Record<string, ScreepsConfig>;
const config = configs.default;
if (!config) throw new Error('screeps.json has no "default" destination');
if (!config.token) throw new Error('Destination "default" has no token');

const base = `${config.protocol}://${config.hostname}:${config.port}${config.path.endsWith("/") ? config.path : `${config.path}/`}`;
const headers: Record<string, string> = {
  "X-Token": config.token,
  ...(config.username ? { "X-Username": config.username } : {}),
};

const args = parseArgs(process.argv.slice(2));
const intervalMs = 1000 / args.rate;
let lastRequestAt = 0;

const throttle = async (): Promise<void> => {
  const wait = lastRequestAt + intervalMs - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
};

const retryDelayMs = (attempt: number, response: Response): number => {
  const backoff = Math.min(60_000, 1000 * 2 ** attempt);
  const retryAfter = Number(response.headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.max(backoff, retryAfter * 1000);
  const reset = Number(response.headers.get("x-ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) {
    const untilReset = reset * 1000 - Date.now();
    if (untilReset > 0) return Math.max(backoff, Math.min(60_000, untilReset));
  }
  return backoff;
};

const requestJson = async <T>(path: string, retries = 3): Promise<T> => {
  let lastError = "";
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    await throttle();
    try {
      const response = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(30_000) });
      const body = await response.text();
      if (response.ok) {
        let parsed: T & { error?: string };
        try {
          parsed = JSON.parse(body) as T & { error?: string };
        } catch (error) {
          throw new Error(`${path} returned non-JSON (HTTP ${response.status}): ${body.slice(0, 400)}`, { cause: error });
        }
        if (parsed.error) throw new Error(`${path} returned API error: ${parsed.error}`);
        return parsed;
      }
      lastError = `${path} failed with HTTP ${response.status}: ${body.slice(0, 400)}`;
      const retryable = response.status === 429 || response.status >= 500;
      if (!retryable || attempt === retries) throw new Error(lastError);
      const delay = retryDelayMs(attempt, response);
      console.error(`  retry ${attempt + 1}/${retries} in ${Math.round(delay / 1000)}s: ${lastError}`);
      await sleep(delay);
    } catch (error) {
      // Network/timeouts are retryable; API/parse errors were already wrapped and thrown.
      if (error instanceof Error && error.message.startsWith(path)) throw error;
      lastError = error instanceof Error ? error.message : String(error);
      if (attempt === retries) throw new Error(`${path} failed after ${retries} retries: ${lastError}`, { cause: error });
      const delay = Math.min(60_000, 1000 * 2 ** attempt);
      console.error(`  retry ${attempt + 1}/${retries} in ${Math.round(delay / 1000)}s: ${lastError}`);
      await sleep(delay);
    }
  }
  throw new Error(`${path} failed: ${lastError}`);
};

const summarizeObjects = (objects: RoomObject[]): ObjectSummary => {
  const sources: SourceSummary[] = [];
  const spawns: SpawnSummary[] = [];
  const counts: Record<string, number> = {};
  let controller: ControllerSummary | null = null;
  let mineral: MineralSummary | null = null;

  for (const object of objects) {
    counts[object.type] = (counts[object.type] ?? 0) + 1;
    if (object.type === "source") {
      sources.push({ x: object.x, y: object.y, energyCapacity: object.energyCapacity ?? null });
    } else if (object.type === "spawn") {
      spawns.push({ x: object.x, y: object.y });
    } else if (object.type === "controller") {
      controller = {
        x: object.x,
        y: object.y,
        level: object.level ?? null,
        user: object.user ?? null,
        reservation: object.reservation?.user ?? null,
      };
    } else if (object.type === "mineral") {
      mineral = { x: object.x, y: object.y, mineralType: object.mineralType ?? null };
    }
  }

  sources.sort((a, b) => a.y - b.y || a.x - b.x);
  spawns.sort((a, b) => a.y - b.y || a.x - b.x);
  return { sources, controller, mineral, spawns, counts };
};

const fetchRoom = async (shard: string, room: string): Promise<RoomCache> => {
  const shardParam = encodeURIComponent(shard);
  const roomParam = encodeURIComponent(room);
  const terrainResponse = await requestJson<TerrainResponse>(`api/game/room-terrain?room=${roomParam}&shard=${shardParam}&encoded=1`);
  const terrain = terrainResponse.terrain?.[0]?.terrain;
  if (typeof terrain !== "string" || terrain.length !== 2500) {
    throw new Error(`room-terrain for ${room} returned an unexpected terrain payload (length ${terrain?.length ?? "none"})`);
  }
  const objectsResponse = await requestJson<RoomObjectsResponse>(`api/game/room-objects?room=${roomParam}&shard=${shardParam}`);
  const objects = summarizeObjects(objectsResponse.objects ?? []);
  return { shard, room, fetchedAt: new Date().toISOString(), terrain, objects };
};

const roomNameOf = (entry: unknown): string | null => {
  if (typeof entry === "string") return entry.toUpperCase();
  if (entry && typeof entry === "object") {
    const record = entry as { room?: unknown; name?: unknown };
    if (typeof record.room === "string") return record.room.toUpperCase();
    if (typeof record.name === "string") return record.name.toUpperCase();
  }
  return null;
};

const fetchOwnedRooms = async (shard: string): Promise<string[]> => {
  const response = await requestJson<OverviewResponse>(`api/user/overview?shard=${encodeURIComponent(shard)}`);
  const rooms = (response.shards?.[shard]?.rooms ?? []).map(roomNameOf).filter((room): room is string => room !== null && ROOM_NAME.test(room));
  const unique = [...new Set(rooms)];
  if (unique.length === 0) throw new Error(`No owned rooms reported for ${shard}; pass --room instead`);
  return unique;
};

const cacheDir = path.join(".cache", "map", args.shard);
const currentFile = path.join(cacheDir, "_current.json");
const cacheFile = (room: string): string => path.join(cacheDir, `${room}.json`);
const isRoomCacheFile = (name: string): boolean => name.endsWith(".json") && ROOM_NAME.test(name.slice(0, -5));

const formatAge = (mtimeMs: number): string => {
  const hours = (Date.now() - mtimeMs) / 3_600_000;
  if (hours < 0.1) return "<0.1h";
  if (hours < 1) return `${Math.round(hours * 60)}m`;
  return `${hours.toFixed(1)}h`;
};

const dedupe = (rooms: string[]): string[] => [...new Set(rooms)];

const roomSquare = (anchor: string, radius: number): string[] => {
  const xy = roomToXY(anchor);
  if (!xy) throw new Error(`Invalid room name: ${anchor}`);
  const rooms: string[] = [];
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      rooms.push(xyToRoom(xy.x + dx, xy.y + dy));
    }
  }
  return rooms;
};

const shardRooms = (shard: string): string[] => {
  const bounds = WORLD_BOUNDS[shard];
  if (!bounds) throw new Error(`No known world bounds for ${shard}; use --room/--radius or add bounds to WORLD_BOUNDS`);
  const rooms: string[] = [];
  for (let y = bounds.minY; y <= bounds.maxY; y += 1) {
    for (let x = bounds.minX; x <= bounds.maxX; x += 1) rooms.push(xyToRoom(x, y));
  }
  return rooms;
};

const humanBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
};

const humanDuration = (seconds: number): string => {
  if (seconds < 60) return `${Math.round(seconds)}s`;
  if (seconds < 3600) return `${(seconds / 60).toFixed(1)}min`;
  return `${(seconds / 3600).toFixed(2)}h`;
};

const estimateCacheBytes = async (): Promise<{ average: number; source: "measured" | "estimated" }> => {
  if (existsSync(cacheDir)) {
    const files = (await readdir(cacheDir)).filter(isRoomCacheFile);
    let total = 0;
    for (const file of files) {
      try {
        total += (await stat(path.join(cacheDir, file))).size;
      } catch {
        // Ignore files disappearing mid-scan; the estimate is best-effort.
      }
    }
    if (files.length > 0 && total > 0) return { average: total / files.length, source: "measured" };
  }
  return { average: 3_500, source: "estimated" };
};

const printPlan = async (rooms: string[]): Promise<void> => {
  const { average, source } = await estimateCacheBytes();
  // Two HTTP calls per room: encoded terrain + room objects.
  const requests = rooms.length * 2;
  const nominalSeconds = requests / args.rate;
  // Official limits: GET room-terrain 360/hour, global 120/minute.
  const terrainLimitedSeconds = (rooms.length / 360) * 3600;
  const globalLimitedSeconds = (requests / 120) * 60;
  const effectiveSeconds = Math.max(nominalSeconds, terrainLimitedSeconds, globalLimitedSeconds);

  console.log(`Map pull plan — ${args.shard}`);
  console.log(`  WARNING: full snapshot is not recommended for daily use: ~41.3h / ~40 MiB (room-terrain limit 360/hour).`);
  console.log(
    `  World bounds: x ${WORLD_BOUNDS[args.shard]?.minX ?? "?"}..${WORLD_BOUNDS[args.shard]?.maxX ?? "?"}, y ${WORLD_BOUNDS[args.shard]?.minY ?? "?"}..${WORLD_BOUNDS[args.shard]?.maxY ?? "?"}`,
  );
  console.log(`  Rooms: ${rooms.length.toLocaleString("en-US")}`);
  console.log(`  Requests: ${requests.toLocaleString("en-US")} (2 per room: room-terrain encoded=1 + room-objects)`);
  console.log(`  Nominal time at --rate ${args.rate}: ${humanDuration(nominalSeconds)}`);
  console.log(`  API-limit floor: room-terrain 360/hour → ${humanDuration(terrainLimitedSeconds)}; global 120/min → ${humanDuration(globalLimitedSeconds)}`);
  console.log(`  Realistic duration: ${humanDuration(effectiveSeconds)} (terrain endpoint is the bottleneck)`);
  console.log(`  Estimated cache: ${humanBytes(average * rooms.length)} (${humanBytes(average)}/room, ${source})`);
  console.log(`  Destination: ${cacheDir}/<room>.json`);
  console.log("");
  if (rooms.length > 100) {
    console.log("  Refusing to execute a large pull without confirmation: re-run with --all --yes.");
  } else {
    console.log("  Re-run with --yes to execute.");
  }
};

interface PullResult {
  pulled: number;
  skippedFresh: number;
  failed: string[];
  bytes: number;
}

const runPull = async (rooms: string[]): Promise<PullResult> => {
  await mkdir(cacheDir, { recursive: true });
  let pulled = 0;
  let skippedFresh = 0;
  let bytes = 0;
  const failed: string[] = [];

  for (const [index, room] of rooms.entries()) {
    const file = cacheFile(room);
    if (existsSync(file) && !args.force) {
      const mtimeMs = (await stat(file)).mtimeMs;
      const ageMs = Date.now() - mtimeMs;
      if (args.maxAgeHours > 0 && ageMs <= args.maxAgeHours * 3_600_000) {
        skippedFresh += 1;
        console.log(`  [${index + 1}/${rooms.length}] ${room} (age ${formatAge(mtimeMs)}, skipped-fresh)`);
        continue;
      }
    }
    try {
      const cache = await fetchRoom(args.shard, room);
      await writeFile(file, JSON.stringify(cache));
      const size = (await stat(file)).size;
      bytes += size;
      pulled += 1;
      console.log(`  [${index + 1}/${rooms.length}] ${room} → ${file} (${humanBytes(size)}, pulled, age <0.1h)`);
    } catch (error) {
      failed.push(room);
      console.error(`  [${index + 1}/${rooms.length}] ${room} FAILED: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return { pulled, skippedFresh, failed, bytes };
};

if (args.all && !args.yes) {
  await printPlan(shardRooms(args.shard));
  process.exit(0);
}

let rooms: string[];
if (args.all) {
  rooms = shardRooms(args.shard);
} else if (args.current) {
  const owned = await fetchOwnedRooms(args.shard);
  await mkdir(cacheDir, { recursive: true });
  const metadata: CurrentMetadata = { shard: args.shard, fetchedAt: new Date().toISOString(), rooms: owned };
  await writeFile(currentFile, JSON.stringify(metadata));
  console.log(`Current rooms on ${args.shard}: ${owned.join(", ")}`);
  rooms = dedupe(owned.flatMap((room) => roomSquare(room, args.radius)));
} else {
  rooms = roomSquare(args.room ?? "", args.radius);
}

if (args.all) await printPlan(rooms);

console.log(`Pulling ${rooms.length} room(s) into ${cacheDir} (max age ${args.maxAgeHours}h${args.force ? ", force" : ""})`);
const result = await runPull(rooms);

const targetSet = new Set(rooms);
let totalCacheBytes = 0;
let cacheFiles = 0;
let skippedExisting = 0;
if (existsSync(cacheDir)) {
  for (const file of await readdir(cacheDir)) {
    if (!isRoomCacheFile(file)) continue;
    try {
      const fileStat = await stat(path.join(cacheDir, file));
      totalCacheBytes += fileStat.size;
      cacheFiles += 1;
      if (!targetSet.has(file.slice(0, -5))) {
        skippedExisting += 1;
        console.log(`  ${file.slice(0, -5)} (age ${formatAge(fileStat.mtimeMs)}, skipped-existing: cached but out of scope)`);
      }
    } catch {
      // Ignore transient filesystem races.
    }
  }
}

console.log("");
console.log(`Done: ${result.pulled} pulled, ${result.skippedFresh} skipped-fresh, ${skippedExisting} skipped-existing, ${result.failed.length} failed`);
console.log(`Cache: ${cacheDir} (${cacheFiles} file(s), ${humanBytes(totalCacheBytes)})`);
console.log(`Bytes written this run: ${humanBytes(result.bytes)}`);
if (result.failed.length > 0) {
  throw new Error(`${result.failed.length} room(s) failed: ${result.failed.join(", ")}`);
}
