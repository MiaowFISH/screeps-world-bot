import { compileBlueprint, type BuildItem, type RoomBlueprint } from "../blueprints/index.js";
import { coordKey, sameCoord, typedCoordKey } from "../utils/coord.js";
import type { RoomState } from "./roomState.js";

const idleSignatures = new Map<string, string>();

export function resetBlueprintBuildCache(): void {
  idleSignatures.clear();
}

export function blocksBlueprintConstruction(planned: BuildableStructureConstant, existing: StructureConstant, owned: boolean): boolean {
  if (existing === STRUCTURE_ROAD) return planned !== STRUCTURE_CONTAINER && planned !== STRUCTURE_RAMPART;
  if (existing === STRUCTURE_CONTAINER) return planned !== STRUCTURE_ROAD && planned !== STRUCTURE_RAMPART;
  if (planned === STRUCTURE_RAMPART) return !owned || existing === STRUCTURE_WALL;
  return existing !== STRUCTURE_RAMPART || !owned;
}

/**
 * 筛选占领后需要自动清理的遗留建筑：
 * 仅对配置了 protectedWalls 白名单的蓝图生效，清除全部非己方遗留建筑（不含 Controller）
 * 以及不在白名单内的内部挡路 constructedWall，永久保护字符画、装饰墙与保留外防线。
 */
export function findForeignStructuresToClear(allStructures: readonly AnyStructure[], blueprint: RoomBlueprint): AnyStructure[] {
  if (!blueprint.protectedWalls) return [];
  const protectedWallKeys = new Set(blueprint.protectedWalls.map(coordKey));
  return allStructures.filter((structure) => {
    if (structure.structureType === STRUCTURE_CONTROLLER) return false;
    if ("my" in structure && structure.my === false) return true;
    if (structure.structureType === STRUCTURE_WALL && !protectedWallKeys.has(coordKey(structure.pos))) return true;
    return false;
  });
}

/** 统一增量蓝图施工：每房每 tick 最多执行一个建造或退役动作，完工后签名短路跳过全量扫描。 */
export function runBlueprintBuild(state: RoomState, blueprint: RoomBlueprint): void {
  const { room, structures, allStructures, containers, roads, constructionSites, hostiles } = state;
  const rcl = room.controller?.level ?? 0;
  // 固定蓝图优先于 manualLayout，仅无蓝图房间受 manualLayout 约束。
  if (!room.controller?.my || hostiles.length > 0 || rcl <= 0) return;

  if (blueprint.protectedWalls && allStructures) {
    const stale = findForeignStructuresToClear(allStructures, blueprint);
    if (stale.length > 0) {
      let cleared = 0;
      for (const structure of stale) {
        if (structure.destroy() === OK) cleared += 1;
      }
      if (cleared > 0) console.log(`[build] ${room.name} cleared ${cleared} foreign/obstructing structure(s)`);
      idleSignatures.delete(room.name);
      return;
    }
  }

  const compiled = compileBlueprint(blueprint, rcl);
  const retiredKeys = new Set(compiled.retired.map((r) => typedCoordKey(r.type, r)));
  const builtKeys = new Set<string>();
  const roadByKey = new Map<string, StructureRoad>();
  const towerByKey = new Map<string, StructureTower>();
  const extensionByKey = new Map<string, StructureExtension>();
  const containerByKey = new Map<string, StructureContainer>();
  let extensionCount = 0;

  for (const s of structures) {
    builtKeys.add(typedCoordKey(s.structureType, s.pos));
    if (s.structureType === STRUCTURE_EXTENSION) {
      extensionCount += 1;
      extensionByKey.set(coordKey(s.pos), s as StructureExtension);
    } else if (s.structureType === STRUCTURE_TOWER) {
      towerByKey.set(coordKey(s.pos), s);
    }
  }
  for (const s of allStructures ?? []) {
    if (s.structureType === STRUCTURE_WALL) builtKeys.add(typedCoordKey(STRUCTURE_WALL, s.pos));
  }
  for (const c of containers) {
    builtKeys.add(typedCoordKey(STRUCTURE_CONTAINER, c.pos));
    containerByKey.set(coordKey(c.pos), c);
  }
  for (const r of roads ?? []) {
    builtKeys.add(typedCoordKey(STRUCTURE_ROAD, r.pos));
    roadByKey.set(coordKey(r.pos), r);
  }

  const mySites = constructionSites.filter((s) => s.my);
  const siteKeys = new Set(mySites.map((s) => typedCoordKey(s.structureType, s.pos)));
  const siteTiles = new Set(mySites.map((s) => coordKey(s.pos)));
  const sig = `${rcl}:${[...builtKeys].sort().join("|")}:${[...siteKeys].sort().join("|")}`;
  if (idleSignatures.get(room.name) === sig) return;

  let waitingGate = false;
  const orderedItems = [
    ...compiled.items.filter((item) => item.type === STRUCTURE_RAMPART),
    ...compiled.items.filter((item) => item.type !== STRUCTURE_RAMPART),
  ];
  for (const item of orderedItems) {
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
      if (mySites.some((s) => s.structureType === STRUCTURE_EXTENSION)) return;
      if (extensionCount >= (CONTROLLER_STRUCTURES.extension[rcl] ?? 0)) {
        const retiredExt = compiled.retired
          .filter((r) => r.type === STRUCTURE_EXTENSION)
          .map((r) => extensionByKey.get(coordKey(r)))
          .find(Boolean);
        if (retiredExt) retiredExt.destroy();
        return;
      }
    }
    if (item.type === STRUCTURE_CONTAINER) {
      if (mySites.some((s) => s.structureType === STRUCTURE_CONTAINER)) {
        waitingGate = true;
        continue;
      }
      const maxContainers = CONTROLLER_STRUCTURES.container?.[rcl] ?? 5;
      if (containers.length >= maxContainers) {
        const retiredContainer = compiled.retired
          .filter((r) => r.type === STRUCTURE_CONTAINER)
          .map((r) => containerByKey.get(coordKey(r)))
          .find(Boolean);
        if (retiredContainer) retiredContainer.destroy();
        return;
      }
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

    const blocker = room
      .lookForAt(LOOK_STRUCTURES, item.x, item.y)
      .find((structure) => blocksBlueprintConstruction(item.type, structure.structureType, "my" in structure && structure.my));
    if (blocker) {
      if (("my" in blocker && !blocker.my) || retiredKeys.has(typedCoordKey(blocker.structureType, blocker.pos))) {
        blocker.destroy();
      }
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
