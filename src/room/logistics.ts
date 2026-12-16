import { getRoomBlueprint, MINE_JOBS, UPGRADE_JOBS, type MineJob, type RoomBlueprint } from "../blueprints/index.js";
import { CreepRole, type LogisticsJob } from "../types.js";
import {
  FIXED_MINER_BODY,
  FIXED_MINER_ENERGY,
  FIXED_UPGRADER_BODY,
  FIXED_UPGRADER_ENERGY,
  getBodyCost,
  getBuilderBody,
  getCarrierBody,
  getCreepBody,
  getMineralCarrierBody,
  getMineralMinerBody,
} from "../utils/body.js";
import { sameCoord, type Coord } from "../utils/coord.js";
import { calculateBuilderDemand, targetSupplierCount, type BuilderDemand } from "./buildDemand.js";
import { SPAWN_ENERGY_RESERVE, TOWER_ENERGY_PRIORITY_THRESHOLD } from "./energy.js";
import type { RoomState } from "./roomState.js";
import { planBuilderStations, type BuilderStation } from "./stations.js";
import { TOWER_DEFENSE_REPAIR_MIN_ENERGY, TOWER_REPAIR_MIN_ENERGY, decayRepairEnergy, getDefenseRepairCap, hasDefenseRepairBacklog } from "./tower.js";

export { BUILDER_WORK_RANGE } from "./stations.js";
export const TOWER_CARRIER_STOP_REPAIR_ENERGY = 1000;
export const TOWER_CARRIER_HUB_RESERVE = 600;

const MINE_RELIEF_START = 3600;
const MINE_RELIEF_STOP = 2800;
const CARRIER_REASSIGN_MIN_TTL = 45;
const MINER_LEAD = 80;
const UPGRADER_LEAD = 75;
const TOWER_CARRIER_START_REPAIR_ENERGY = 2000;
const TOWER_CARRIER_START_HUB_ENERGY = 1000;
const CARRIER_LEAD: Readonly<Record<string, number>> = {
  "hub-carrier": 30,
  "mine-carrier": 75,
  "mine-relief-carrier": 0,
  supplier: 45,
  "builder-carrier": 45,
  "controller-carrier": 75,
  "mineral-carrier": 60,
};
const MINERAL_MINER_LEAD = 80;
const MINERAL_WAREHOUSE_MIN_FREE = 5000;

export function isSeparateHubCarrierActive(blueprint: RoomBlueprint, rcl: number): boolean {
  return Boolean(blueprint.separateHubCarrier && rcl >= (blueprint.separateHubCarrierMinRcl ?? 0));
}

export function targetCarrierCarry(blueprint: RoomBlueprint, job: LogisticsJob | undefined): number {
  if (job === "mine-carrier") return blueprint.mineCarrierCarry ?? 6;
  if (job === "mine-relief-carrier") return 6;
  if (job === "hub-carrier") return blueprint.hubCarrierCarry ?? 4;
  if (job === "supplier" || job === "builder-carrier") return 12;
  if (job === "controller-carrier") return 8;
  if (job === "tower-carrier") return 4;
  if (job === "mineral-carrier") return 6;
  return 0;
}

export function isUnderSpecCarrier(creep: Creep, blueprint: RoomBlueprint): boolean {
  if (creep.memory.role !== CreepRole.CARRIER && creep.memory.role !== CreepRole.SUPPLIER) return false;
  if (creep.memory.towerCarrierRetiring === true) return true;
  const job = creep.memory.logisticsJob;
  if (job === "tower-carrier" && Boolean(blueprint.controllerTower || blueprint.mineTower)) return true;
  const required = targetCarrierCarry(blueprint, job);
  return required > 0 && creep.getActiveBodyparts(CARRY) < required;
}

