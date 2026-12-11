/**
 * Analyze a Screeps MMO room's live snapshot and cached room-history replay.
 *
 * Usage:
 *   bun run room:analyze -- --room E28S57
 *   bun run room:analyze -- --room E28S57 --shard shard3 --chunks 6 --pull
 *   bun run room:analyze -- --room E27S57 --live-only
 */

import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";

import { pullRoomHistory } from "./history-pull";
import { iterateChunkTicks, type HistoryChunk } from "./room-history";

interface ScreepsConfig {
  token?: string;
  username?: string;
  protocol: string;
  hostname: string;
  port: number;
  path: string;
}

interface AnalyzeOptions {
  room: string;
  shard: string;
  chunks: number;
  historyDir: string;
  pull: boolean;
  liveOnly: boolean;
  historyOnly: boolean;
}

interface CreepActivity {
  name: string;
  body: string;
  ticks: number;
  moved: number;
  upgraded: number;
  harvested: number;
  idleTicks: number;
  firstTick: number;
  lastTick: number;
  positions: Map<string, number>;
}

interface StructureEnergyStats {
  min: number;
  max: number;
  sum: number;
  count: number;
  zeroTicks: number;
  under100: number;
}

const DEFAULT_SHARD = "shard3";
const DEFAULT_CHUNKS = 5;
const DEFAULT_HISTORY_DIR = ".cache/room-history";

function printUsage(): void {
  console.log(`Usage: bun run room:analyze -- --room <ROOM> [options]

Options:
  --room <name>      Target room name, e.g. E28S57 (required)
  --shard <name>     Shard name (default: ${DEFAULT_SHARD})
  --chunks <n>       Number of latest cached history chunks to analyze (default: ${DEFAULT_CHUNKS})
  --dir <path>       History cache root directory (default: ${DEFAULT_HISTORY_DIR})
  --pull             Pull latest history chunks before analyzing
  --live-only        Only print live room snapshot
  --history-only     Only analyze cached history replay
  --help             Show this help message`);
}

function parseArgs(argv: string[]): AnalyzeOptions | null {
  let room = "";
  let shard = DEFAULT_SHARD;
  let chunks = DEFAULT_CHUNKS;
  let historyDir = DEFAULT_HISTORY_DIR;
  let pull = false;
  let liveOnly = false;
  let historyOnly = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      printUsage();
      return null;
    }
    if (arg === "--room") room = argv[++i] ?? "";
    else if (arg === "--shard") shard = argv[++i] ?? "";
    else if (arg === "--chunks") {
      const raw = argv[++i];
      if (!raw || !/^\d+$/.test(raw) || Number(raw) < 1) throw new Error(`Invalid --chunks value: ${raw ?? "(missing)"}`);
      chunks = Number(raw);
    } else if (arg === "--dir") historyDir = argv[++i] ?? "";
    else if (arg === "--pull") pull = true;
    else if (arg === "--live-only") liveOnly = true;
    else if (arg === "--history-only") historyOnly = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  if (!room) throw new Error("Missing required option: --room <ROOM>");
  if (liveOnly && historyOnly) throw new Error("Cannot combine --live-only and --history-only");
  return { room: room.toUpperCase(), shard, chunks, historyDir, pull, liveOnly, historyOnly };
}

function formatBody(body: Array<{ type: string }> | undefined): string {
  if (!body || body.length === 0) return "?";
  const counts: Record<string, number> = {};
  for (const part of body) counts[part.type] = (counts[part.type] ?? 0) + 1;
  return Object.entries(counts)
    .map(([type, count]) => `${count}${type[0].toUpperCase()}`)
    .join("");
}

