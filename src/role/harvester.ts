import { pickBuildTargetId } from "../room/build.js";
import { harvestAtSpot, miningSpots } from "../room/mining.js";
import { collectBlockingStructureKeys, collectCountedMemories, findBlockingStructures, type RoomState } from "../room/roomState.js";
import { countSourceWork } from "../room/spawn.js";
import { chebyshev } from "../utils/coord.js";
import { collectBlockingConstructionSiteKeys, findStaticBlockerKeys, moveCreepTo } from "../utils/path.js";
import { deliverEnergy, isWorking, pickupLooseEnergy, type EnergyDeliveryTarget } from "./energy.js";

export interface HarvesterSourceChoice {
  id: string;
  work: number;
  energy: number;
  range: number;
  openSpots: number;
}

export interface HarvesterSourceOptions {
  requireEnergy?: boolean;
  requireOpenSpot?: boolean;
}

export function pickHarvesterSource(choices: readonly HarvesterSourceChoice[], options: HarvesterSourceOptions = {}): string | undefined {
  let best: HarvesterSourceChoice | undefined;
  for (const c of choices) {
    if ((options.requireEnergy && c.energy <= 0) || (options.requireOpenSpot && c.openSpots <= 0)) continue;
    if (!best || c.work < best.work || (c.work === best.work && c.range < best.range)) best = c;
  }
  return best?.id;
}

export interface DeliveryDetour {
  toTarget: number;
  targetToSource: number;
  toFallback: number;
  fallbackToSource: number;
}

export function preferEnergyDelivery(detour: DeliveryDetour): boolean {
  return detour.toTarget + detour.targetToSource <= detour.toFallback + detour.fallbackToSource;
}

function countOpenSpots(creep: Creep, source: Source, state: RoomState): number {
  const blocked = collectBlockingStructureKeys(findBlockingStructures(state.room));
  for (const k of collectBlockingConstructionSiteKeys(state.constructionSites)) blocked.add(k);
  for (const k of findStaticBlockerKeys(state.room)) blocked.add(k);
  let open = miningSpots(source, state.room.getTerrain(), blocked).length;
  for (const other of state.creeps) if (other.name !== creep.name && chebyshev(other.pos, source.pos) === 1) open -= 1;
  for (const h of state.hostiles) if (chebyshev(h.pos, source.pos) === 1) open -= 1;
  return open;
}

function findBestSource(creep: Creep, state: RoomState, options: HarvesterSourceOptions & { excludeId?: string } = {}): Source | null {
  if (state.sources.length === 0) return null;
  const workBySource = countSourceWork(collectCountedMemories(state.creeps, state.spawningMemories));
  const choices: HarvesterSourceChoice[] = [];
  for (const s of state.sources) {
    if (s.id === options.excludeId) continue;
    choices.push({
      id: s.id,
      work: workBySource.get(s.id) ?? 0,
      energy: s.energy,
      range: creep.pos.getRangeTo(s),
      openSpots: options.requireOpenSpot ? countOpenSpots(creep, s, state) : 1,
    });
  }
  const id = pickHarvesterSource(choices, options);
  return id ? (state.sources.find((s) => s.id === id) ?? null) : null;
}

export const run = (creep: Creep, state: RoomState): void => {
  delete creep.memory.building;
  const hauling = isWorking(creep.memory.working === true, creep.store[RESOURCE_ENERGY], creep.store.getFreeCapacity());
  creep.memory.working = hauling;

  if (!hauling) {
    if (creep.store[RESOURCE_ENERGY] === 0 && pickupLooseEnergy(creep, state)) {
      delete creep.memory.miningSpot;
      return;
    }
    let source = creep.memory.sourceId ? Game.getObjectById(creep.memory.sourceId as Id<Source>) : null;
    if (!source) {
      source = findBestSource(creep, state);
      creep.memory.sourceId = source?.id;
    }
    if (!source) return;
    if (source.energy === 0) {
      delete creep.memory.miningSpot;
      const fallback = findBestSource(creep, state, { excludeId: source.id, requireEnergy: true, requireOpenSpot: true });
      if (fallback) {
        creep.say("↪️");
        harvestAtSpot(creep, fallback, state);
      } else {
        creep.say("⏳ wait");
      }
      return;
    }
    harvestAtSpot(creep, source, state);
    return;
  }

  delete creep.memory.miningSpot;
  const sites = state.logistics?.hub ? state.logistics.builderSites : state.constructionSites;
  const buildId = sites.length > 0 ? pickBuildTargetId(sites, { sources: state.sources, spawns: state.spawns }) : undefined;
  const buildTarget = buildId ? sites.find((s) => s.id === buildId) : undefined;
  const controller = creep.room.controller;
  const fallbackPos = buildTarget?.pos ?? controller?.pos;
  const returnSource =
    (creep.memory.sourceId ? state.sources.find((s) => s.id === creep.memory.sourceId) : undefined) ??
    state.sources.reduce<Source | undefined>((best, s) => (!best || creep.pos.getRangeTo(s) < creep.pos.getRangeTo(best) ? s : best), undefined);

  const hasFreeProd = state.structures.some(
    (s) => (s.structureType === STRUCTURE_SPAWN || s.structureType === STRUCTURE_EXTENSION) && s.store.getFreeCapacity(RESOURCE_ENERGY) > 0,
  );
  const accept = (target: EnergyDeliveryTarget): boolean => {
    if (state.logistics?.hub) return target.structureType !== STRUCTURE_CONTAINER || target.id === state.logistics.hub.id;
    if (!fallbackPos || !returnSource) return true;
    if (target.structureType === STRUCTURE_CONTAINER || target.structureType === STRUCTURE_STORAGE) return !hasFreeProd;
    return preferEnergyDelivery({
      toTarget: creep.pos.getRangeTo(target),
      targetToSource: target.pos.getRangeTo(returnSource.pos),
      toFallback: creep.pos.getRangeTo(fallbackPos),
      fallbackToSource: fallbackPos.getRangeTo(returnSource.pos),
    });
  };

  if (deliverEnergy(creep, state, accept)) return;
  if (state.logistics?.hub) {
    if (buildTarget && creep.pos.inRangeTo(buildTarget, 3)) creep.build(buildTarget);
    return;
  }
  if (buildTarget) {
    creep.say("🚧 build");
    if (creep.build(buildTarget) === ERR_NOT_IN_RANGE) moveCreepTo(creep, buildTarget, { range: 1, visualizePathStyle: { stroke: "#00ff00" } });
    return;
  }
  if (controller) {
    creep.say("⚡ upgrade");
    if (creep.upgradeController(controller) === ERR_NOT_IN_RANGE) moveCreepTo(creep, controller, { range: 1, visualizePathStyle: { stroke: "#00ff00" } });
  }
};
