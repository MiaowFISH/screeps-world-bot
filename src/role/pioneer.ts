import { getRoomBlueprint, type RoomBlueprint } from "../blueprints/index.js";
import { pickBuildTargetId } from "../room/build.js";
import { MIN_PICKUP_ENERGY } from "../room/energy.js";
import type { ExpansionPlan, PioneerSlot } from "../room/expansion.js";
import { CreepRole } from "../types.js";
import { chebyshev, sameCoord, type Coord } from "../utils/coord.js";

const DOWNGRADE_EMERGENCY_TICKS = 10_000;

/** 若 Creep 刚踏入房间还停在边界 exit 格，先向房内迈一步避免被弹回上一房。 */
function stepOffBorder(creep: Creep): boolean {
  const { x, y } = creep.pos;
  if (x > 0 && x < 49 && y > 0 && y < 49) return false;
  const tx = x === 0 ? 2 : x === 49 ? 47 : x;
  const ty = y === 0 ? 2 : y === 49 ? 47 : y;
  creep.moveTo(tx, ty, { maxRooms: 1 });
  return true;
}

/** 沿预设安全走廊逐房前进；已在目标房返回 true。 */
export function moveAlongExpansionRoute(creep: Creep, plan: ExpansionPlan): boolean {
  if (creep.room.name === plan.targetRoom) {
    return !stepOffBorder(creep);
  }
  const idx = plan.route.indexOf(creep.room.name);
  const nextRoom = idx >= 0 && idx + 1 < plan.route.length ? plan.route[idx + 1] : plan.targetRoom;
  if (stepOffBorder(creep)) return false;

  const exitDir = creep.room.findExitTo(nextRoom);
  if (exitDir === ERR_NO_PATH || exitDir === ERR_INVALID_ARGS) {
    creep.moveTo(new RoomPosition(25, 25, plan.targetRoom), { reusePath: 20 });
    return false;
  }
  const exit = creep.pos.findClosestByRange(exitDir);
  if (exit) creep.moveTo(exit, { reusePath: 15, maxRooms: 1 });
  else creep.moveTo(new RoomPosition(25, 25, nextRoom), { reusePath: 20 });
  return false;
}

/** Claimer：沿安全走廊奔赴目标房，站上唯一占领位签字后退离道路自然待命。 */
export function runClaimer(creep: Creep, plan: ExpansionPlan): void {
  if (!moveAlongExpansionRoute(creep, plan)) return;

  const controller = creep.room.controller;
  if (!controller) return;
  if (controller.my) {
    if (!sameCoord(creep.pos, plan.claimStandby)) {
      creep.moveTo(plan.claimStandby.x, plan.claimStandby.y, { maxRooms: 1 });
    }
    return;
  }

  if (creep.pos.isNearTo(controller)) {
    const res = creep.claimController(controller);
    if (res === OK) console.log(`[expansion] ${creep.name} claimed ${creep.room.name}!`);
    return;
  }
  creep.moveTo(plan.claimPos.x, plan.claimPos.y, { maxRooms: 1 });
}

function getSlotMineCoord(blueprint: RoomBlueprint | undefined, slot: PioneerSlot | undefined): Coord | undefined {
  if (!blueprint) return undefined;
  if (slot === "west") return blueprint.mines["mine-west"].source;
  if (slot === "east") return blueprint.mines["mine-east"].source;
  return undefined;
}

function pickPioneerSite(creep: Creep, sites: readonly ConstructionSite[], blueprint: RoomBlueprint | undefined): ConstructionSite | undefined {
  if (sites.length === 0) return undefined;
  const slot = creep.memory.pioneerSlot;

  if (slot === "west" || slot === "east") {
    const mine = getSlotMineCoord(blueprint, slot);
    if (mine) {
      // 矿点先锋优先修本侧矿箱与矿路，就近向中央铺通交通。
      const mineBox = blueprint?.mines[slot === "west" ? "mine-west" : "mine-east"].box;
      if (mineBox) {
        const boxSite = sites.find((s) => s.structureType === STRUCTURE_CONTAINER && sameCoord(s.pos, mineBox));
        if (boxSite) return boxSite;
      }
      const roadSites = sites.filter((s) => s.structureType === STRUCTURE_ROAD);
      if (roadSites.length > 0) {
        return roadSites.slice().sort((a, b) => chebyshev(a.pos, mine) - chebyshev(b.pos, mine))[0];
      }
    }
  }

  if (slot === "builder") {
    const priorityTypes: BuildableStructureConstant[] = [STRUCTURE_SPAWN, STRUCTURE_CONTAINER, STRUCTURE_EXTENSION, STRUCTURE_TOWER];
    for (const type of priorityTypes) {
      const hit = sites.find((s) => s.structureType === type);
      if (hit) return hit;
    }
  }

  const targetId = pickBuildTargetId(sites);
  return sites.find((s) => s.id === targetId) ?? sites[0];
}