export interface LogisticsState {
  blueprint: RoomBlueprint;
  separateHubCarrier: boolean;
  hub?: StructureContainer;
  storage?: StructureStorage;
  northBox?: StructureContainer;
  controllerBox?: StructureContainer;
  centerLink?: StructureLink;
  controllerLink?: StructureLink;
  labs: StructureLab[];
  mineral?: { mineral: Mineral; extractor: StructureExtractor; box: StructureContainer };
  mineralActive: boolean;
  mineralHaulNeeded: boolean;
  mines: Partial<Record<MineJob, { source: Source; box: StructureContainer }>>;
  builderSites: ConstructionSite[];
  builderDemand: BuilderDemand;
  builderLimit: number;
  supplierTargetCount: number;
  pendingSupplierCount: number;
  builderStations: BuilderStation[];
  mineHaulRelief: boolean;
  controllerNeedsDelivery: boolean;
  towerSupply?: { tower: StructureTower; repairEnergy: number; needsDefenseRepair: boolean };
  workers: Map<LogisticsJob, Creep[]>;
  pending: ReadonlySet<LogisticsJob>;
  builders: Creep[];
  controllerWithdrawn: number;
  hubWithdrawn: number;
  looseClaims: Set<string>;
  builderSupplyClaims: Set<string>;
  depotWithdrawals: Map<string, number>;
}

/** 兼容线上旧 E27S57 Creep：自动将 westJob 迁移为统一 logisticsJob。 */
function normalizeLegacyJob(memory: CreepMemory): LogisticsJob | undefined {
  if (memory.logisticsJob === "builder-carrier") {
    memory.role = CreepRole.SUPPLIER;
    return (memory.logisticsJob = "supplier");
  }
  if (memory.logisticsJob) return memory.logisticsJob;
  const legacy = memory.westJob;
  if (!legacy) return undefined;
  delete memory.westJob;
  if (legacy === "miner" && memory.logisticsMine) return (memory.logisticsJob = memory.logisticsMine);
  if (legacy === "mine-carrier" || legacy === "hub-carrier" || legacy === "controller-carrier") {
    return (memory.logisticsJob = legacy);
  }
  if (legacy === "builder-carrier") {
    memory.role = CreepRole.SUPPLIER;
    return (memory.logisticsJob = "supplier");
  }
  return undefined;
}

const compareByPartThenTtl = (part: BodyPartConstant) => (a: Creep, b: Creep) =>
  b.getActiveBodyparts(part) - a.getActiveBodyparts(part) || (b.ticksToLive ?? Infinity) - (a.ticksToLive ?? Infinity) || a.name.localeCompare(b.name);

export function parkedControllerCarrierTile(logistics: LogisticsState | undefined): Coord | undefined {
  const carrier = logistics?.workers.get("controller-carrier")?.[0];
  if (logistics?.controllerNeedsDelivery && carrier?.store.getUsedCapacity() === 0 && sameCoord(carrier.pos, logistics.blueprint.controllerLoad)) {
    return logistics.blueprint.controllerLoad;
  }
  return undefined;
}

function needsJob(workers: ReadonlyMap<LogisticsJob, Creep[]>, pending: ReadonlySet<LogisticsJob>, job: LogisticsJob, lead: number, minCarry = 0): boolean {
  if (pending.has(job)) return false;
  const rawCrew = workers.get(job) ?? [];
  const crew = minCarry > 0 ? rawCrew.filter((c) => c.memory.towerCarrierRetiring !== true && c.getActiveBodyparts(CARRY) >= minCarry) : rawCrew;
  return crew.length === 0 || (crew.length === 1 && (crew[0].ticksToLive ?? Infinity) <= lead);
}

