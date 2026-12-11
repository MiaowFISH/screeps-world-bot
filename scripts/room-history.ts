export const HISTORY_CHUNK_SIZE = 100;
export const DEFAULT_HISTORY_HOST = "https://screeps.com";

export type RoomObjectSnapshot = Record<string, unknown>;
export type RoomState = Record<string, RoomObjectSnapshot>;

export interface HistoryChunk {
  timestamp: number;
  room: string;
  base: number;
  ticks: Record<string, Record<string, unknown>>;
}

export interface TickFrame {
  tick: number;
  state: RoomState;
}

export function alignBaseTime(tick: number): number {
  if (!Number.isFinite(tick) || tick < 0) {
    throw new Error(`Invalid tick: ${tick}`);
  }
  return Math.floor(tick / HISTORY_CHUNK_SIZE) * HISTORY_CHUNK_SIZE;
}

export function computeBaseTimes(fromTick: number, toTick: number): number[] {
  const startBase = alignBaseTime(fromTick);
  const endBase = alignBaseTime(toTick);
  if (endBase < startBase) {
    throw new Error(`toTick (${toTick}) must be >= fromTick (${fromTick})`);
  }

  const bases: number[] = [];
  for (let base = startBase; base <= endBase; base += HISTORY_CHUNK_SIZE) {
    bases.push(base);
  }
  return bases;
}

export async function fetchGameTime(shard: string, host = DEFAULT_HISTORY_HOST): Promise<number> {
  const url = `${host}/api/game/time?shard=${encodeURIComponent(shard)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch game time from ${url}: HTTP ${res.status}`);
  }
  const data = (await res.json()) as { ok?: number; time?: number };
  if (data.ok !== 1 || typeof data.time !== "number") {
    throw new Error(`Unexpected game time response from ${url}: ${JSON.stringify(data)}`);
  }
  return data.time;
}

export async function fetchHistoryChunk(shard: string, room: string, baseTime: number, host = DEFAULT_HISTORY_HOST): Promise<HistoryChunk | null> {
  if (baseTime % HISTORY_CHUNK_SIZE !== 0) {
    throw new Error(`baseTime (${baseTime}) must be a multiple of ${HISTORY_CHUNK_SIZE}`);
  }
  const url = `${host}/room-history/${encodeURIComponent(shard)}/${encodeURIComponent(room)}/${baseTime}.json`;
  const res = await fetch(url);
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  return (await res.json()) as HistoryChunk;
}

export function applyTickDiff(prevState: RoomState, diff: Record<string, unknown>): RoomState {
  const next = structuredClone(prevState);

  for (const [id, patch] of Object.entries(diff)) {
    if (patch === null) {
      delete next[id];
      continue;
    }

    if (typeof patch !== "object" || Array.isArray(patch)) {
      continue;
    }

    const patchObj = patch as RoomObjectSnapshot;
    if (!next[id]) {
      next[id] = structuredClone(patchObj);
      continue;
    }

    const target = next[id];
    for (const [key, val] of Object.entries(patchObj)) {
      if (val === null) {
        target[key] = null;
        continue;
      }

      const existing = target[key];
      if (typeof val === "object" && !Array.isArray(val) && existing !== null && typeof existing === "object") {
        const subPatch = val as Record<string, unknown>;
        if (Array.isArray(existing)) {
          for (const [subkey, subval] of Object.entries(subPatch)) {
            existing[Number(subkey)] = structuredClone(subval);
          }
        } else {
          const existingObj = existing as Record<string, unknown>;
          for (const [subkey, subval] of Object.entries(subPatch)) {
            existingObj[subkey] = structuredClone(subval);
          }
        }
      } else {
        target[key] = structuredClone(val);
      }
    }
  }

  return next;
}

export function* iterateChunkTicks(chunk: HistoryChunk): Generator<TickFrame> {
  const tickNumbers = Object.keys(chunk.ticks)
    .map(Number)
    .sort((a, b) => a - b);

  if (tickNumbers.length === 0) {
    return;
  }

  let state: RoomState = structuredClone((chunk.ticks[String(tickNumbers[0])] ?? {}) as RoomState);
  yield { tick: tickNumbers[0], state };

  for (let i = 1; i < tickNumbers.length; i++) {
    const tick = tickNumbers[i];
    const diff = chunk.ticks[String(tick)];
    if (diff && typeof diff === "object") {
      state = applyTickDiff(state, diff);
    }
    yield { tick, state };
  }
}