function collectPioneerEnergy(creep: Creep, blueprint: RoomBlueprint | undefined): void {
  const dropped = creep.pos.findInRange(FIND_DROPPED_RESOURCES, 5, {
    filter: (r) => r.resourceType === RESOURCE_ENERGY && r.amount >= MIN_PICKUP_ENERGY,
  })[0];
  if (dropped) {
    if (creep.pickup(dropped) === ERR_NOT_IN_RANGE) creep.moveTo(dropped, { maxRooms: 1 });
    return;
  }

  // 优先白嫖占领清障后前任遗迹留下的 Ruin 能量（如 Spawn1 + 5 Extension 的 500 能量）。
  if (typeof FIND_RUINS !== "undefined") {
    const ruin = creep.pos.findClosestByRange(FIND_RUINS, {
      filter: (r) => r.store[RESOURCE_ENERGY] >= MIN_PICKUP_ENERGY,
    });
    if (ruin) {
      if (creep.withdraw(ruin, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.moveTo(ruin, { maxRooms: 1 });
      return;
    }
  }

  const slot = creep.memory.pioneerSlot;
  if (slot === "builder") {
    const depot = creep.pos.findClosestByRange(FIND_STRUCTURES, {
      filter: (s) =>
        (s.structureType === STRUCTURE_CONTAINER || s.structureType === STRUCTURE_STORAGE) &&
        s.store[RESOURCE_ENERGY] >= Math.min(100, creep.store.getFreeCapacity(RESOURCE_ENERGY)),
    });
    if (depot) {
      if (creep.withdraw(depot, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.moveTo(depot, { maxRooms: 1 });
      return;
    }
  }

  const sources = creep.room.find(FIND_SOURCES);
  const preferredCoord = getSlotMineCoord(blueprint, slot);
  const preferred = preferredCoord ? sources.find((s) => sameCoord(s.pos, preferredCoord)) : undefined;
  const target =
    (preferred && preferred.energy > 0 ? preferred : undefined) ??
    sources.filter((s) => s.energy > 0).sort((a, b) => creep.pos.getRangeTo(a) - creep.pos.getRangeTo(b))[0] ??
    preferred ??
    sources[0];
  if (!target) return;

  if (creep.harvest(target) === ERR_NOT_IN_RANGE) {
    creep.moveTo(target, { range: 1, maxRooms: 1 });
  }
}

/** Pioneer：跨房抵达目标房后按分工铺通矿路、修矿箱/中央箱/Spawn 并推动升至 RCL2 本地接班。 */
export function runPioneer(creep: Creep, plan: ExpansionPlan): void {
  if (!moveAlongExpansionRoute(creep, plan)) return;

  if (creep.memory.working && creep.store[RESOURCE_ENERGY] === 0) creep.memory.working = false;
  if (!creep.memory.working && creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) creep.memory.working = true;

  const blueprint = getRoomBlueprint(creep.room.name);
  if (!creep.memory.working) {
    collectPioneerEnergy(creep, blueprint);
    return;
  }

  const controller = creep.room.controller;
  const downgradeUrgent = Boolean(
    controller?.my && (controller.ticksToDowngrade < DOWNGRADE_EMERGENCY_TICKS || (controller.level === 1 && controller.progress === 0)),
  );
  if (downgradeUrgent && controller) {
    if (creep.upgradeController(controller) === ERR_NOT_IN_RANGE) creep.moveTo(controller, { range: 3, maxRooms: 1 });
    return;
  }

  // 本地刚落成 Spawn 但尚未有本地搬运车时，由中央先锋先喂饱 Spawn 启动本地产兵。
  if (creep.memory.pioneerSlot === "builder") {
    const spawn = creep.room.find(FIND_MY_SPAWNS).find((s) => s.store.getFreeCapacity(RESOURCE_ENERGY) > 0);
    if (spawn) {
      if (creep.transfer(spawn, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) creep.moveTo(spawn, { range: 1, maxRooms: 1 });
      return;
    }
  }

  const sites = creep.room.find(FIND_MY_CONSTRUCTION_SITES);
  const site = pickPioneerSite(creep, sites, blueprint);
  if (site) {
    if (creep.build(site) === ERR_NOT_IN_RANGE) creep.moveTo(site, { range: 3, maxRooms: 1 });
    return;
  }

  if (controller?.my) {
    if (creep.upgradeController(controller) === ERR_NOT_IN_RANGE) creep.moveTo(controller, { range: 3, maxRooms: 1 });
  }
}

/** 统一驱动所有开拓角色（Claimer / Pioneer），兼容未占领目标房与途中中转房。 */
export function runExpansionCreeps(creeps: readonly Creep[], plan: ExpansionPlan): void {
  for (const creep of creeps) {
    if (creep.spawning || creep.memory.controlMode === "manual") continue;
    if (creep.memory.role === CreepRole.CLAIMER) runClaimer(creep, plan);
    else if (creep.memory.role === CreepRole.PIONEER) runPioneer(creep, plan);
  }
}
