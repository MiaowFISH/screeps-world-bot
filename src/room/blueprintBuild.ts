import { compileBlueprint, type BuildItem, type RoomBlueprint } from "../blueprints/index.js";
import { coordKey, sameCoord, typedCoordKey } from "../utils/coord.js";
import type { RoomState } from "./roomState.js";

const idleSignatures = new Map<string, string>();

export function resetBlueprintBuildCache(): void {
  idleSignatures.clear();
}

/** 统一增量蓝图施工：每房每 tick 最多执行一个建造或退役动作，完工后签名短路跳过全量扫描。 */
export function runBlueprintBuild(state: RoomState, blueprint: RoomBlueprint): void {
  const { room, structures, containers, roads, constructionSites, hostiles } = state;
  const rcl = room.controller?.level ?? 0;
  // 固定蓝图优先于 manualLayout，仅无蓝图房间受 manualLayout 约束。
  if (!room.controller?.my || hostiles.length > 0 || rcl <= 0) return;

  const sig = `${rcl}:${structures.length}:${containers.length}:${roads?.length ?? 0}:${constructionSites.length}:${hostiles.length}`;
  if (idleSignatures.get(room.name) === sig) return;

  const compiled = compileBlueprint(blueprint, rcl);
  const builtKeys = new Set<string>();
  const roadByKey = new Map<string, StructureRoad>();
  const towerByKey = new Map<string, StructureTower>();
  let extensionCount = 0;

  for (const s of structures) {
    builtKeys.add(typedCoordKey(s.structureType, s.pos));
    if (s.structureType === STRUCTURE_EXTENSION) extensionCount += 1;
    else if (s.structureType === STRUCTURE_TOWER) towerByKey.set(coordKey(s.pos), s);
  }
  for (const c of containers) builtKeys.add(typedCoordKey(STRUCTURE_CONTAINER, c.pos));
  for (const r of roads ?? []) {
    builtKeys.add(typedCoordKey(STRUCTURE_ROAD, r.pos));
    roadByKey.set(coordKey(r.pos), r);
  }

  const mySites = constructionSites.filter((s) => s.my);
  const siteKeys = new Set(mySites.map((s) => typedCoordKey(s.structureType, s.pos)));
  const siteTiles = new Set(mySites.map((s) => coordKey(s.pos)));

  let waitingGate = false;
  for (const item of compiled.items) {
    const tKey = typedCoordKey(item.type, item);
    if (builtKeys.has(tKey) || siteKeys.has(tKey)) continue;

    const tile = coordKey(item);
    if (item.afterRoad && !roadByKey.has(tile)) {
      waitingGate = true;
      continue;
    }
    if (item.waitUntilClear && room.lookForAt(LOOK_STRUCTURES, item.x, item.y).some((s) => s.structureType !== STRUCTURE_RAMPART)) {
      waitingGate = true;
      continue;
    }

    const roadOnTile = roadByKey.get(tile);
    if (roadOnTile && item.type !== STRUCTURE_CONTAINER && item.type !== STRUCTURE_RAMPART) return void roadOnTile.destroy();

    if (item.type === STRUCTURE_EXTENSION) {
      if (mySites.some((s) => s.structureType === STRUCTURE_EXTENSION) || extensionCount >= (CONTROLLER_STRUCTURES.extension[rcl] ?? 0)) return;
    }
    if (item.type === STRUCTURE_TOWER) {
      if (mySites.some((s) => s.structureType === STRUCTURE_TOWER)) return;
      if (towerByKey.size >= (CONTROLLER_STRUCTURES.tower[rcl] ?? 0)) {
        const retired = compiled.retired
          .filter((r) => r.type === STRUCTURE_TOWER)
          .map((r) => towerByKey.get(coordKey(r)))
          .find(Boolean);
        const activePlanned = compiled.items.some((p) => p.type === STRUCTURE_TOWER && towerByKey.get(coordKey(p))?.isActive());
        if (retired && activePlanned) retired.destroy();
        return;
      }
    }
    if (siteTiles.has(tile)) return;

    const blocker = room.lookForAt(LOOK_STRUCTURES, item.x, item.y).find((s) => {
      if (s.structureType === STRUCTURE_ROAD) return item.type !== STRUCTURE_CONTAINER && item.type !== STRUCTURE_RAMPART;
      if (s.structureType === STRUCTURE_CONTAINER) return item.type !== STRUCTURE_ROAD && item.type !== STRUCTURE_RAMPART;
      return s.structureType !== STRUCTURE_RAMPART || !s.my;
    });
    if (blocker) {
      if ("my" in blocker && !blocker.my) blocker.destroy();
      return;
    }

    const res = room.createConstructionSite(item.x, item.y, item.type);
    if (res !== OK && res !== ERR_FULL) console.log(`[build] ${room.name} ${tKey} failed: ${res}`);
    return;
  }

  if (!waitingGate) idleSignatures.set(room.name, sig);
}

export function nextBlueprintProject(
  blueprint: RoomBlueprint,
  rcl: number,
  builtTypedKeys: ReadonlySet<string>,
  builtRoadKeys: ReadonlySet<string> = new Set(),
): BuildItem | undefined {
  return compileBlueprint(blueprint, rcl).items.find(
    (item) => !builtTypedKeys.has(typedCoordKey(item.type, item)) && (!item.afterRoad || builtRoadKeys.has(coordKey(item))),
  );
}

export function isPlannedStructure(blueprint: RoomBlueprint, rcl: number, type: BuildableStructureConstant, pos: { x: number; y: number }): boolean {
  return compileBlueprint(blueprint, rcl).items.some((item) => item.type === type && sameCoord(item, pos));
}
