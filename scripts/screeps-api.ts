import { gunzipSync } from "node:zlib";

import { isRecord } from "./guards.ts";
import { apiBase, type ScreepsConfig } from "./push.ts";

export interface MemoryLike {
  creeps?: Record<string, unknown>;
  rooms?: Record<string, unknown>;
  version?: number;
  stats?: unknown;
  [key: string]: unknown;
}

export interface RoomObject {
  _id?: string;
  type?: string;
  room?: string;
  x?: number;
  y?: number;
  name?: string;
  user?: string | null;
  body?: Array<{ type?: string; hits?: number }>;
  store?: { energy?: number };
  storeCapacityResource?: { energy?: number };
  actionLog?: unknown;
  spawning?: { name?: string; needTime?: number; remainingTime?: number } | null;
  [key: string]: unknown;
}

export interface RoomObjectsResult {
  objects: RoomObject[];
  users: Record<string, unknown>;
}

export interface TerrainDoc {
  room: string;
  terrain: string;
  type: string;
}

export interface AuthMe {
  _id: string;
  username?: string;
  cpu?: number;
  cpuShard?: Record<string, number>;
  [key: string]: unknown;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function requestHeaders(config: ScreepsConfig, username = config.username): Record<string, string> {
  if (!config.token) {
    throw new Error(`Destination ${config.hostname} has no persistent token`);
  }
  return {
    "X-Token": config.token,
    ...(username ? { "X-Username": username } : {}),
  };
}

function withShard(path: string, shard?: string): string {
  if (!shard) return path;
  return `${path}${path.includes("?") ? "&" : "?"}shard=${encodeURIComponent(shard)}`;
}

export async function requestJson<T>(config: ScreepsConfig, path: string, username = config.username): Promise<T> {
  const response = await fetch(`${apiBase(config)}${path.replace(/^\/+/, "")}`, {
    headers: requestHeaders(config, username),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`GET ${path} failed: HTTP ${response.status}: ${text.slice(0, 500)}`);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`GET ${path} returned non-JSON: ${text.slice(0, 500)}`);
  }
}

export async function getGameTime(config: ScreepsConfig, shard?: string): Promise<number> {
  const payload = await requestJson<unknown>(config, withShard("api/game/time", shard));
  if (!isRecord(payload) || payload.ok !== 1 || typeof payload.time !== "number") {
    throw new Error(`Game time API returned an unexpected payload: ${JSON.stringify(payload).slice(0, 500)}`);
  }
  return payload.time;
}

export async function getMemory(config: ScreepsConfig, shard?: string): Promise<MemoryLike> {
  const payload = await requestJson<unknown>(config, withShard("api/user/memory", shard));
  if (!isRecord(payload) || payload.ok !== 1) {
    throw new Error(`Memory API returned an unexpected payload: ${JSON.stringify(payload).slice(0, 500)}`);
  }

  let data = payload.data;
  if (typeof data === "string") {
    let text = data;
    if (text.startsWith("gz:")) {
      try {
        text = gunzipSync(Buffer.from(text.slice(3), "base64")).toString("utf8");
      } catch (error) {
        throw new Error(`Failed to gunzip Memory data: ${errorMessage(error)}; raw prefix: ${data.slice(0, 80)}`);
      }
    }
    try {
      data = JSON.parse(text) as unknown;
    } catch (error) {
      throw new Error(`Memory data is not JSON: ${errorMessage(error)}; prefix: ${text.slice(0, 200)}`);
    }
  }

  if (!isRecord(data)) {
    throw new Error(`Memory payload is not an object: ${JSON.stringify(data).slice(0, 300)}`);
  }
  return data as MemoryLike;
}

export async function getRoomObjects(config: ScreepsConfig, room: string, shard?: string): Promise<RoomObjectsResult> {
  const payload = await requestJson<unknown>(config, withShard(`api/game/room-objects?room=${encodeURIComponent(room)}`, shard));
  if (!isRecord(payload) || !Array.isArray(payload.objects)) {
    throw new Error(`Room objects API failed for ${room}: ${JSON.stringify(payload).slice(0, 500)}`);
  }
  return {
    objects: payload.objects as RoomObject[],
    users: isRecord(payload.users) ? payload.users : {},
  };
}

export async function getRoomTerrain(config: ScreepsConfig, room: string, shard?: string): Promise<TerrainDoc> {
  const payload = await requestJson<unknown>(config, withShard(`api/game/room-terrain?room=${encodeURIComponent(room)}&encoded=1`, shard));
  if (!isRecord(payload) || !Array.isArray(payload.terrain)) {
    throw new Error(`Room terrain API failed for ${room}: ${JSON.stringify(payload).slice(0, 500)}`);
  }
  const entries = payload.terrain.filter(isRecord);
  const entry = entries.find((item) => item.room === room && typeof item.terrain === "string") ?? entries.find((item) => typeof item.terrain === "string");
  if (!entry || typeof entry.terrain !== "string") {
    throw new Error(`Room terrain API returned no terrain for ${room}: ${JSON.stringify(payload.terrain).slice(0, 500)}`);
  }
  if (!/^[0-3]{2500}$/.test(entry.terrain)) {
    throw new Error(`Room terrain for ${room} is not a 2500-char encoded terrain string (length ${entry.terrain.length})`);
  }
  return { room, terrain: entry.terrain, type: typeof entry.type === "string" ? entry.type : "terrain" };
}

export async function getAuthMe(config: ScreepsConfig): Promise<AuthMe> {
  const payload = await requestJson<unknown>(config, "api/auth/me");
  if (!isRecord(payload) || typeof payload._id !== "string") {
    throw new Error(`Auth me API returned an unexpected payload: ${JSON.stringify(payload).slice(0, 500)}`);
  }
  return payload as AuthMe;
}

export async function getOwnedRooms(config: ScreepsConfig, shard: string): Promise<string[]> {
  const payload = await requestJson<unknown>(config, withShard("api/user/overview", shard));
  if (!isRecord(payload) || payload.ok !== 1 || !isRecord(payload.shards)) {
    throw new Error(`Overview API returned an unexpected payload: ${JSON.stringify(payload).slice(0, 500)}`);
  }
  const shardData = payload.shards[shard];
  if (!isRecord(shardData) || !Array.isArray(shardData.rooms)) return [];
  const rooms: string[] = [];
  for (const entry of shardData.rooms) {
    if (typeof entry === "string" && entry.length > 0) rooms.push(entry);
    else if (isRecord(entry) && typeof entry.room === "string" && entry.room.length > 0) rooms.push(entry.room);
  }
  return [...new Set(rooms.map((room) => room.toUpperCase()))].sort();
}

export async function getWorldStartRoom(config: ScreepsConfig): Promise<string | undefined> {
  const payload = await requestJson<unknown>(config, "api/user/world-start-room");
  if (!isRecord(payload) || payload.ok !== 1 || !Array.isArray(payload.room)) {
    throw new Error(`World start room API returned an unexpected payload: ${JSON.stringify(payload).slice(0, 500)}`);
  }
  const first = payload.room.find((item): item is string => typeof item === "string");
  return first;
}
