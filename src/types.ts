import type { MineJob, UpgradeJob } from "./blueprints/index.js";

export type LogisticsJob =
  | MineJob
  | UpgradeJob
  | "controller-carrier"
  | "mine-carrier"
  | "mine-relief-carrier"
  | "hub-carrier"
  | "builder-carrier"
  | "supplier"
  | "tower-carrier"
  | "mineral-miner"
  | "mineral-carrier";

declare global {
  interface RoomConfig {
    enabled?: boolean;
  }

  interface ExpansionConfig {
    enabled?: boolean;
    fromRoom?: string;
    targetRoom?: string;
  }

  interface MemoryConfig {
    rooms?: Record<string, RoomConfig>;
    expansion?: ExpansionConfig;
  }

  interface MovementStats {
    pathCalls: number;
    turns: number;
    maxTurns: number;
  }

  interface RoomStats {
    rcl: number;
    energyAvailable: number;
    energyCapacityAvailable: number;
  }

  interface MemoryStats {
    time: number;
    cpu: { used: number; limit: number; bucket: number };
    creeps: number;
    rooms: Record<string, RoomStats>;
    movement?: MovementStats;
  }

  interface StuckMemory {
    x: number;
    y: number;
    ticks: number;
    attempts: number;
  }

  interface RoomMemory {
    spawnWaitSince?: number;
    manualLayout?: boolean;
    mineHaulRelief?: true;
    /** 可选：手动指定前两座输入 Lab 的目标矿物，未设时默认把本房基础矿物填入首座输入 Lab。 */
    labInputs?: [ResourceConstant?, ResourceConstant?];
  }

  interface Memory {
    version?: number;
    config?: MemoryConfig;
    stats?: MemoryStats;
  }

  interface CreepMemory {
    role?: string;
    controlMode?: "manual";
    logisticsJob?: LogisticsJob;
    logisticsMine?: MineJob;
    logisticsCargoMine?: MineJob;
    /** 兼容线上旧 E27S57 Creep，由 collectLogistics 首次读取时自动迁移到 logisticsJob。 */
    westJob?: string;
    towerCarrierRetiring?: boolean;
    controllerTowerSupplied?: boolean;
    room?: string;
    building?: boolean;
    working?: boolean;
    sourceId?: string;
    workParts?: number;
    miningSpot?: { x: number; y: number; sourceId: string };
    energyWaitTicks?: number;
    filling?: boolean;
    builderStation?: { x: number; y: number };
    /** 跨房开拓目标房间（Claimer / Pioneer 使用）。 */
    targetRoom?: string;
    /** 开拓先锋岗位：west/east 负责各自矿点铺路与建箱，builder 负责中央箱、Spawn 与冲级。 */
    pioneerSlot?: "west" | "east" | "builder";
    stuck?: StuckMemory;
  }
}

export enum CreepRole {
  BUILDER = "Builder",
  WORKER = "Worker",
  UPGRADER = "Upgrader",
  HARVESTER = "Harvester",
  CARRIER = "Carrier",
  SUPPLIER = "Supplier",
  CLAIMER = "Claimer",
  PIONEER = "Pioneer",
}
