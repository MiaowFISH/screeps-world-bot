# ARCHITECTURE.md

## 运行时模型

Screeps 引擎每 tick 调用一次 `loop`，产物为单文件 CommonJS `dist/main.cjs`，没有文件系统与 `process`。跨 tick 状态集中在 `Memory`（`version`、`config`、`rooms`、`creeps`、`stats`）和引擎全局堆缓存：

- **永久按房缓存**：地形掩码 `Uint8Array(2500)`（`findTerrainMasks`）、静态阻挡坐标（`findStaticBlockerKeys`：Source / Controller / Mineral）、增量蓝图编译结果（`compileBlueprint` 按 `WeakMap<RoomBlueprint, Map<rcl, CompiledBlueprint>>` 缓存）。
- **结构签名跨 tick 缓存**：底图移动矩阵（`buildMovementMatrix` 配合 `Uint8Array(2500)` 道路掩码，只要房间路网/阻挡结构/己方障碍工地签名未变即跨 tick 直接复用）、蓝图与通用建造规划（`runBlueprintBuild` / `planConstruction` 在输入签名不变且无待建项时短路跳过）。
- **单 tick 复用快照**：`collectRoomState` 每房每 tick 只做一次 `FIND_STRUCTURES`，单次遍历同时产出 `structures`、`spawns`、`towers`、`containers`、`roads`、`roadKeys`、`blockingStructures` 与 `damagedStructures`，直接注入 `blockingStructureCache` 和 `primeRoomPathCache`，避免热路径重复 `room.find`。
- **路径跨 tick 复用**：每只 Creep 缓存当前目标路径最长 50 tick，目标不变且剩余格无新阻挡时直接沿用；同 tick 通过 `traffic.ts` 统一结算对向换位、装货位预留与受阻 3 tick 临时绕行。

引擎差异：官方 MMO 的 `Game.creeps` 不包含正在孵化的 creep；私有服 4.4.3 会把这些 creep 放进 `Game.creeps`（`spawning: true`）。`Memory.creeps` 清理必须先收集所有 `spawn.spawning.name` 白名单再删除。私有服运行 engine 4.4.3 / common 2.17.0，`terminalNode`、终端连通网格与 `pvpDamage` 等已通过 driver 兼容 mod 启用；与公开服的逐项差异及验证结论见 [docs/ENGINE-COMPARISON.md](docs/ENGINE-COMPARISON.md)。

## 当前数据流

```mermaid
flowchart TD
  L[loop] --> M[Memory 迁移 + 清理死亡 creep（白名单孵化中）]
  M --> G[按归属房分组 Game.creeps]
  G --> C[每房单次状态快照 + 注入寻路/阻塞缓存]
  C --> O[孤儿 creep 迁回最近己方活跃房]
  O --> T[Tower 攻击最近敌人 / 抢修临界 Rampart / 常规维修]
  T --> P[建造规划: 增量蓝图优先, 未知新房走极简棋盘格]
  P --> S[产兵调度: 固定物流优先借调再孵化, 通用房走分档配额]
  S --> R[角色分发: runFixedRole -> 通用 Harvester / Builder / Upgrader]
  R --> F[flushMovement 结算对向换位与临时绕行]
  F --> ST[写入 Memory.stats]
```

## 目录与模块边界