/** 先盘点并借调空闲/冗余的现役 Carrier 顶岗，断供时允许暂借施工或控制器补给车；仍有冗余且有施工需求时转岗支援 Builder。 */
function reuseSpareCarriers(
  state: RoomState,
  blueprint: RoomBlueprint,
  separateHub: boolean,
  workers: Map<LogisticsJob, Creep[]>,
  pending: ReadonlySet<LogisticsJob>,
  needed: Readonly<Record<string, boolean>>,
  starved: boolean,
  supplierTargetCount: number,
): void {
  const jobs: LogisticsJob[] = separateHub
    ? ["hub-carrier", "mine-carrier", "controller-carrier"]
    : ["mine-carrier", "mine-relief-carrier", "controller-carrier"];

  const all = state.creeps
    .filter(
      (c) =>
        !c.spawning &&
        c.memory.controlMode !== "manual" &&
        c.room.name === state.room.name &&
        c.memory.role === CreepRole.CARRIER &&
        c.getActiveBodyparts(CARRY) > 0 &&
        c.getActiveBodyparts(MOVE) > 0,
    )
    .sort(compareByPartThenTtl(CARRY));

  const isSpare = (c: Creep): boolean => {
    if (c.memory.towerCarrierRetiring === true) return false;
    const prev = c.memory.logisticsJob;
    if (!prev || (!needed[prev] && c.store.getUsedCapacity() === 0)) return true;
    const prevCrew = workers.get(prev) ?? [];
    return prevCrew.length > 1 && prevCrew[0] !== c;
  };

  for (const job of jobs) {
    const lead = CARRIER_LEAD[job] ?? 45;
    const minCarry = targetCarrierCarry(blueprint, job);
    if (!needed[job] || !needsJob(workers, pending, job, lead, minCarry)) continue;
    const candidate = all.find((c) => {
      if (c.memory.logisticsJob === job || c.memory.towerCarrierRetiring === true) return false;
      if ((c.ticksToLive ?? 0) <= Math.max(lead, CARRIER_REASSIGN_MIN_TTL)) return false;
      if (!starved && c.getActiveBodyparts(CARRY) < minCarry) return false;
      if (isSpare(c)) return true;
      const prev = c.memory.logisticsJob;
      return starved && (job === "hub-carrier" || job === "mine-carrier") && (prev === "supplier" || prev === "controller-carrier");
    });
    if (!candidate) continue;

    const prev = candidate.memory.logisticsJob;
    if (prev) {
      const next = (workers.get(prev) ?? []).filter((c) => c !== candidate);
      if (next.length > 0) workers.set(prev, next);
      else workers.delete(prev);
    }
    candidate.memory.logisticsJob = job;
    delete candidate.memory.logisticsMine;
    delete candidate.memory.logisticsCargoMine;
    delete candidate.memory.stuck;
    const list = workers.get(job);
    if (list) list.push(candidate);
    else workers.set(job, [candidate]);
  }

  if (supplierTargetCount > 0) {
    const maxActiveSuppliers = Math.max(supplierTargetCount, 2);
    const suppliers = workers.get("supplier") ?? [];
    for (const candidate of all) {
      if (suppliers.length >= maxActiveSuppliers) break;
      if (candidate.memory.logisticsJob === "supplier" || (candidate.ticksToLive ?? 0) <= CARRIER_REASSIGN_MIN_TTL) continue;
      if (!isSpare(candidate)) continue;
      const prev = candidate.memory.logisticsJob;
      if (prev) {
        const next = (workers.get(prev) ?? []).filter((c) => c !== candidate);
        if (next.length > 0) workers.set(prev, next);
        else workers.delete(prev);
      }
      candidate.memory.role = CreepRole.SUPPLIER;
      candidate.memory.logisticsJob = "supplier";
      delete candidate.memory.logisticsMine;
      delete candidate.memory.logisticsCargoMine;
      delete candidate.memory.stuck;
      suppliers.push(candidate);
      workers.set("supplier", suppliers);
    }
    suppliers.sort(compareByPartThenTtl(CARRY));
  }
}

