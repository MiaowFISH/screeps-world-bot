# ARCHITECTURE.md

## 运行时模型

Screeps 引擎每 tick 调用一次 `loop`。代码以单文件 CommonJS 加载，没有文件系统和 `process`。跨 tick 状态只有三类：

- `Memory`：持久化 JSON，大小有限，适合放决策状态
- `RawMemory.segments`：大块临时数据，跨 shard 用 `InterShardMemory`
- 引擎全局堆：进程重启后丢失，适合缓存，不适合存唯一真相

当前 bot 使用 `Memory.creeps`（角色状态）、`Memory.version` + `Memory.config`（结构版本与房间开关）、`Memory.rooms`（每房 `spawnWaitSince`：spawn 开始攒目标身体成本的 tick；`manualLayout`：true 时完全跳过自动建造规划；不再处理的房间会清掉这些字段，空条目删除）、`Memory.stats`（每 tick 覆盖的 CPU / 经济快照）。运行时缓存全部按 tick 失效：`src/room/roomState.ts` 的 `blockingStructureCache`（room + tick）、`src/utils/path.ts` 的移动成本矩阵与移动路径缓存（tick 变化即清空）、`src/room/build.ts` 的 `planSignatures`（上一次规划没有产出时记录输入签名，签名不变就跳过地形快照、PathFinder 与候选扫描）。

引擎差异：官方 MMO 的 `Game.creeps` 不包含正在孵化的 creep；私有服 4.3.3 会把这些 creep 放进 `Game.creeps`（`spawning: true`）。因此 `Memory.creeps` 清理必须先收集所有 `spawn.spawning.name` 并跳过这些名字。若只按 `Game.creeps` 清理，官方引擎会在 `spawnCreep` 后第一 tick 删掉待孵化 creep 的 Memory，孵化完成后该 creep 没有 role，直接变成废人；私有服因引擎行为相反，测不出这个问题。

## 当前数据流

```mermaid
flowchart TD
  L[loop] --> M[Memory 迁移 + 清理死亡 creep（保留孵化中）]
  M --> G[按房间分组 Game.creeps]
  G --> C[每房一次状态快照: sources / my structures / hostiles / sites]
  C --> T[每房 tower: 攻击最近敌人 / 修最低 hits 比例]
  C --> P[每房自动建造: 最多 1 个 site]
  C --> S[每房空闲 spawn 产兵]
  S --> R[按 role 分发 creep.run]
  R --> H[harvester]
  R --> B[builder]
  R --> U[upgrader]
  R --> A[carrier]
  R --> ST[loop 末尾覆盖写 Memory.stats]
```

房间层只维护 tick 内快照，没有跨 tick 状态机；任务层、情报层和 CPU 降级尚未引入。

`E28S57` 的固定物流由 `src/room/logisticsLayout.ts` 定义。RCL2 先从基地箱 `(31,32)` 为控制器箱 `(25,14)` 的施工供能，长驳在 `(26,15)` 给 `(26,14)` 上的 Builder 交货。箱子建成后，两名 Upgrader 在 `(24,13)` 和 `(25,13)` 固定取用控制器箱，手头还能升级两 tick 时就预约补货。同一 tick 的两个取能请求共享库存账，箱子存量低于阈值时长驳再发车。

固定物流产兵优先维持采集和矿区运力，再补建造、长驳和升级岗位。尚未由固定矿工和短驳接管的矿源优先各补一名移动 Harvester，再各补到两名。空缺矿源的首名移动 Harvester 用当前能量选择可负担的身体，已在孵化的 Harvester 计入矿源配额。