| 目录 / 文件                                                          | 职责                                                                                   | 边界                                                                 |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `src/main.ts`                                                        | tick 编排、内存清理、孤儿接管、模块分发与 stats                                        | 不含具体业务算法                                                     |
| `src/blueprints/<ROOM>/`                                             | 按房间与 RCL 阶段分文件的增量蓝图（`meta.ts` + `rclN.ts`）                             | 纯声明式增量（`add` / `retire`），每阶段相对上一阶段叠加             |
| `src/blueprints/types.ts`                                            | `RoomBlueprint`、`StageDelta` 与带缓存的 `compileBlueprint`                            | 纯函数与类型，不读 Game                                              |
| `src/room/roomState.ts`                                              | 每房单次 `FIND_STRUCTURES` 全量分类并注入寻路与阻塞缓存                                | 只采集与分类，不做决策                                               |
| `src/room/blueprintBuild.ts`                                         | 统一增量蓝图施工执行器（支持 `afterRoad` / `waitUntilClear` / 签名短路）               | 每房每 tick 至多 1 个动作                                            |
| `src/room/build.ts`                                                  | 建造总入口、共享工地排序 `pickBuildTargetId`、未知新房极简棋盘格选址                   | 无蓝图时兜底，跳过 `manualLayout`                                    |
| `src/room/logistics.ts`                                              | 统一固定物流房间调度：岗位采集、现役借调复用、双阈值增援、产兵配额                     | 同时支持直达型（`E28S57`）与中枢分工型（`E27S57`），兼容旧 `westJob` |
| `src/room/stations.ts`                                               | 固定施工工位规划 `planBuilderStations`                                                 | 避路、避物流锚点、优先紧邻中枢/仓库并沿用已有合法工位                |
| `src/room/spawn.ts`                                                  | 通用新房产兵（分档人口、有界等大身体、WORK 均衡选矿）                                  | 固定物流房优先由 `runLogisticsSpawn` 接管                            |
| `src/room/tower.ts`                                                  | Tower 攻击、临界 Rampart 抢修、分级维修与衰减能耗计算                                  | 敌人永远优先，低于 300 能量留给防御                                  |
| `src/room/mining.ts`                                                 | 通用新房矿位枚举、入口位预留、拥挤度选矿与 `harvestAtSpot`                             | 仅服务非固定矿箱阶段                                                 |
| `src/room/maintenance.ts`                                            | Creep 维修目标选择（road/container < 80%、其余 < 90%，跳过防御墙）                     | 复用 `state.damagedStructures`                                       |
| `src/room/energy.ts` / `standing.ts` / `config.ts`                   | 产兵预留额度、通用 Builder 站位避路、房间启停开关                                      | 纯规则                                                               |
| `src/role/fixed.ts`                                                  | 所有固定物流岗位：固定矿工、双矿驳、中枢车、长驳、施工工、施工车、塔车、自然退役       | 严禁 `suicide()` / `recycleCreep()`                                  |
| `src/role/harvester.ts` / `builder.ts` / `upgrader.ts` / `energy.ts` | 通用新房基础三角色与共享取能/投递/装满工作态                                           | 容器建成后 Worker 不抢 Extension 产兵能量                            |
| `src/utils/coord.ts`                                                 | 全库统一坐标工具（`coordKey`、`typedCoordKey`、`sameCoord`、`chebyshev`、`tileIndex`） | 零依赖纯函数                                                         |
| `src/utils/body.ts`                                                  | 身体部件成本与固定/通用身体构造（道路满速 2:1 非 MOVE:MOVE）                           | 纯函数                                                               |
| `src/utils/path.ts` / `traffic.ts`                                   | 真实身体疲劳寻路、道路平局优惠、跨 tick 矩阵/路径复用、同 tick 对向换位与预留格        | 不含角色业务决策                                                     |

## 通用扩张逻辑与核心工程经验

### 1. 五阶段通用扩张流水线

```mermaid
flowchart LR
  S0["0. 选址侦察<br/>双矿优先 / 核查敌塔与入口"] --> S1["1. 占领与先遣<br/>1C2M Claimer + 2名 3W2C5M 先遣工"]
  S1 --> S2["2. 交通先行<br/>矿点向中央铺高频矿路"]
  S2 --> S3["3. 中枢落地<br/>矿箱 + 中央箱 + Spawn"]
  S3 --> S4["4. 本地自治<br/>按 RCL 增量蓝图接入统一固定物流"]
```

