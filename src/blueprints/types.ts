import { coordKey, typedCoordKey, type Coord } from "../utils/coord.js";

export type MineJob = "mine-east" | "mine-west";
export type UpgradeJob = "upgrade-west" | "upgrade-east";

export const MINE_JOBS: readonly MineJob[] = ["mine-east", "mine-west"];
export const UPGRADE_JOBS: readonly UpgradeJob[] = ["upgrade-west", "upgrade-east"];

export interface BuildItem extends Coord {
  type: BuildableStructureConstant;
  /** 仅当同格已存在 Road 时才允许放置（例如西门 Rampart）。 */
  afterRoad?: boolean;
  /** 仅当同格没有非 Rampart 阻挡结构时才允许放置（例如等待手动清墙后的西门 Road）。 */
  waitUntilClear?: boolean;
}

export interface StageDelta {
  rcl: number;
  add?: readonly BuildItem[];
  retire?: readonly BuildItem[];
}

export interface MineAnchor {
  source: Coord;
  box: Coord;
  load: Coord;
  unload: Coord;
  storageDock?: Coord;
}

export interface MineralAnchor {
  mineral: Coord;
  box: Coord;
  load: Coord;
}

export interface RoomBlueprint {
  room: string;
  spawn: Coord;
  hub: Coord;
  storage: Coord;
  controllerBox: Coord;
  controllerLoad: Coord;
  controllerUnload: Coord;
  upgradeStands: Readonly<Record<UpgradeJob, Coord>>;
  mines: Readonly<Record<MineJob, MineAnchor>>;
  carrierWait: Coord;
  builderWait?: Coord;
  /** 中枢车常驻调度格位（优先 1 步触达 Storage / Terminal / Center Link）。 */
  hubWait?: Coord;
  towerLoad?: Coord;
  towerUnload?: Coord;
  /** 可选：由 controller-carrier 北上顺路补能的中央塔坐标（每趟最多补 70，塔满时全给控制器箱）。 */
  controllerTower?: Coord;
  /** 可选：由 mine-carrier 顺带补能的近箱塔坐标。 */
  mineTower?: Coord;
  /** 可选：需要额外保留供装货的北箱坐标（如 E28S57 RCL4+）。 */
  northBox?: Coord;
  northLoad?: Coord;
  /** true 时矿驳只负责矿箱→中央箱/Storage，由独立 hub-carrier 给产兵/塔/Lab 供能。 */
  separateHubCarrier?: boolean;
  /** 可选：达到该 RCL 后才启用独立 hub-carrier（兼容同房间低 RCL 阶段行为）。 */
  separateHubCarrierMinRcl?: number;
  /** 独立 hub-carrier 目标 CARRY 数；默认 4。 */
  hubCarrierCarry?: number;
  /** 矿驳目标 CARRY 数（按 2:1 配 MOVE）；默认 6（6C3M），远距双矿可设 14（14C7M）。 */
  mineCarrierCarry?: number;
  /** 中央发射 Link 坐标。 */
  centerLink?: Coord;
  /** 控制器接收 Link 坐标。 */
  controllerLink?: Coord;
  /** 房间矿物采集锚点（Extractor + 矿箱 + 装货位）。 */
  mineral?: MineralAnchor;
  /** 房间 Lab 坐标清单（前两座为输入 Lab，其余为输出 Lab）。 */
  labs?: readonly Coord[];
  /** 可选：占领后自动清障时需要保留的 constructedWall 坐标白名单（未设时不主动清理蓝图外旧墙）。 */
  protectedWalls?: readonly Coord[];
  /** 按 RCL 升序排列的增量阶段，每阶段都是上一状态的增量。 */
  stages: readonly StageDelta[];
}

export interface CompiledBlueprint {
  items: readonly BuildItem[];
  retired: readonly BuildItem[];
  roadKeys: ReadonlySet<string>;
  extensionKeys: ReadonlySet<string>;
  allowedTypedKeys: ReadonlySet<string>;
}

export function buildItems(
  type: BuildableStructureConstant,
  coords: ReadonlyArray<readonly [number, number] | Coord>,
  options?: Pick<BuildItem, "afterRoad" | "waitUntilClear">,
): BuildItem[] {
  return coords.map((point) => {
    const [x, y] = Array.isArray(point) ? point : [(point as Coord).x, (point as Coord).y];
    return options ? { type, x, y, ...options } : { type, x, y };
  });
}

const compiledCache = new WeakMap<RoomBlueprint, Map<number, CompiledBlueprint>>();

/** 按 RCL 累加应用各阶段增量（add/retire），返回当前控制器等级的完整生效蓝图。 */
export function compileBlueprint(blueprint: RoomBlueprint, rcl: number): CompiledBlueprint {
  let byRcl = compiledCache.get(blueprint);
  if (!byRcl) {
    byRcl = new Map();
    compiledCache.set(blueprint, byRcl);
  }
  const clamped = Math.max(0, Math.min(8, rcl));
  const cached = byRcl.get(clamped);
  if (cached) return cached;

  const active = new Map<string, BuildItem>();
  const retired = new Map<string, BuildItem>();
  for (const stage of blueprint.stages) {
    if (stage.rcl > clamped) continue;
    for (const item of stage.retire ?? []) {
      const key = typedCoordKey(item.type, item);
      active.delete(key);
      retired.set(key, item);
    }
    for (const item of stage.add ?? []) {
      const key = typedCoordKey(item.type, item);
      retired.delete(key);
      active.set(key, item);
    }
  }

  const items = [...active.values()];
  const roadKeys = new Set<string>();
  const extensionKeys = new Set<string>();
  for (const item of items) {
    if (item.type === STRUCTURE_ROAD) roadKeys.add(coordKey(item));
    else if (item.type === STRUCTURE_EXTENSION) extensionKeys.add(coordKey(item));
  }

  const result: CompiledBlueprint = {
    items,
    retired: [...retired.values()],
    roadKeys,
    extensionKeys,
    allowedTypedKeys: new Set(active.keys()),
  };
  byRcl.set(clamped, result);
  return result;
}
