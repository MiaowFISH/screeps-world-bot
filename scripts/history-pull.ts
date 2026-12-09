/**
 * Pull Screeps public server room-history chunks into local cache.
 *
 * Usage:
 *   bun run history:pull -- --room W22N19
 *   bun run history:pull -- --room E1N1 --shard shard3 --chunks 10
 *   bun run history:pull -- --room E1N1 --shard shard3 --ticks 500
 *   bun run history:pull -- --room E1N1 --shard shard3 --from 84750000 --to 84750300
 */

import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { HISTORY_CHUNK_SIZE, alignBaseTime, computeBaseTimes, fetchGameTime, fetchHistoryChunk } from "./room-history";

export interface PullOptions {
  shard: string;
  room: string;
  outDir: string;
  from?: number;
  to?: number;
  chunks?: number;
  ticks?: number;
  concurrency: number;
  force: boolean;
}

export interface PullSummary {
  shard: string;
  room: string;
  outDir: string;
  requested: number;
  downloaded: number;
  cached: number;
  missing: number;
  firstBase: number;
  lastBase: number;
}

const DEFAULT_SHARD = "shard3";
const DEFAULT_OUT_DIR = ".cache/room-history";
const DEFAULT_CHUNKS = 5;
const DEFAULT_CONCURRENCY = 4;

function printUsage(): void {
  console.log(`Usage: bun run history:pull -- --room <ROOM> [options]

Options:
  --room <name>         Target room name, e.g. W22N19 (required)
  --shard <name>        Shard name (default: ${DEFAULT_SHARD})
  --chunks <n>          Number of latest completed chunks to pull (default: ${DEFAULT_CHUNKS})
  --ticks <n>           Pull roughly the latest N ticks (rounded up to 100-tick chunks)
  --from <tick>         Start tick (inclusive, aligned down to 100)
  --to <tick>           End tick (inclusive, aligned down to 100; defaults to latest completed chunk)
  --out <dir>           Output root directory (default: ${DEFAULT_OUT_DIR})
  --concurrency <n>     Max concurrent downloads (default: ${DEFAULT_CONCURRENCY})
  --force               Re-download chunks even if cached locally
  --help                Show this help message`);
}

function parseIntArg(flag: string, raw: string | undefined): number {
  if (!raw || !/^\d+$/.test(raw)) {
    throw new Error(`Option ${flag} expects a non-negative integer, got: ${raw ?? "(missing)"}`);
  }
  return Number(raw);
}

export function parseArgs(argv: string[]): PullOptions | null {
  let shard = DEFAULT_SHARD;
  let room = "";
  let outDir = DEFAULT_OUT_DIR;
  let from: number | undefined;
  let to: number | undefined;
  let chunks: number | undefined;
  let ticks: number | undefined;
  let concurrency = DEFAULT_CONCURRENCY;
  let force = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      printUsage();
      return null;
    }
    if (arg === "--force") {
      force = true;
      continue;
    }
    if (arg === "--room") {
      room = argv[++i] ?? "";
      continue;
    }
    if (arg === "--shard") {
      shard = argv[++i] ?? "";
      continue;
    }
    if (arg === "--out") {
      outDir = argv[++i] ?? "";
      continue;
    }
    if (arg === "--from") {
      from = parseIntArg("--from", argv[++i]);
      continue;
    }
    if (arg === "--to") {
      to = parseIntArg("--to", argv[++i]);
      continue;
    }
    if (arg === "--chunks") {
      chunks = parseIntArg("--chunks", argv[++i]);
      continue;
    }
    if (arg === "--ticks") {
      ticks = parseIntArg("--ticks", argv[++i]);
      continue;
    }
    if (arg === "--concurrency") {
      concurrency = parseIntArg("--concurrency", argv[++i]);
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (!room) {
    throw new Error("Missing required option: --room <ROOM>");
  }
  if (!shard) {
    throw new Error("Missing value for --shard");
  }
  if (concurrency < 1) {
    throw new Error("--concurrency must be >= 1");
  }
  if (chunks !== undefined && chunks < 1) {
    throw new Error("--chunks must be >= 1");
  }
  if (ticks !== undefined && ticks < 1) {
    throw new Error("--ticks must be >= 1");
  }

  return { shard, room: room.toUpperCase(), outDir, from, to, chunks, ticks, concurrency, force };
}

async function resolveBaseTimes(options: PullOptions): Promise<number[]> {
  if (options.from !== undefined && options.to !== undefined) {
    return computeBaseTimes(options.from, options.to);
  }

  const nowTick = await fetchGameTime(options.shard);
  const latestCompletedBase = alignBaseTime(nowTick) - HISTORY_CHUNK_SIZE;
  if (latestCompletedBase < 0) {
    return [];
  }

  if (options.from !== undefined) {
    return computeBaseTimes(options.from, latestCompletedBase);
  }

  const chunkCount = options.chunks ?? (options.ticks !== undefined ? Math.ceil(options.ticks / HISTORY_CHUNK_SIZE) : DEFAULT_CHUNKS);
  const endBase = options.to !== undefined ? alignBaseTime(options.to) : latestCompletedBase;
  const startBase = Math.max(0, endBase - (chunkCount - 1) * HISTORY_CHUNK_SIZE);
  return computeBaseTimes(startBase, endBase);
}

export async function pullRoomHistory(options: PullOptions): Promise<PullSummary> {
  const bases = await resolveBaseTimes(options);
  if (bases.length === 0) {
    throw new Error("No history chunks to pull for the requested range");
  }

  const roomDir = path.join(options.outDir, options.shard, options.room);
  await mkdir(roomDir, { recursive: true });

  let downloaded = 0;
  let cached = 0;
  let missing = 0;
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < bases.length) {
      const base = bases[cursor++];
      const targetFile = path.join(roomDir, `${base}.json`);

      if (!options.force && existsSync(targetFile)) {
        cached++;
        continue;
      }

      const chunk = await fetchHistoryChunk(options.shard, options.room, base);
      if (!chunk) {
        missing++;
        continue;
      }

      await writeFile(targetFile, `${JSON.stringify(chunk)}\n`, "utf8");
      downloaded++;
    }
  }

  const workerCount = Math.min(options.concurrency, bases.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return {
    shard: options.shard,
    room: options.room,
    outDir: roomDir,
    requested: bases.length,
    downloaded,
    cached,
    missing,
    firstBase: bases[0],
    lastBase: bases[bases.length - 1],
  };
}

if (import.meta.main) {
  const options = parseArgs(process.argv.slice(2));
  if (options) {
    const summary = await pullRoomHistory(options);
    console.log(
      [
        `Pulled ${summary.shard}/${summary.room} [${summary.firstBase}..${summary.lastBase + HISTORY_CHUNK_SIZE - 1}]`,
        `downloaded=${summary.downloaded}`,
        `cached=${summary.cached}`,
        `missing(404)=${summary.missing}`,
        `dir=${summary.outDir}`,
      ].join(" | "),
    );
  }
}