export function collectLogistics(state: RoomState): LogisticsState | undefined {
  const blueprint = getRoomBlueprint(state.room.name);
  const controller = state.room.controller;
  if (!blueprint || !controller?.my || controller.level < 2) return undefined;

  const boxAt = (coord?: Coord) => (coord ? state.containers.find((c) => sameCoord(c.pos, coord)) : undefined);
  const linkAt = (coord?: Coord) => (coord ? (state.links ?? []).find((l) => sameCoord(l.pos, coord)) : undefined);
  const separateHubCarrier = isSeparateHubCarrierActive(blueprint, controller.level);
  const hub = boxAt(blueprint.hub);
  const northBox = boxAt(blueprint.northBox);
  const controllerBox = boxAt(blueprint.controllerBox);
  const storage = state.room.storage;
  const centerLink = linkAt(blueprint.centerLink);
  const controllerLink = linkAt(blueprint.controllerLink);
  const labs = (blueprint.labs ?? [])
    .map((coord) => (state.labs ?? []).find((lab) => sameCoord(lab.pos, coord)))
    .filter((lab): lab is StructureLab => lab !== undefined);

  const mineralAnchor = blueprint.mineral;
  const mineralBox = boxAt(mineralAnchor?.box);
  const mineralData =
    mineralAnchor &&
    state.mineral &&
    state.extractor &&
    sameCoord(state.mineral.pos, mineralAnchor.mineral) &&
    sameCoord(state.extractor.pos, mineralAnchor.mineral) &&
    mineralBox
      ? { mineral: state.mineral, extractor: state.extractor, box: mineralBox }
      : undefined;
  const warehouseFree = mineralData ? (storage?.store.getFreeCapacity?.() ?? 0) + (state.room.terminal?.store.getFreeCapacity?.() ?? 0) : 0;
  const mineralActive = Boolean(mineralData && mineralData.mineral.mineralAmount > 0 && warehouseFree >= MINERAL_WAREHOUSE_MIN_FREE);
  const mineralStock = mineralData ? (mineralData.box.store[mineralData.mineral.mineralType] ?? 0) : 0;
  const mineralHaulNeeded = Boolean(mineralData && (mineralActive || mineralStock > 0) && warehouseFree > 0);

  const mines: LogisticsState["mines"] = {};
  for (const job of MINE_JOBS) {
    const anchor = blueprint.mines[job];
    const source = state.sources.find((s) => sameCoord(s.pos, anchor.source));
    const box = boxAt(anchor.box);
    if (source && box) mines[job] = { source, box };
  }

  const pending = new Set<LogisticsJob>();
  let pendingSupplierCount = 0;
  for (const mem of state.spawningMemories) {
    if (mem.controlMode === "manual") continue;
    const job = normalizeLegacyJob(mem);
    if (job) {
      pending.add(job);
      if (job === "supplier") pendingSupplierCount += 1;
    }
  }

  const workers = new Map<LogisticsJob, Creep[]>();
  const builders: Creep[] = [];
  const freeUpgraders: Creep[] = [];
  for (const c of state.creeps) {
    if (c.spawning || c.memory.controlMode === "manual") continue;
    const job = normalizeLegacyJob(c.memory);
    if (job) {
      const list = workers.get(job);
      if (list) list.push(c);
      else workers.set(job, [c]);
    } else if (c.memory.role === CreepRole.BUILDER && c.getActiveBodyparts(WORK) > 0) builders.push(c);
    else if (c.memory.role === CreepRole.UPGRADER) freeUpgraders.push(c);
  }

  const hasUpgradeDepot = Boolean(controllerLink || controllerBox);
  if (hasUpgradeDepot) {
    for (const job of UPGRADE_JOBS) {
      if (pending.has(job) || workers.has(job)) continue;
      const creep = freeUpgraders.shift();
      if (!creep) break;
      creep.memory.logisticsJob = job;
      workers.set(job, [creep]);
    }
  }

  for (const [job, list] of workers.entries()) {
    const stationary = job === "mine-east" || job === "mine-west" || job === "upgrade-east" || job === "upgrade-west" || job === "mineral-miner";
    list.sort(stationary ? (a, b) => (a.ticksToLive ?? Infinity) - (b.ticksToLive ?? Infinity) || a.name.localeCompare(b.name) : compareByPartThenTtl(CARRY));
  }
  builders.sort(
    (a, b) =>
      b.getActiveBodyparts(WORK) * (b.ticksToLive ?? CREEP_LIFE_TIME) - a.getActiveBodyparts(WORK) * (a.ticksToLive ?? CREEP_LIFE_TIME) ||
      a.name.localeCompare(b.name),
  );

  const builderSites = state.constructionSites.filter((s) => s.my);
  const maxBuilderBody = getBuilderBody(state.room.energyCapacityAvailable, 50, 1);
  const maxBuilderWorkParts = maxBuilderBody.filter((part) => part === WORK).length;
  const pendingBuilderWorkParts = state.spawningMemories
    .filter((memory) => memory.controlMode !== "manual" && memory.role === CreepRole.BUILDER)
    .map((memory) => memory.workParts ?? 1);
  const builderDemand = calculateBuilderDemand(
    builderSites,
    builders.map((builder) => ({ workParts: builder.getActiveBodyparts(WORK), ticksToLive: builder.ticksToLive })),
    pendingBuilderWorkParts,
    maxBuilderWorkParts,
    maxBuilderBody.length * CREEP_SPAWN_TIME,
  );
  const builderLimit = builderDemand.activeBuilderLimit;
  const depots = [hub, northBox, storage].filter((d): d is StructureContainer | StructureStorage => d !== undefined);
  const builderStations = planBuilderStations(state, blueprint, builders, builderSites, builderLimit, depots);
  const allBuildersSelfSupplied =
    builderStations.length > 0 && builderStations.length >= builderDemand.targetBuilderCount && builderStations.every((s) => s.depots.length > 0);
  const supplierTargetCount = (hub || storage) && !allBuildersSelfSupplied ? targetSupplierCount(builderDemand.targetBuilderCount) : 0;

  const mineEnergy = MINE_JOBS.reduce((sum, job) => sum + (mines[job]?.box.store[RESOURCE_ENERGY] ?? 0), 0);
  const mineHaulRelief =
    !separateHubCarrier &&
    controller.level >= 5 &&
    MINE_JOBS.every((job) => Boolean(mines[job])) &&
    (mineEnergy >= MINE_RELIEF_START || (state.room.memory.mineHaulRelief === true && mineEnergy > MINE_RELIEF_STOP));
  if (mineHaulRelief) state.room.memory.mineHaulRelief = true;
  else delete state.room.memory.mineHaulRelief;

  const hasControllerLink = Boolean(centerLink && controllerLink);
  const controllerNeedsDelivery = !hasControllerLink && controllerBox ? controllerBox.store[RESOURCE_ENERGY] <= (separateHubCarrier ? 1600 : 800) : false;
  const activeTowers = state.towers.filter((t) => (typeof t.isActive === "function" ? t.isActive() : true));
  const towerTarget = activeTowers.slice().sort((a, b) => a.store[RESOURCE_ENERGY] - b.store[RESOURCE_ENERGY])[0];
  const defenseCap = state.defenseRepairCap ?? getDefenseRepairCap(controller.level);
  const towerSupply = towerTarget
    ? {
        tower: towerTarget,
        repairEnergy: decayRepairEnergy(towerTarget, state.damagedStructures),
        needsDefenseRepair: hasDefenseRepairBacklog(state.damagedStructures, defenseCap),
      }
    : undefined;

  const hasBuffer = Boolean((hub && hub.store[RESOURCE_ENERGY] > 0) || (storage && storage.store[RESOURCE_ENERGY] > 0));
  reuseSpareCarriers(
    state,
    blueprint,
    separateHubCarrier,
    workers,
    pending,
    {
      "hub-carrier": Boolean(separateHubCarrier && (hub || storage)),
      "mine-carrier": MINE_JOBS.some((job) => Boolean(mines[job])),
      "mine-relief-carrier": mineHaulRelief && workers.has("mine-carrier"),
      "controller-carrier": Boolean(!hasControllerLink && controllerBox),
    },
    !hasBuffer,
    supplierTargetCount,
  );

  return {
    blueprint,
    separateHubCarrier,
    hub,
    storage,
    northBox,
    controllerBox,
    centerLink,
    controllerLink,
    labs,
    mineral: mineralData,
    mineralActive,
    mineralHaulNeeded,
    mines,
    builderSites,
    builderDemand,
    builderLimit,
    supplierTargetCount,
    pendingSupplierCount,
    builderStations,
    mineHaulRelief,
    controllerNeedsDelivery,
    towerSupply,
    workers,
    pending,
    builders,
    controllerWithdrawn: 0,
    hubWithdrawn: 0,
    looseClaims: new Set(),
    builderSupplyClaims: new Set(),
    depotWithdrawals: new Map(),
  };
}