- **选址原则**：双矿房长期产能是单矿房的两倍，优先级高于近距离单矿房；占领前先派侦察检查旧建筑归属、`tower.isActive()` 与入口通道。
- **开荒顺序**：先打通矿点到中央的高频道路，再落中央箱与 Spawn，最后放控制器长路与 Extension；避免开荒初期被长达数万容量的控制器全路拖慢 Spawn 落地。
- **接入方式**：新房只需在 `src/blueprints/<ROOM>/` 新建 `meta.ts` 与 `rcl1.ts..rclN.ts` 增量文件并注册到 `src/blueprints/index.ts`，即可零代码复制接入统一建造与固定物流引擎（远距双矿设 `separateHubCarrier: true` 与 `mineCarrierCarry: 14`，紧凑房保持直达模式）。

### 2. 高效移动、经济节约与 Creep 复用铁律

- **高效移动**：寻路成本按真实疲劳 `ceil(地形疲劳 * 非MOVE / (2 * MOVE))` 计费，道路给 1 点平局优惠；道路上 **2 个非 MOVE 配 1 个 MOVE**（如 `6C3M`、`14C7M`、`5W1C3M`）即可无视沼泽满速巡航。同 tick 统一结算对向换位，单车道支持双向满吞吐。
- **节省经济**：Worker 装满再出发；容器建成后 Worker 只吃容器/仓库，Extension/Spawn 严格隔离给产兵；矿驳增援采用 **3,600 启动 / 2,800 停班** 的迟滞回差防止抖动；纯维修交由 Tower，施工班仅在有工地时上岗。
- **施工调度**：按剩余工地进度扣除现役与孵化中 Builder 的剩余 WORK 生命周期，限制并发 WORK 不超过单个房间身体预算；Builder 使用 1 个 CARRY 缓冲，由独立 Supplier 补给，岗位数量随施工需求变化。
- **复用与自然退役**：岗位缺员先盘点并借调空闲或冗余现役 Creep（断供时允许暂借施工车或长驳救火），仍有缺口才孵化；退役 Creep 永远只交还余货并离路待命至自然到期，绝不调用 `Creep.suicide()` 或 `StructureSpawn.recycleCreep()`。

## 私有服拓扑

- 默认验证目标为本地 `server/`（Node.js 26.15.0，`.nvmrc` = `26`），远端旧服保留为 `pserver-remote`（Node.js 26.13.1）；两者均逐包安装 `@screeps/engine@4.4.3`、`@screeps/common@2.17.0`、`@screeps/backend@3.3.3`、`@screeps/driver@5.3.0`、`@screeps/launcher@4.2.1`、`@screeps/storage@5.1.4`、`@screeps/pathfinding@0.4.17`（不用 `screeps` 元包，启动 `node node_modules/@screeps/launcher/bin/screeps.js start`），LokiJS 单文件数据库 `db.json`，游戏端口 `21025`，CLI 端口 `localhost:21026`，`tickRate = 100`（约 10 tick/s），staging 用户 CPU 20。
- Node 26 原生依赖通过 `overrides` 固定为 `isolated-vm@7.0.3` 与 `nan@2.30.0`，driver runtime 在依赖安装后手动 `npm run build` 生成；`mods/no-steam-api.cjs` 在 Steam 网络不可达时跳过 Steam API 初始化，鉴权使用 `screepsmod-auth` 持久 token；`mods/engine-443-driver-compat.cjs` 补齐 engine 4.4.3 所需的 `terminalNodes`、`getTerminalGrid` 与 `terminalConnectivity` 注入。
- `bun run stage:sync` 拉取公开服 owned rooms 的地形、房间对象与 Memory 覆盖私服 staging：目标为本地 `server/`（按回环地址或 `--local` 自动识别），远端通过 `--dest pserver-remote --ssh root@100.98.76.83 --server-dir /root/screeps-world-server`；对象保留 `_id` 与状态、MMO 用户映射到 `pserver.username`、`gameTime` 对齐快照 tick、Memory 存在 `env.data["memory:<userId>"]`、重建 `terrainData` 并预置 `activeRooms`、当前构建写入 `activeWorld` 代码记录。私服旧世界自动备份 `db.json.bak-pre-stage-*`。
- 发布顺序：本地单测/构建 → `stage:sync` + `e2e --dest pserver` 验证 → 用户手动 `push:default` 到 MMO 灰度/全量；自动化不得推送公开服。