RCL3 蓝图在 `(28,29)`、`(29,30)`、`(30,31)`、`(29,34)`、`(30,33)` 增加五座 Extension，并在道路 `(35,38)`、`(30,39)` 上叠建矿箱。旧 Extension 工地按类型清理。等可用名额里的新工地完工后，再逐座拆除列入迁移的旧 Extension，为最后的工地腾位。Builder 在基地箱 `(31,32)` 上施工。等 `(27,27)` 至 `(31,31)` 的五格斜路全部建成，长驳改到 `(31,31)` 装货，短驳仍在 `(31,33)` 卸货。道路缺一格时长驳回到 `(30,32)` 装货。每座可用矿箱由一个固定 Harvester 采集，短驳优先补 Spawn/Extension，余量送到基地箱。原有矿工在切换期间继续供能，岗位在换班前孵化接替者。

RCL4 迁移以 `src/room/rcl4Layout.ts` 的 RAW 坐标为准，先补齐 20 座 Extension，再建中置 Storage、北箱和剩余道路。迁移期间按工地和孵化能量补到两名 Builder，施工 Carrier 从中央箱或新 Storage 给工位供料。矿驳优先补产兵设施，再卸入仓库，临近降级且控制器箱见底时承担保底投递。既有控制器长驳可在迁移期间借调至施工。空闲施工人员按 RCL4 蓝图避让道路，含尚未铺设的路格。布局齐备后超编 Builder 和临时供料 Carrier 交还余货、路外待命直到自然到期，控制器恢复常态运输和升级。

source 分配：harvester 只在产兵时用 `PathFinder` 计算 spawn → source（goal 为 `{ pos, range: 1 }`）成本与 8 邻域可采矿站位容量，然后分两阶段选择：先保证每个 `!incomplete && capacity > 0` 的 source 至少 1 人（取 cost 最小者），再在未满 source（`assigned < capacity`）中最小化 `cost * (assigned + 1)`；全满时回退 assigned 最少者，全部 incomplete 时回退全局 assigned 最少者且每房每次只 log 一次。成本矩阵与 role 移动共用 body 耗时模型：按该 harvester 的 MOVE 数 m 计算 `max(2m, 疲劳)`（road 1 / plain 2 / swamp 10），已建成 road 降为 `2m`；低 MOVE 的 creep 在沼泽更慢，因而更倾向沿 road 的 source。选定后固定 `sourceId`；builder 不固定 source（upgrader 已不采矿），按 `crowd / capacity` 动态选最不拥挤且未满的 source（crowd = 绑定该 source 的 harvester 数 + 该 source 8 邻域内其余己方 creep 数，含孵化中 memory，同一 creep 不重复计），并列取距 creep 最近者，全满回退 crowd 最少者；需要能量时先从有存量的 extension withdraw，tower 不作取能目标，spawn 默认也不作取能目标。`RoomState.sources` 已按 `spawn.pos.getRangeTo(source)` 升序排序，无 spawn 时保持原序。
矿位认领：`src/room/mining.ts` 的 `miningSpots(source, terrain, blocked)` 枚举 source 8 邻域内非墙、非阻挡结构、非不可走工地的格，按沼泽后置再按 y/x 排序；`pickMiningSpot` 在排除其他 creep 当前位置与已认领矿位后选最近格，距离相同按 y/x；`reserveEntry` 让 source 上还没有其他 harvester 时先跳过离 spawn 最近的入口位，先去外层位。`harvestAtSpot` 统一处理 harvester/builder 的采集：已在 source 旁时，若相邻位置有一个满仓 harvester 且自己比它更靠近 spawn（基地方向），先朝它的矿位 `creep.move` 一格，双方同 tick 交换身位；入口位上的 creep 若看到同 source 的后来者已经走到入口旁边并认领了别的矿位，也会主动让到该外层位，把入口位留给后来者。没有可交换对象或移动失败才直接采。否则复用本 creep 的有效矿位或新认领一个，再以 `range: 0` 走过去；没有空位时 `say("⏳")` 等待而不是挤人。矿位写入 `CreepMemory.miningSpot = {x, y, sourceId}`，仅当 `sourceId` 仍匹配且 creep 不处于投递/建造模式时有效，其他 creep 据此避让，死亡或换 source 后自然失效。

