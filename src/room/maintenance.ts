import { moveCreepTo } from "../utils/path.js";
import type { RoomState } from "./roomState.js";

export const MAINTENANCE_PRIORITY_THRESHOLD = 0.8;
export const MAINTENANCE_STRUCTURE_THRESHOLD = 0.9;

export interface RepairTargetLike {
  structureType?: string;
  hits: number;
  hitsMax: number;
}

export interface RepairTargetOptions {
  priorityThreshold?: number;
  structureThreshold?: number;
}

/** 先修低于 80% 的 road/container，再修低于 90% 的其它非防御结构；跳过 wall/rampart。 */
export function pickRepairTarget<T extends RepairTargetLike>(
  structures: readonly T[],
  range: (target: T) => number,
  options: RepairTargetOptions = {},
): T | undefined {
  const pThreshold = options.priorityThreshold ?? MAINTENANCE_PRIORITY_THRESHOLD;
  const sThreshold = options.structureThreshold ?? MAINTENANCE_STRUCTURE_THRESHOLD;
  let bestP: T | undefined;
  let bestPRatio = Infinity;
  let bestPRange = Infinity;
  let bestS: T | undefined;
  let bestSRatio = Infinity;
  let bestSRange = Infinity;

  for (const s of structures) {
    if (s.structureType === STRUCTURE_WALL || s.structureType === STRUCTURE_RAMPART) continue;
    if (s.hitsMax <= 0 || s.hits >= s.hitsMax) continue;
    const ratio = s.hits / s.hitsMax;
    const isPriority = s.structureType === STRUCTURE_ROAD || s.structureType === STRUCTURE_CONTAINER;
    if (isPriority) {
      if (ratio >= pThreshold) continue;
      const d = range(s);
      if (ratio < bestPRatio || (ratio === bestPRatio && d < bestPRange)) {
        bestP = s;
        bestPRatio = ratio;
        bestPRange = d;
      }
    } else if (ratio < sThreshold) {
      const d = range(s);
      if (ratio < bestSRatio || (ratio === bestSRatio && d < bestSRange)) {
        bestS = s;
        bestSRatio = ratio;
        bestSRange = d;
      }
    }
  }
  return bestP ?? bestS;
}

export function repairDamagedStructure(creep: Creep, state: RoomState): boolean {
  const target = pickRepairTarget(state.damagedStructures, (s) => creep.pos.getRangeTo(s));
  if (!target) return false;
  creep.say("🔧 repair");
  if (creep.repair(target) === ERR_NOT_IN_RANGE) moveCreepTo(creep, target, { range: 3, visualizePathStyle: { stroke: "#ffff00" } });
  return true;
}
