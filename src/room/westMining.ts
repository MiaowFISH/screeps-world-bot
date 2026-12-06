import type { MineJob } from "./logisticsLayout.js";
import type { RoomState } from "./roomState.js";
import { WEST_HUB, WEST_MINE_CORRIDORS, WEST_MINE_JOBS, WEST_MINES, westTileKey, type WestProject } from "./westLayout.js";

export function nextWestMineRoad(job: MineJob, built: ReadonlySet<string>): WestProject | undefined {
  const tile = WEST_MINE_CORRIDORS[job].find((point) => !built.has(westTileKey(point)));
  return tile && { ...tile, type: "road" };
}

export function westMineCorridorsComplete(built: ReadonlySet<string>): boolean {
  return WEST_MINE_JOBS.every((job) => !nextWestMineRoad(job, built));
}

export function westMineRoadKeys(state: RoomState): Set<string> {
  return new Set((state.roads ?? []).map(({ pos }) => westTileKey(pos)));
}

export function westMineBoxesComplete(state: RoomState): boolean {
  return WEST_MINE_JOBS.every((job) => state.containers.some(({ pos }) => westTileKey(pos) === westTileKey(WEST_MINES[job].box)));
}

/** 双矿从各自矿点到中央容器的主运输面已经成形。 */
export function westMineTransportReady(state: RoomState): boolean {
  return westMineCorridorsComplete(westMineRoadKeys(state)) && westMineBoxesComplete(state);
}

/** 中央容器就绪后才能让独立 Carrier 接管矿箱到生产区的运输。 */
export function westMiningReady(state: RoomState): boolean {
  return westMineTransportReady(state) && state.containers.some(({ pos }) => westTileKey(pos) === westTileKey(WEST_HUB));
}

/** Worker 只建本矿箱和从矿点向中央的下一格，不跨房间接别的工地。 */
export function westWorkerProject(job: MineJob, built: ReadonlySet<string>, boxBuilt: boolean): WestProject | undefined {
  if (!boxBuilt) return { ...WEST_MINES[job].box, type: "container" };
  return nextWestMineRoad(job, built);
}