X 型骨架：以 spawn、所有 source、controller 为节点，两两计算 `PathFinder` 路径（goal `{ pos, range: 1 }`），再按矩阵成本做最少转向视线拉直（先对角后直线的 8 邻接通路；总成本不高于原路径段，等成本选转向更少者）。布局矩阵：地形 road 1 / plain 2 / swamp 10，已建成 road 为 1；所有 constructedWall 与其它 blocking structure 一样为 255——不再自动拆墙，墙由玩家手动拆除。除节点对路径外，再叠加 spawn 周边两族 45° 菱形网格（参考 W22N18：road 覆盖 3.56%、71% 对角边、44 个独立环）：出口只在 E/W 时半径 9×6，只在 N/S 时 6×9，否则 7×7，步长 3；出口内侧 6 格不铺网（spawn 自身相邻格除外），主菱形网沿出口主轴拉长但不接出口，给防御留缓冲。网格属于建造禁区，extension/tower/storage 必须与骨架或已有 road 的 Chebyshev 距离恰好为 1 才允许落位，绝不压 road；网格/走廊交叉格天然去重为单格路口。骨架按「离 spawn 的 Chebyshev 距离升序、再 y/x」排序，去重并排除 spawn/source/controller 自身格；road 不再由程序化布局自动创建（固定蓝图与玩家手动放置除外），骨架只用于判断建筑是否与规划 road 的 Chebyshev 距离恰好为 1；`Memory.rooms[room].manualLayout=true` 时 `planConstruction` 完全跳过，不建工地、不清理工地、不做布局自检。source/controller 的 8 邻域与完整走廊格是建造禁区（incomplete 路径不参与），因此 extension/tower/storage 不会压 road；选址在距离/评分之后优先选择与走廊 8 邻接的格，形成 road 与建筑交错的网格。每 tick 最多清理 1 个落在禁区或不可达的 extension 工地，tower 只清理禁区内的工地。规划后自检 spawn/extension/tower/storage/lab 是否都有相邻 road，缺口按房间签名只 log 一次 `[layout] ... uncovered: ...`；RCL1-3 不建 rampart/门，`collectExits` 与 6 格缓冲作为后续窄口 + 2 格门的钩子。

固定蓝图由 `src/room/blueprints.ts` 维护。E28S57 的施工顺序为前两个 Extension、42 条道路、剩余三个 Extension、基地箱和控制器箱。RCL3 追加五座 Extension 和两座矿箱。道路按最近矿源距离、Spawn 距离、蓝图顺序排序。蓝图优先于 `manualLayout`，每 tick 最多执行一个动作，优先清理蓝图外的 Extension/道路工地和 `removedContainers` 上的旧工地。已建成结构与已有工地按类型判断，道路和矿箱可以同格补建。

控制器维护：不再有 top-up 阈值或 filler 模式，upgrader 改为「装满再出发」。空仓时进入装填阶段（`CreepMemory.filling=true`），持续用 `withdrawEnergy` 取能：容器建成后只从 container/storage 取，ext/spawn 留给产兵；还没有容器时才支取高于 `state.spawnReserve` 的 extension 盈余（零头也取）；未装满前不调用 `upgradeController`，没有可支取能量就原地待命（`⏳`）直到补满，不设超时、不带着零头出发。装满（`filling=false`）后一直升级到空仓，中途不为补满折返。空仓后重新进入装填阶段，不采矿、不抢产兵能量。builder 在没有工地时先由 `src/room/maintenance.ts` 维修受损道路/容器（阈值 0.8）与其它己方结构（阈值 0.9），没有可修目标再持续升级 controller；harvester 投递目标全满时先建造，仍无工地则把剩余能量投入 controller。wall/rampart 只由 tower 维修，creep 永远跳过。spawn 的 upgrader 人口目标保持 `getRoleTargets` 原值（RCL2 为 1U）。