export function refillAmount(stock: number, reserved: number, free: number): number {
  return Math.max(0, Math.min(stock - reserved, free));
}

export function getLogisticsBody(
  blueprint: RoomBlueprint,
  role: CreepRole,
  job: LogisticsJob | undefined,
  budget: number,
  builderWorkParts = 50,
  builderMinimumWorkParts = 5,
): BodyPartConstant[] {
  if (job === "mine-east" || job === "mine-west") return budget >= FIXED_MINER_ENERGY ? [...FIXED_MINER_BODY] : getCreepBody(CreepRole.HARVESTER, budget);
  if (job === "upgrade-east" || job === "upgrade-west")
    return budget >= FIXED_UPGRADER_ENERGY ? [...FIXED_UPGRADER_BODY] : getCreepBody(CreepRole.UPGRADER, budget);
  if (job === "mine-carrier") {
    const carry = blueprint.mineCarrierCarry ?? 6;
    return getCarrierBody(carry, Math.ceil(carry / 2), budget);
  }
  if (job === "mine-relief-carrier") return getCarrierBody(6, 3, budget);
  if (job === "hub-carrier") {
    const carry = blueprint.hubCarrierCarry ?? 4;
    return getCarrierBody(carry, carry <= 4 ? 4 : Math.ceil(carry / 2), budget);
  }
  if (job === "mineral-miner") return getMineralMinerBody(budget);
  if (job === "mineral-carrier") return getMineralCarrierBody(budget);
  if (job === "supplier" || job === "builder-carrier" || role === CreepRole.SUPPLIER) return getCarrierBody(12, 6, budget);
  if (job === "controller-carrier") return getCarrierBody(8, 4, budget);
  if (job === "tower-carrier") return getCarrierBody(4, 2, budget);
  if (role === CreepRole.BUILDER) return getBuilderBody(budget, builderWorkParts, builderMinimumWorkParts);
  return getCreepBody(role, budget);
}

