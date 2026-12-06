import { sameTile } from "./logisticsLayout.js";
import type { RoomState } from "./roomState.js";
import { nextWestEntranceProject, westEntranceBuiltKeys, westEntranceRoadSiteKeys } from "./westEntrance.js";
import { nextWestProject, WEST_MINE_JOBS, WEST_MINE_ROADS, WEST_MINES, WEST_ROOM, westProjectKey, type WestProject } from "./westLayout.js";

const mineProjects: readonly WestProject[] = WEST_MINE_JOBS.map((job) => ({ ...WEST_MINES[job].box, type: "container" }));
const mineCorridors = WEST_MINE_JOBS.map((job) => WEST_MINE_ROADS[job].map((tile): WestProject => ({ ...tile, type: "road" })));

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

  if (room.memory.westEntrance) {
    const next = nextWestEntranceProject(westEntranceBuiltKeys(state), westEntranceRoadSiteKeys(state));
    if (next && !hasSite(next)) placeProject(next);
    return;
  }

  const next = nextWestProject(room.controller.level, built);
  if (!next) return;
  const isBuilt = (project: WestProject) => built.has(westProjectKey(project.type, project));
  let project: WestProject | undefined = next;
  if (next.type === STRUCTURE_CONTAINER && mineProjects.some((item) => sameTile(item, next))) {
    project = mineProjects.find((item) => !isBuilt(item) && !hasSite(item));
  } else if (next.type === STRUCTURE_ROAD && mineCorridors.some((path) => path.some((item) => sameTile(item, next)))) {
    project = mineCorridors.map((path) => path.find((item) => !isBuilt(item))).find((item) => item && !hasSite(item));
  }
  if (!project || hasSite(project)) return;

  placeProject(project);
}