builder 能量等待：builder 与 upgrader 一样装满才进入工作态——`isWorking` 只在满仓或已在工作时返回 true，半载取能成功后 `memory.building` 保持 false，下一 tick 继续 `withdrawEnergy`；容器/extension 暂时空时，只要还有存活/孵化中的 harvester 且存在 container 或 extension 缓冲，就原地等待补满（`⏳`），不带着半载去工作或回采集点；房间完全没有补给来源时才把已有的半载用于建造/维修/升级。只有空手且没有可支取能量时才回退采矿。builder 空手且 `withdrawEnergy` 找不到可支取能量时，先由 `shouldWaitForEnergy` 判断是否等待——本房至少有 1 个存活/孵化中的 harvester、`energyCapacityAvailable > 300`（已有 extension 可被投递）、`energyWaitTicks < ENERGY_WAIT_TICKS`（25 tick，按 E28S57 source 到 spawn 8-9 格、1 MOVE 往返约 16-18 tick 加投递余量）且自身有空位。等待时把连续 tick 数写入 `CreepMemory.energyWaitTicks`，由 `pickStandSpot(..., "wait")` 在 spawn 周围 2-4 格选一个避开 road/蓝图 road、任何工地 2 格内和其他 creep 的站位，`moveCreepTo(range: 0)` 过去并 `say("⏳")`；下一 tick 若 extension 已有能量，`withdrawEnergy` 会自然成功并清零计数。超时、没有 harvester 或没有 extension 时清零并回退采矿，避免无 harvester 房间永久不采。harvester/filler 仍按 `pickEnergyTarget` 投递：spawn/extension 优先，低能量 tower 次之，然后 container（优先已有能量最多的一个，fill 相同按离 spawn 距离、再按固定坐标顺序），再 storage，最后高 tower 余量；spawn/ext 没满时不会投 container/storage——即使 ext 被折返过滤拒绝，也先就地升级/建造，只有 spawn/ext 全满才使用这些缓冲。

建造站位：`src/room/standing.ts` 的 `pickStandSpot` 是纯函数。build 模式取工地 8 邻域内可站格，优先非 road（已建成 road 与蓝图 road 都算 road）、优先未被其他 creep 占用，再按离 builder 的 Chebyshev 距离与 y/x；wait 模式取 spawn 周围 Chebyshev 2-4 格，理想格排除 road/蓝图 road、任何工地 2 格内、其他 creep，并按离 spawn 距离与 y/x。找不到理想格时依次回退到「可站且非 road」「任意可站格」，避免卡死。builder 建造时先 `moveCreepTo(spot, range: 0)`，到位后才 `build`；若选中的格下一 tick 被占用则重新选，不硬挤。`blueprints.ts` 导出 `blueprintRoadKeys(roomName)` 供 wait 排除蓝图 road，无蓝图房间返回空集合。

手动布局：不再自动拆墙、不再自动创建 road。`Memory.rooms[room].manualLayout` 为 true 时 `planConstruction` 直接返回；E28S57 已接入固定蓝图，因此蓝图分支先于该短路生效。人工墙（含 71 个 hits≈6M 的螺旋墙）在移动矩阵中与其它 blocking structure 一样是 255，是否拆除/改线由玩家决定，避免 builder 把时间耗在高血量墙上。road 工地只由玩家或蓝图放置；`collectRoadPositions` 仍把已建成 road 与手动 road 工地并入邻接判定，供 extension/tower/storage 的选址使用。

统一移动：`src/utils/path.ts` 的 `moveCreepTo` 按 body、地形和固定障碍规划路线。己方 `OBSTACLE_OBJECT_TYPES` 工地在矩阵中设为 255，可走工地按所在地形计费。已建道路降低疲劳，矩阵再给道路减 1 点以打破同耗时的平局。同房寻路找不到完整路线时返回 `ERR_NO_PATH`，或在达到脱困阈值后尝试相邻空位。