interface Assignment {
  role: CreepRole;
  job?: LogisticsJob;
  source?: Source;
  emergency?: boolean;
}

function nextAssignment(state: RoomState, logistics: LogisticsState): Assignment | undefined {
  const {
    blueprint,
    separateHubCarrier,
    workers,
    pending,
    mines,
    hub,
    storage,
    controllerBox,
    centerLink,
    controllerLink,
    mineralActive,
    mineralHaulNeeded,
    builderDemand,
    supplierTargetCount,
    pendingSupplierCount,
    towerSupply,
  } = logistics;
  const availableMines = MINE_JOBS.filter((job) => Boolean(mines[job]));
  const hasBuffer = Boolean((hub && hub.store[RESOURCE_ENERGY] > 0) || (storage && storage.store[RESOURCE_ENERGY] > 0));
  const stockedMine = availableMines.some((job) => (mines[job]?.box.store[RESOURCE_ENERGY] ?? 0) > 0);
  const hasAnyMiner = availableMines.some((job) => workers.has(job) || pending.has(job));
  const mineCarrierReady = workers.has("mine-carrier");
  const hasControllerLink = Boolean(centerLink && controllerLink);
  const hasUpgradeDepot = Boolean(controllerLink || controllerBox);

  if (separateHubCarrier && (hasBuffer || stockedMine || hasAnyMiner) && needsJob(workers, pending, "hub-carrier", 0)) {
    return { role: CreepRole.CARRIER, job: "hub-carrier", emergency: true };
  }
  if (availableMines.length > 0 && (stockedMine || hasAnyMiner) && needsJob(workers, pending, "mine-carrier", 0)) {
    return { role: CreepRole.CARRIER, job: "mine-carrier", emergency: !hasBuffer };
  }
  if (mineCarrierReady || hasBuffer || state.room.energyAvailable >= FIXED_MINER_ENERGY) {
    for (const job of availableMines) {
      if (needsJob(workers, pending, job, MINER_LEAD)) return { role: CreepRole.HARVESTER, job, source: mines[job]!.source };
    }
  }
  if (!hasBuffer && !stockedMine && !hasAnyMiner) {
    const mobile =
      state.creeps.filter((c) => !c.spawning && c.memory.controlMode !== "manual" && c.memory.role === CreepRole.HARVESTER && !c.memory.logisticsJob).length +
      state.spawningMemories.filter((m) => m.controlMode !== "manual" && m.role === CreepRole.HARVESTER && !m.logisticsJob).length;
    if (mobile === 0) return { role: CreepRole.HARVESTER, source: state.sources[0], emergency: true };
  }
  if (
    separateHubCarrier &&
    (hub || storage) &&
    needsJob(workers, pending, "hub-carrier", CARRIER_LEAD["hub-carrier"], targetCarrierCarry(blueprint, "hub-carrier"))
  ) {
    return { role: CreepRole.CARRIER, job: "hub-carrier" };
  }
  if (availableMines.length > 0 && needsJob(workers, pending, "mine-carrier", CARRIER_LEAD["mine-carrier"], targetCarrierCarry(blueprint, "mine-carrier"))) {
    return { role: CreepRole.CARRIER, job: "mine-carrier" };
  }
  if (
    !hasControllerLink &&
    controllerBox &&
    needsJob(workers, pending, "controller-carrier", CARRIER_LEAD["controller-carrier"], targetCarrierCarry(blueprint, "controller-carrier"))
  ) {
    return { role: CreepRole.CARRIER, job: "controller-carrier" };
  }
  if (hasUpgradeDepot) {
    for (const job of UPGRADE_JOBS) if (needsJob(workers, pending, job, UPGRADER_LEAD)) return { role: CreepRole.UPGRADER, job };
  } else {
    const hasUpgrader =
      state.creeps.some((c) => !c.spawning && c.memory.role === CreepRole.UPGRADER) || state.spawningMemories.some((m) => m.role === CreepRole.UPGRADER);
    if (!hasUpgrader) return { role: CreepRole.UPGRADER };
  }

  const suppliers = workers.get("supplier") ?? [];
  const minSupplierCarry = getLogisticsBody(blueprint, CreepRole.SUPPLIER, "supplier", state.room.energyCapacityAvailable).filter(
    (part) => part === CARRY,
  ).length;
  const specSuppliers = minSupplierCarry > 0 ? suppliers.filter((s) => s.getActiveBodyparts(CARRY) >= minSupplierCarry) : suppliers;
  const supplierReplacementDue = pendingSupplierCount === 0 && specSuppliers.some((supplier) => (supplier.ticksToLive ?? Infinity) <= CARRIER_LEAD.supplier);
  if (supplierTargetCount > 0 && (specSuppliers.length + pendingSupplierCount < supplierTargetCount || supplierReplacementDue)) {
    return { role: CreepRole.SUPPLIER, job: "supplier" };
  }
  if (builderDemand.buildersToSpawn > 0) return { role: CreepRole.BUILDER };
  if (
    logistics.mineHaulRelief &&
    mineCarrierReady &&
    needsJob(workers, pending, "mine-relief-carrier", 0, targetCarrierCarry(blueprint, "mine-relief-carrier"))
  ) {
    return { role: CreepRole.CARRIER, job: "mine-relief-carrier" };
  }
  const hasDedicatedTowerSupply = Boolean(blueprint.controllerTower || blueprint.mineTower);
  const hasTowerDepot =
    (hub && hub.store[RESOURCE_ENERGY] >= TOWER_CARRIER_START_HUB_ENERGY) || (storage && storage.store[RESOURCE_ENERGY] >= TOWER_CARRIER_START_HUB_ENERGY);
  const towerNeedsCarrier =
    !hasDedicatedTowerSupply &&
    towerSupply !== undefined &&
    towerSupply.tower.store[RESOURCE_ENERGY] < TOWER_ENERGY_PRIORITY_THRESHOLD &&
    (towerSupply.tower.store[RESOURCE_ENERGY] < TOWER_REPAIR_MIN_ENERGY ||
      towerSupply.repairEnergy >= TOWER_CARRIER_START_REPAIR_ENERGY ||
      (towerSupply.needsDefenseRepair && towerSupply.tower.store[RESOURCE_ENERGY] < TOWER_DEFENSE_REPAIR_MIN_ENERGY));
  if (!separateHubCarrier && towerNeedsCarrier && hasTowerDepot && needsJob(workers, pending, "tower-carrier", 0)) {
    return { role: CreepRole.CARRIER, job: "tower-carrier" };
  }
  if (mineralActive && needsJob(workers, pending, "mineral-miner", MINERAL_MINER_LEAD)) {
    return { role: CreepRole.HARVESTER, job: "mineral-miner" };
  }
  if (mineralHaulNeeded && needsJob(workers, pending, "mineral-carrier", CARRIER_LEAD["mineral-carrier"], targetCarrierCarry(blueprint, "mineral-carrier"))) {
    return { role: CreepRole.CARRIER, job: "mineral-carrier" };
  }
  return undefined;
}

