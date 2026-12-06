import { sameTile } from "./logisticsLayout.js";
import type { RoomState } from "./roomState.js";
import { nextWestProject, WEST_MINE_JOBS, WEST_MINES, WEST_ROOM, westProjectKey, type WestProject } from "./westLayout.js";
import { westMineRoadKeys, westWorkerProject } from "./westMining.js";
import { collectWestSupportWork, nextWestSupportProject } from "./westRoads.js";

export function planWestConstruction(state: RoomState): void {
  const { room, constructionSites, structures, containers, roads, hostiles } = state;
  if (!room.controller?.my || room.memory.manualLayout || hostiles.length > 0) return;

  const built = new Set([...structures, ...containers, ...(roads ?? [])].map(({ pos, structureType }) => westProjectKey(structureType, pos)));
  const hasSite = (project: WestProject) => constructionSites.some(({ pos, structureType }) => sameTile(pos, project) && structureType === project.type);
  const placeProject = (project: WestProject): void => {
    const blocker = room.lookForAt(LOOK_STRUCTURES, project.x, project.y).find((structure) => {
      if (structure.structureType === STRUCTURE_ROAD) return project.type !== STRUCTURE_CONTAINER;
      if (structure.structureType === STRUCTURE_CONTAINER) return project.type !== STRUCTURE_ROAD;
      return structure.structureType !== STRUCTURE_RAMPART || !structure.my;
    });
    if (blocker) {
      // 旧账号的 Spawn 仍占据目标格。仅清除当前目标格的非己方遗留建筑。
      if ("my" in blocker && !blocker.my) {
        const result = blocker.destroy();
        if (result !== OK && result !== ERR_BUSY) console.log(`[build] ${WEST_ROOM} clear ${blocker.id} failed: ${result}`);
      }
      return;
    }

    const result = room.createConstructionSite(project.x, project.y, project.type);
    if (result !== OK && result !== ERR_FULL) console.log(`[build] ${WEST_ROOM} ${westProjectKey(project.type, project)} failed: ${result}`);
  };

  const localRoads = westMineRoadKeys(state);
  for (const job of WEST_MINE_JOBS) {
    const project = westWorkerProject(
      job,
      localRoads,
      containers.some(({ pos }) => sameTile(pos, WEST_MINES[job].box)),
    );
    if (project && !hasSite(project)) placeProject(project);
  }

  const supportWork = collectWestSupportWork(state);
  if (supportWork) {
    const project = nextWestSupportProject(state, supportWork);
    if (project && !hasSite(project)) placeProject(project);
    return;
  }

  if (room.memory.westEntrance) return;

  const next = nextWestProject(room.controller.level, built);
  if (next && !hasSite(next)) placeProject(next);
}