`src/utils/traffic.ts` 记录本 tick 的移动意图和装货位预留。零疲劳累计受阻 3 tick 后，角色仍先提交原定方向。所有角色运行完再检查下一格，互为下一步的两只 creep 由引擎同 tick 换位。其余受阻者临时避开占位，绕行只提交第一步。长驳装货位被预留时，当下一步会进入该格就立即绕行，预留每 tick 重新登记。

跨 tick 复用的路径最长保留 50 tick。复用要求目标和 range 一致、当前格仍在路径上且剩余段可通行。临时绕行结束后可重新使用原路线，从偏离的位置出发时按共享矩阵重新寻路。到达目标时清理该路径和 `Memory.creeps[name].stuck`。`Memory.stats.movement` 记录新算路径数和转向数。PathFinder 可用 `range: 1` 到达不可站立对象的相邻格，调用方按交互距离传 range。

## 模块职责

| 路径                              | 职责                                                                                                            | 边界                                                                                                                                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main.ts`                     | tick 编排：迁移、清理、状态收集、建造/产兵/role 分发、写 stats                                                  | 不含采集/建造/产兵算法                                                                                                                                                                                |
| `src/memory.ts`                   | Memory 版本号与幂等迁移                                                                                         | 迁移只补结构，不重命名字段                                                                                                                                                                            |
| `src/room/roomState.ts`           | 每房每 tick 一次 find 快照（含待孵化 creep memory）；分类 blocking structure 并提供每 tick 缓存                 | 采集与分类，不做决策                                                                                                                                                                                  |
| `src/room/spawn.ts`               | 人口目标、空闲 spawn 选择、source 分配、按容量攒目标身体                                                        | 每房每 tick 最多产 1 个 creep；容量 ≤300 按 2H/1B/1U，301–550 按 4H/1B/1U，>550 按 4H/2B/2U；两个 source 各 2 个 harvester；upgrader 目标保持分档值；能量不足时最多等 100 tick，无 harvester 立即产兵 |
| `src/room/mining.ts`              | source crowd/capacity 选择、矿位枚举/认领、统一 `harvestAtSpot` 采集入口                                        | 纯选择与统计；`harvestAtSpot` 通常通过 `moveCreepTo` 走到认领矿位，交换身位时直接 `creep.move` 一格                                                                                                   |
| `src/room/energy.ts`              | builder/upgrader 的取能判定与 builder 空手等待策略                                                              | 纯选择，extension/container/storage 有能量就可取（含零头），装满与否由 role 控制；tower 与默认 spawn 排除；等待规则不读 Game                                                                          |
| `src/role/energy.ts`              | `withdrawEnergy` 取能、`isWorking` 工作态、共享 `findEnergyTarget`/`deliverEnergy` 投递                         | 只做单次 withdraw/deliver 与状态判定，不选 source；投递按 spawn/extension → 低 tower → container（填满一个）→ storage → 高 tower；容器建成后 worker 取能只走 container/storage                        |
| `src/room/tower.ts`               | tower 攻击与维修                                                                                                | 敌人优先；能量低于 300 不维修；无目标评分、safemode                                                                                                                                                   |
| `src/room/build.ts`               | RCL 目标建筑、固定蓝图执行、45° 菱形 X 网格 + 节点走廊、出口缓冲、严格 road 邻接选址、每房每 tick 最多 1 个工地 | 蓝图优先于 manualLayout；蓝图只补 extension/road/container，程序化路径只规划 extension/tower/storage；road 默认由玩家手动创建；目标数量按 RCL1-8 引擎上限；建筑必须与 road Chebyshev 相邻             |
| `src/room/blueprints.ts`          | E28S57 固定蓝图数据与纯函数 `nextBlueprintAction`                                                               | 只处理坐标/地形/工地，不读 Game/Memory；每 tick 返回 build/remove/none 一个动作；`blueprintRoadKeys` 供站位排除                                                                                       |
| `src/room/westLayout.ts`          | E27S57 西房蓝图、矿位/物流坐标、东北入口 23 格顺序                                                              | 纯坐标数据，不读 Game；入口数组按母房门到中央箱的近端→远端排序                                                                                                                                        |
| `src/room/westEntrance.ts`        | 入口身体、施工进度、Carrier 分批阈值、工地排序与完成判定                                                        | 纯函数；进度按已建 road 能量 + 当前工地 progress 计算；目标曲线 3→5→7→8                                                                                                                               |
| `src/room/westEntranceSupply.ts`  | 入口供能车选择与卸货服务时间                                                                                    | 纯函数；当前供能车持续服务到空仓，新选车优先邻近且已有消耗的车辆；服务时间决定母房放行间隔                                                                                                            |
| `src/room/westRoads.ts`           | 入口、西矿、东矿、控制器四段通道与供能路线；路边施工位                                                          | 只根据已建 road 推导分段；共 67 格，含控制器连接格 `(25,26)`                                                                                                                                          |
| `src/room/westConstruction.ts`    | 通道施工期间只补当前分段的 road                                                                                 | 每 tick 最多新增一个工地；全部通道完成后交还普通施工                                                                                                                                                  |
| `src/role/westEntranceBuilder.ts` | 同一 Builder 连续施工四段通道，射程 3，空手等 Carrier                                                           | 矿路和控制器段使用路边工位，给往返车辆让路                                                                                                                                                            |
| `src/role/westEntranceCarrier.ts` | 母房 Storage 取满、错峰出发，单车持续供能，空车回补                                                             | 沿当前分支排队，换分支时给供能车换位让行                                                                                                                                                              |
| `src/role/westTravel.ts`          | 两房固定门洞移动、返程交还余货和自然退役                                                                        | 显式处理出口格 `(0/49, y)`；退役后路外待命                                                                                                                                                            |
| `src/role/westWorkers.ts`         | 西房本地矿工、短驳、中央驳与升级；通道施工期间跳过专用 road 工地                                                | 矿箱与中央箱仍由本地施工；无本地工地时卸入本矿箱并继续采矿                                                                                                                                            |
| `src/room/layout.ts`              | 节点两两配对、走廊并集/去重/排序、45° 菱形网格、邻接判断                                                        | 纯函数，只处理坐标，不读 Game/Memory                                                                                                                                                                  |
| `src/room/standing.ts`            | `pickStandSpot`：builder 建造/等待站位的纯函数评分                                                              | 只处理坐标/地形/占用集合；不读 Game/Memory                                                                                                                                                            |
| `src/room/maintenance.ts`         | `pickRepairTarget`：creep 维修目标选择（road/container 优先，跳过 wall/rampart）                                | 纯选择器 + 每房每 tick 一次的受损结构缓存；不处理 tower 维修                                                                                                                                          |
| `src/utils/path.ts`               | 统一移动：body 耗时矩阵 + creep 占位、PathFinder、最少转向拉直、卡住脱困、按 tick 缓存                          | 不含角色决策；range 由调用方显式传入；`Memory.stats.movement` 记录转向                                                                                                                                |
| `src/room/config.ts`              | 房间开关判定                                                                                                    | 缺省启用                                                                                                                                                                                              |
| `src/stats.ts`                    | 构造 `Memory.stats`                                                                                             | 纯函数，输入全部由调用方提供                                                                                                                                                                          |
| `src/role/harvester.ts`           | 采集与回充                                                                                                      | 负责 source 分配与能量投递；投递全满时先建造，无工地则持续升级 controller                                                                                                                             |
| `src/role/builder.ts`             | 建造；无工地时先维修受损结构，再持续升级 controller                                                             | 有工地先选站位再建造；不拆墙；有补给时等装满再出发，没有补给时才用半载工作；维修跳过 wall/rampart；空手且可投递时等待 harvester，超时回退采矿                                                         |
| `src/role/upgrader.ts`            | 装满再出发后持续升级 controller；容器建成后只从 container/storage 取能，ext 留给产兵                            | 不采矿；未装满不升级；没有可支取能量时就地等待补满，不设超时；`withdrawEnergy` 保证不抽干 spawn 产兵预留                                                                                              |
| `src/utils/body.ts`               | 按能量档位生成 body（300/400/550/800）与成本                                                                    | 纯函数，可单测                                                                                                                                                                                        |
| `src/types.ts`                    | `Memory` / `CreepMemory` / `MemoryStats` 等运行时契约                                                           | 新增 Memory 字段先改这里                                                                                                                                                                              |

西房通道班组由 `collectWestExpansion` 在控制器已占领、增援路完成且无敌人时启动。沿用 `entrance-builder` / `entrance-carrier` 身份，依次完成东北入口 23 格、西矿 17 格、东矿主路 14 格、控制器支线 13 格。控制器支线包含东矿末端两格与生产区连接格 `(25,26)`，全部位于既有蓝图内。分段从已建 road 推导，已有工地直接续建，换段不清供能车和放行时间。`westEntrance` 表示整项通道施工，本地 Worker 跳过这 67 格 road；全部建成后清标记，班组返母房交还余货并等待自然到期。入口阶段 Carrier 目标按进度为 3→5→7→8，后续按全部通道的累计进度补员，最多 8 辆。

通道物流在母房 `westEntranceSupply` 保存当前供能车与下一次放行 tick，在 Carrier `westEntranceDeparted` 保存本轮已放行状态。每次补满后按 `ceil(载重 / Builder 每 tick 建造耗能)` 错峰出发，`13C13M` 对 `8W` 时为 17 tick。每 tick 统一选定一辆供能车，跨 tick 保持到空仓、死亡或离开西房；首次选择优先邻近且已有消耗的车辆，其余车辆沿当前分支排队。后续路段 Builder 站到路边，转场时夹在供能车与工位之间的候车通过换位让行。施工完成或撤销扩建时清除母房调度记录。

## Memory 契约

```ts
interface Memory {
  version?: number;
  config?: {
    rooms?: Record<string, { enabled?: boolean }>;
  };
  rooms?: Record<
    string,
    {
      spawnWaitSince?: number;
      manualLayout?: boolean;
    }
  >;
  stats?: {
    time: number;
    cpu: { used: number; limit: number; bucket: number };
    creeps: number;
    rooms: Record<
      string,
      {
        rcl: number;
        energyAvailable: number;
        energyCapacityAvailable: number;
      }
    >;
    movement?: { pathCalls: number; turns: number; maxTurns: number };
  };
}