export function runLogisticsSpawn(state: RoomState): boolean {
  const logistics = state.logistics;
  const capacity = state.room.energyCapacityAvailable;
  if (!logistics || capacity < 550 || (!logistics.hub && !logistics.storage && logistics.workers.size === 0)) return false;

  const assignment = nextAssignment(state, logistics);
  state.spawnReserve = SPAWN_ENERGY_RESERVE;
  if (!assignment) return true;

  const { role, job, source, emergency } = assignment;
  const available = state.room.energyAvailable;
  const builderWorkParts = role === CreepRole.BUILDER ? logistics.builderDemand.workPartsToSpawn : 50;
  const builderMinimumWorkParts = Math.min(5, logistics.builderDemand.workPartsToSpawn || 1);
  const body = getLogisticsBody(logistics.blueprint, role, job, emergency ? available : capacity, builderWorkParts, builderMinimumWorkParts);
  const cost = getBodyCost(body);
  state.spawnReserve = Math.max(state.spawnReserve, cost);

  const spawn = state.spawns.find((s) => !s.spawning && s.isActive());
  if (!spawn || body.length === 0 || available < cost) return true;

  const memory: CreepMemory = { role, room: state.room.name };
  if (job) memory.logisticsJob = job;
  if (role === CreepRole.BUILDER) memory.workParts = body.filter((part) => part === WORK).length;
  if (source) {
    memory.sourceId = source.id;
    memory.workParts = body.filter((p) => p === WORK).length;
  }
  const name = `${role}_${state.room.name}_${Game.time}`;
  const result = spawn.spawnCreep(body, name, { memory });
  if (result === OK) console.log(`[spawn] ${state.room.name}/${spawn.name} -> ${name}`);
  else if (result !== ERR_NOT_ENOUGH_ENERGY) console.log(`[spawn] ${state.room.name}/${spawn.name} -> ${name} failed: ${result}`);
  return true;
}