async function printLiveSnapshot(room: string, shard: string): Promise<void> {
  const configs = JSON.parse(await readFile("screeps.json", "utf8")) as Record<string, ScreepsConfig>;
  const cfg = configs.default;
  if (!cfg?.token) throw new Error('screeps.json missing "default" destination or token');

  const base = `${cfg.protocol}://${cfg.hostname}:${cfg.port}${cfg.path.endsWith("/") ? cfg.path : `${cfg.path}/`}`;
  const headers: Record<string, string> = { "X-Token": cfg.token };
  if (cfg.username) headers["X-Username"] = cfg.username;

  async function api<T>(endpoint: string): Promise<T> {
    const res = await fetch(`${base}${endpoint}`, { headers, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`${endpoint} failed with HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  const [timeRes, objsRes, memRes] = await Promise.all([
    api<{ ok: 1; time: number }>(`api/game/time?shard=${encodeURIComponent(shard)}`),
    api<{ ok: 1; objects: Array<Record<string, unknown>> }>(`api/game/room-objects?room=${encodeURIComponent(room)}&shard=${encodeURIComponent(shard)}`),
    api<{ ok: 1; data: string }>(`api/user/memory?shard=${encodeURIComponent(shard)}`),
  ]);

  const memData = (
    memRes.data.startsWith("gz:") ? JSON.parse(gunzipSync(Buffer.from(memRes.data.slice(3), "base64")).toString("utf8")) : JSON.parse(memRes.data)
  ) as { creeps?: Record<string, Record<string, unknown>> };
  const creepMems = memData.creeps ?? {};
  const now = timeRes.time;
  const objs = objsRes.objects ?? [];

  console.log(`=== ${room} LIVE SNAPSHOT (${shard}, tick ${now}) ===`);
  const creeps = objs.filter((o) => o.type === "creep");
  console.log(`\n-- Creeps (${creeps.length}) --`);
  for (const c of creeps.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? "")))) {
    const name = String(c.name ?? "");
    const m = creepMems[name] ?? {};
    const body = c.body as Array<{ type: string }> | undefined;
    const ttl = typeof c.ageTime === "number" ? c.ageTime - now : "?";
    console.log(
      `${name} | body=${formatBody(body)} (${body?.length ?? 0}p) | ttl=${ttl} | pos=(${c.x},${c.y}) | store=${JSON.stringify(c.store ?? {})} | job=${String(m.logisticsJob ?? "-")}`,
    );
  }

  const keyTypes = new Set(["spawn", "storage", "container", "tower", "controller", "source"]);
  const structs = objs.filter((o) => keyTypes.has(String(o.type)));
  console.log("\n-- Key Structures --");
  for (const s of structs) {
    const store = s.store as Record<string, unknown> | undefined;
    const energy = store?.energy ?? s.energy ?? "-";
    const cap = s.storeCapacity ?? (s.storeCapacityResource as Record<string, unknown> | undefined)?.energy ?? s.energyCapacity ?? "-";
    const spawning = s.spawning as { name: string; remainingTime: number } | undefined;
    const extra = spawning ? ` spawning=${spawning.name}(rem=${spawning.remainingTime})` : "";
    console.log(`${s.type} @(${s.x},${s.y}) | energy=${energy}/${cap} | hits=${s.hits ?? "-"}/${s.hitsMax ?? "-"}${extra}`);
  }

  const sites = objs.filter((o) => o.type === "constructionSite");
  const drops = objs.filter((o) => o.type === "energy" || o.type === "resource" || o.type === "tombstone");
  console.log(`\n-- ConstructionSites (${sites.length}), Drops/Tombstones (${drops.length}) --`);
  for (const d of drops) console.log(`  ${d.type} @(${d.x},${d.y}) amount=${d.amount ?? JSON.stringify(d.store)}`);
}

async function printHistorySummary(options: AnalyzeOptions): Promise<void> {
  const roomDir = path.join(options.historyDir, options.shard, options.room);
  if (!existsSync(roomDir)) {
    console.log(`\nNo cached history found at ${roomDir}. Re-run with --pull to download.`);
    return;
  }
  const files = readdirSync(roomDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .slice(-options.chunks);
  if (files.length === 0) {
    console.log(`\nNo history chunk files found in ${roomDir}.`);
    return;
  }

  const creepStats = new Map<string, CreepActivity>();
  const structStats = new Map<string, StructureEnergyStats>();
  const prevPos = new Map<string, string>();
  const prevTowerEnergy = new Map<string, number>();
  const towerRefills: Array<{ tick: number; tower: string; delta: number }> = [];
  let totalTicks = 0;

  for (const file of files) {
    const chunk = JSON.parse(await readFile(path.join(roomDir, file), "utf8")) as HistoryChunk;
    for (const frame of iterateChunkTicks(chunk)) {
      if (!frame.state || typeof frame.state !== "object") continue;
      totalTicks += 1;
      const { tick, state } = frame;
      for (const [id, obj] of Object.entries(state)) {
        if (!obj || typeof obj !== "object") continue;
        if (obj.type === "creep") {
          const name = String(obj.name ?? id);
          let st = creepStats.get(name);
          if (!st) {
            st = {
              name,
              body: formatBody(obj.body as Array<{ type: string }> | undefined),
              ticks: 0,
              moved: 0,
              upgraded: 0,
              harvested: 0,
              idleTicks: 0,
              firstTick: tick,
              lastTick: tick,
              positions: new Map(),
            };
            creepStats.set(name, st);
          }
          st.ticks += 1;
          st.lastTick = tick;
          const pos = `${obj.x},${obj.y}`;
          const moved = prevPos.has(name) && prevPos.get(name) !== pos;
          if (moved) st.moved += 1;
          prevPos.set(name, pos);
          st.positions.set(pos, (st.positions.get(pos) ?? 0) + 1);

          const al = (obj.actionLog ?? {}) as Record<string, unknown>;
          const didUpgrade = Boolean(al.upgradeController);
          const didHarvest = Boolean(al.harvest);
          if (didUpgrade) st.upgraded += 1;
          if (didHarvest) st.harvested += 1;
          if (!moved && !didUpgrade && !didHarvest && !al.transferEnergy && !al.withdraw && !al.build && !al.repair && !al.pickup) {
            st.idleTicks += 1;
          }
        } else if (obj.type === "container" || obj.type === "storage" || obj.type === "tower") {
          const key = `${obj.type}@${obj.x},${obj.y}`;
          const store = obj.store as Record<string, unknown> | undefined;
          const energy = Number(store?.energy ?? obj.energy ?? 0);
          let ss = structStats.get(key);
          if (!ss) {
            ss = { min: energy, max: energy, sum: 0, count: 0, zeroTicks: 0, under100: 0 };
            structStats.set(key, ss);
          }
          ss.min = Math.min(ss.min, energy);
          ss.max = Math.max(ss.max, energy);
          ss.sum += energy;
          ss.count += 1;
          if (energy === 0) ss.zeroTicks += 1;
          if (energy < 100) ss.under100 += 1;
          if (obj.type === "tower") {
            const prev = prevTowerEnergy.get(key);
            if (prev !== undefined && energy > prev) towerRefills.push({ tick, tower: key, delta: energy - prev });
            prevTowerEnergy.set(key, energy);
          }
        }
      }
    }
  }

  console.log(`\n=== ${options.room} HISTORY REPLAY (${files.join(", ")}, ${totalTicks} ticks) ===`);
  console.log("\n-- Creep Activity --");
  for (const st of [...creepStats.values()].sort((a, b) => a.name.localeCompare(b.name))) {
    const topPos = [...st.positions.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([p, n]) => `(${p}):${n}`)
      .join(" ");
    const idlePct = ((st.idleTicks / st.ticks) * 100).toFixed(1);
    console.log(
      `${st.name} [${st.body}] | ticks=${st.ticks} (${st.firstTick}..${st.lastTick}) | move=${st.moved} upg=${st.upgraded} harv=${st.harvested} | idle=${st.idleTicks} (${idlePct}%) | topPos=${topPos}`,
    );
  }

  console.log("\n-- Structure Energy --");
  for (const [key, ss] of [...structStats.entries()].sort()) {
    const avg = (ss.sum / ss.count).toFixed(0);
    console.log(`${key} | min=${ss.min} avg=${avg} max=${ss.max} | zero=${ss.zeroTicks}t (<100: ${ss.under100}t) / ${ss.count}t`);
  }

  if (towerRefills.length > 0) {
    console.log(`\n-- Recent Tower Refills (${towerRefills.length}) --`);
    for (const e of towerRefills.slice(-15)) console.log(`  tick ${e.tick}: ${e.tower} +${e.delta}`);
  }
}

if (import.meta.main) {
  const options = parseArgs(process.argv.slice(2));
  if (options) {
    if (options.pull && !options.liveOnly) {
      await pullRoomHistory({
        shard: options.shard,
        room: options.room,
        outDir: options.historyDir,
        chunks: options.chunks,
        concurrency: 4,
        force: false,
      });
    }
    if (!options.historyOnly) await printLiveSnapshot(options.room, options.shard);
    if (!options.liveOnly) await printHistorySummary(options);
  }
}