interface CreepMemory {
  role?: string;
  room?: string;
  building?: boolean;
  working?: boolean;
  targetConstructionSite?: string;
  sourceId?: string;
  stuck?: { x: number; y: number; ticks: number; attempts: number };
}
```

- 没有 `version` 的旧 Memory 视为 0，由 `src/memory.ts` 幂等迁移到 `CURRENT_MEMORY_VERSION`（当前为 2）。迁移只补结构/清理废弃字段，不重命名现有字段；版本 2 会删除自动拆墙遗留的 `rooms[room].dismantle`。
- `Memory.config.rooms[roomName].enabled` 缺省视为启用；显式 `false` 会跳过该房间的 spawn、tower 与 role，已存在的 creep 原地闲置。
- `Memory.stats` 每 tick 覆盖写：`cpu.used` 在所有逻辑执行完后取，`creeps` 是清理后 `Memory.creeps` 的条目数（含正在孵化的 creep，因此可能与 `Game.creeps` 数量不同），`rooms` 只包含本轮处理的己方房间。
- 角色值是 `CreepRole` 枚举的字符串：`"Harvester"`、`"Builder"`、`"Upgrader"`，与旧 Memory 兼容。

## 私有服拓扑

```mermaid
flowchart LR
  Dev[本地仓库] -->|push.ts / HTTP| API[backend 21025]
  API --> DB[(db.json LokiJS)]
  API --> CLI[CLI 21026 localhost]
  CLI --> DB
  API --> Eng[engine + isolated-vm]
  Eng --> DB
  Backend[backend 进程] --> Logs[logs/*.log]
```

- Screeps `4.3.3`，LokiJS 单文件数据库 `db.json`，没有 Mongo/Redis
- mods：`node_modules/screepsmod-auth`、`node_modules/screepsmod-admin-utils`
- 游戏端口 `21025`，CLI 只监听 `localhost:21026`
- 代码上传到 `$activeWorld`，即 `users.code` 中 `activeWorld: true` 的记录
- 多账号（`MichaelBot`、`EmmaBot` 等）共用同一个世界，可用于对抗 scenario

## 演进方向

按依赖顺序，不要提前抽象：

1. **房间层**：已有每 tick 快照；下一步补跨 tick 缓存与多房扩展
2. **任务层**：角色只消费任务，不自己找目标；任务有优先级和租约
3. **情报层**：邻房扫描、敌情、活跃度，写入 segment 或 Memory
4. **防御层**：tower 目标评分、rampart 分层、safemode 条件、撤离
5. **扩张层**：remote mining、reserve、claim、跨房物流
6. **对抗层**：编队、boost、nuke；只在有明确收益时使用

## 已知风险

- tower 只打最近敌人，没有目标评分与 safemode；维修只有 300 能量下限
- 没有任务层，角色各自找目标；没有跨 tick 任务租约
- 只有 CPU 观测（`Memory.stats`），没有降级：bucket 低时仍执行全部逻辑
- 只处理 `room.controller?.my` 的己方房间；离开己方房间的 creep 不执行 role
- 房间开关会同时停掉 spawn、tower 与 role，相关 creep 原地闲置
- 迁移只有 v1 骨架；新增结构变更需要在 `migrations` 里追加版本
- loop 顶层记录堆栈后重新抛出；某个 tick 抛错会跳过该 tick 剩余逻辑，引擎判定失败
- 除按 room/tick 失效的缓存（`blockingStructureCache`、移动矩阵/路径缓存）与 `planSignatures` 外，房间数据每 tick 重新 find；多房规模上去需要重新评估 CPU
- X 布局 = 节点两两走廊 + spawn 周边 45° 菱形网格（7×7；仅 E/W 出口时 9×6，仅 N/S 时 6×9；步长 3），只近似 W22N18：网格未按真实地形裁剪（wall/已占用格由 road 选择器跳过），未按功能分区（lab/terminal 等）选址；自检只 log 缺口，不自动迁移已建成建筑；门/rampart 仅保留出口检测与 6 格缓冲钩子，RCL1-3 不建防御；不再自动拆墙/铺路。E28S57 已切换为固定蓝图（5 ext + 42 road + 1 container），蓝图外的旧 extension/road 工地与已撤掉的 container 工地每 tick 最多删 1 个（其它蓝图外 container 工地保留），蓝图格按前 2 个 extension → 全部 road → 剩余 extension → container 的顺序每 tick 最多建 1 个；控制器持续升级，builder 无工地时先维修再升级；蓝图数据是静态坐标，地形变化或玩家改布局需要手改 `src/room/blueprints.ts`
- 自动建造依赖玩家提供相邻 road 骨架（或已有 road/工地）；若手动布局把建筑放到远离 road 的位置，自检会记录缺口，但不会自动补路
- 卡住脱困是随机选相邻格，最多 3 次；若被完全围死（无任何可走邻格）仍会停下并等待环境变化/玩家处理
- 引擎差异（孵化中 creep 是否出现在 `Game.creeps`）只能靠 `spawn.spawning.name` 兜底；清理顺序或白名单出错会静默废掉新 creep，私有服无法复现
- 私有服没有市场、power、shard、portal、nuke，tower 与对抗路径无法在私有服覆盖
