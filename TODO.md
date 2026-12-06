# TODO

更新时间：2026-12-07
当前阶段：0，迭代链路

当前状态：私有服 `W9N9` RCL5（30 extension / 2 tower / 1 storage，本轮新增的 10 extension + 1 tower 已建成，已恢复铺路）、`W10N11` RCL6（21 extension / 1 tower / 1 storage，19 个 extension 工地 + 1 个 tower 工地待建）；已观察到 12 部件 800 身体。MMO 已于 2026-12-03 respawn 到 `E28S57`（RCL2，controller (24,10)，spawn (27,32)，2 个 source 各 3000；当前 37 个已建成 road、5 个 road 工地、5 个 extension 已建成、1 个 container 工地 (31,32) 接近建成，其余 4 个 container 已从蓝图撤掉；已设 `Memory.rooms.E28S57.manualLayout=true`；固定蓝图已部署为 `src/room/blueprints.ts` 的 5 个 extension + 42 个 road + 1 个 container）；旧基地 `W22N19` 已被引擎列入 respawn-prohibited。

## 进行中

- E28S57 分阶段物流已实现，并已用私有服引擎回放施工交接、固定升级、矿箱与短驳取货。待公开世界灰度观察。
- E27S57 东北入口通道的 1 Builder + 分批 Carrier 已实现并通过私有服引擎回放（23 格 / 28,500 能量 / 1,140 tick 完成 / 1,201 tick 回收）。Carrier 每轮补满、按卸货窗口错峰放行，单车供能到空仓，其余路外候车。待公开世界灰度观察。
- E27S57 控制器临时防降级 keeper 已实现并通过私有服引擎回放（母房增援、本地 Spawn、upgrader 在线三种路径）。待公开世界灰度观察。

## 下一步

- [ ] 私有服 staging profile：RCL3 房间 / 1 秒 tick / CPU 20，用于发布前回归；当前私有服没有 RCL3 房
- [ ] e2e 增加 spawn 能量采样与 800 身体断言：连续采样确认 spawn/房间能量不归零、观察到 12 部件身体
- [ ] e2e `creeps-non-decreasing` 容忍死亡→补孵的短暂 14→13→14，避免误报
- [ ] E28S57 物流灰度：观察控制器箱 `(25,14)` 的施工、长驳往返和两名固定 Upgrader 的补货；RCL3 再观察矿箱 `(35,38)` / `(30,39)`、短驳和 Spawn 供能
- [ ] 多房与跨 tick 房间缓存：当前每房每 tick 重新 find，规模上去需要评估 CPU
- [ ] 关注列表：W22N18（RCL8，布局参考；未来情报/扩张观察对象）
- [ ] 手动布局工具：admon84/screeps-room-planner（在线 URL 带 server=persistent&shard=shard3&room=E28S57 可直接导入地形与已建对象；导出 JSON，不直接建工地）

## 已完成

- [x] E27S57 控制器临时防降级 keeper（2026-12-07）：RCL1 满窗口 20,000 tick，计时降到 10,000 tick 时触发；专用身体 `1W2C2M`（300 能量，低能量退化 `1W1C1M` / 200），每次成功 `upgradeController` 固定恢复约 100 tick，保级平均只需 `0.01 energy/tick`。keeper 从东矿 `(39,26)` 采能，走到控制器 range 3 的专用站位 `(17,36)` 升级；无道路一轮约 320 tick，100 能量可把半窗口补回接近满窗口。没有 upgrader 时由本地 Spawn 或母房增援派 keeper；upgrader 在线后停止升级并自然退役，不再派新 keeper。`test/controller-keeper.test.ts`、`test/controller-maintenance.test.ts` 与 `test/scenarios/west-expansion.cjs` 的 `keeper` 场景覆盖
- [x] E27S57 矿箱卸货回采（2026-12-07）：入口施工期间本地工地全部让行，矿箱建成后 Worker 若无工地可建，会把 `building=true` 的残余能量卸进本矿箱并恢复采矿；有工地时才从矿箱缓冲取能，避免满仓卸货后原地循环；`test/west-workers.test.ts` 与 `test/scenarios/west-expansion.cjs` 的 `mine-boxes` 场景覆盖
- [x] E27S57 入口通道分批增援（2026-12-07）：Builder `8W2C8M`，Carrier `13C13M` 按已建进度 0% 3 辆、5% 5 辆、10% 7 辆、20% 8 辆；不再一次补满 11 辆。真实回放中 23 格全部完成，`westEntrance` 自动清除，班组回收，本地 Worker 0 次抢入口工地；`test/scenarios/west-expansion.cjs` 的 `entrance` 场景覆盖工地顺序、分批阵容、取能/交货和清理
- [x] E27S57 入口 Carrier 往返调度（2026-12-07）：每轮补满后按单车卸货服务时间放行，650 载重对 8 WORK 时为 17 tick；固定供能车直到空仓，死亡时重新选车，待命车让开道路、Builder 邻格和母房装货位。`test/west-entrance-supply.test.ts` 覆盖选择和间隔，真实引擎 `entrance-supply` 场景覆盖三车同时到场的顺序卸货、半载补满、重复往返间隔和出口等待
- [x] E28S57 蓝图 v2（2026-12-04）：按新 room planner JSON 更新为 5 extension + 42 road + 1 container (31,32)；新增 road (31,33)/(30,32)/(29,31)/(28,30)/(27,29)；另外四个 container (28,29)/(29,30)/(30,31)/(27,28) 已从蓝图撤掉，写入 `removedContainers` 只清理旧工地（每个 5000 能量，暂不建）；`nextBlueprintAction` 顺序为前 2 ext → 全部 road → 剩余 ext → container，container 允许 plain/swamp，其它蓝图外 container 工地保留；`blueprintPlanSignature` 纳入 container 数量，container 掉落后会重新规划；`test/blueprint.test.ts` 与 `test/build-plan.test.ts` 覆盖
- [x] harvester 远距离投递折返（2026-12-04）：`src/role/harvester.ts` 新增 `preferEnergyDelivery`，比较「去投递 + 投递后回 source」与「去建造/控制器 + 回 source」的完整行程，只有投递不亏才接受；`src/role/energy.ts` 的 `findEnergyTarget`/`deliverEnergy` 增加 accept 过滤；`test/harvester.test.ts` 覆盖控制器旁不折返与 ext 旁正常投递
- [x] 容器能量路由（2026-12-04）：`findEnergyTarget`/`deliverEnergy` 纳入 container，投递顺序 ext/spawn → 低 tower → container（优先已有能量最多，fill 相同按离 spawn 距离、再按固定坐标顺序，保证填满一个再换）→ storage → 高 tower；容器/storage 只在 spawn/ext 全满后接收；容器建成后 builder/upgrader 只从 container/storage 取能，ext 留给产兵；无容器时允许取 ext 零头（26 也取），但 role 会继续等到满仓才走
- [x] 采集位交换（2026-12-04）：`src/room/mining.ts` 新增 `pickMiningSwapSpot` 与 `findMiningSwapSpot`；满仓投递 harvester 相邻时，让位者朝其矿位 `creep.move` 一格，同 tick 交换身位；只接受 range 1、目标仍在 source 8 邻域、未被第三方认领且让位者比满仓者更靠近 spawn 的格；`test/mining-spots.test.ts` 覆盖正常交换、不追满仓者、未满、被认领、目标越界
- [x] 入口位留给后来者（2026-12-04）：`pickMiningSpot` 新增 `reserveEntry`，首个 harvester 跳过离 spawn 最近的入口位，先去外层位；后来者走到入口旁边时，入口位上的老 creep 主动让位；`test/mining-spots.test.ts` 覆盖预留入口、老 creep 让位与后来者仍在远处时不让位
- [x] 双 source 各 2 harvester（2026-12-04）：`SpawnConfig.MID_HARVESTERS`/`MAX_HARVESTERS` 从 3 提到 4；301–550 目标 4H/1B/1U，>550 目标 4H/2B/2U；`test/spawn.test.ts` 更新
- [x] builder/upgrader 装满才出发（2026-12-04）：装填阶段不再带半载离开；没有可支取能量时原地等待（`⏳`）；移除 `UPGRADER_FILL_TIMEOUT` 与 controller 射程内提前出发；builder 新增 `hasRefillSupply`，只有房间完全没有 harvester 补给来源时才用半载工作；`test/builder.test.ts`/`test/upgrader.test.ts`/`test/energy.test.ts` 覆盖
- [x] E28S57 固定蓝图（2026-12-03）：从 room planner JSON 手工搬入 `src/room/blueprints.ts`（5 extension + 37 road，容器留空）；`planConstruction` 蓝图优先于 manualLayout，每 tick 最多建 1 个、删 1 个蓝图外旧工地，按 extension → road 顺序补齐，跳过已建/已有工地/墙格，extension 仅 plain、road 仅 plain/swamp；纯函数 `nextBlueprintAction` 与 `test/blueprint.test.ts` 覆盖；sources 从 JSON 搬入，road 按最近 source → spawn → JSON 顺序排序；移动矩阵把所有工地（含 road）设为 255，builder/harvester 共用 `pickBuildTargetId`
- [x] 手动布局与转向修复（2026-12-03）：移除自动拆墙（`src/room/dismantle.ts`、builder dismantle、`Memory.rooms.dismantle`）与自动 road 工地；新增 `RoomMemory.manualLayout`，E28S57 已设 true；`linePoints` 改为先对角后正交（任意斜率最多 1 转向），拉直按总成本/转向数做 DP；移动矩阵纳入 creep 占位，连续 3 tick 卡住随机脱困；`Memory.stats.movement` 记录转向数；线上 21 个 road 工地已删除并确认 0
- [x] RCL1-8 建造目标（2026-12-02）：按引擎 CONTROLLER_STRUCTURES 补齐 extension 0/5/10/20/30/40/50/60、tower 0/0/1/1/2/2/3/6、storage 0/0/0/1/1/1/1/1；RCL3 仍为 10 ext + 1 tower
- [x] 800 身体与有界攒兵（2026-12-02）：>=800 统一 4W/4C/4M（成本 800、满速）；按容量选目标身体成本，能量不足且还有 harvester 时最多等 100 tick，spawn 预留动态抬高到目标成本，无 harvester 立即产兵
- [x] 工地可达性（2026-12-02）：extension/tower/storage 选址要求至少一个可站立邻格；已存在的 extension 工地若四周被墙/结构/工地围死则每 tick 清理 1 个，修复 W10N11 所有 builder 卡在 (3,28) 口袋、建造进度 0 的死锁
- [x] tower 维修下限（2026-12-02）：能量低于 300 不修，敌人优先不变；road 已在 damagedStructures 中
- [x] 选址半径与占用（2026-12-02）：extension 必要时扩到 5/6 格；occupied 纳入已有 road、source、controller、mineral，避免工地反复落在不可建格
- [x] W9N9/W10N11 RCL5/6 扩建验证（2026-12-02）：W9N9 的 10 个新 extension 与 1 个新 tower 已建成，目标建成后恢复 road 规划；W10N11 已建成 1 个新 extension，其余 19 个 extension + 1 个 tower 工地继续推进；观察到 7 个 12 部件 800 身体
- [x] CPU 热点分析（2026-12-02）：私有服 2 房 RCL5 / 14 creep 实测，分段计时显示建造规划约 45%（每 tick 6 次 PathFinder + 2 次 48×48 地形扫描）、role 约 47%、房间快照约 4%；给 `planConstruction` 加输入签名缓存，输入未变且上次无产出时跳过地形/寻路/选址，e2e 同场景 CPU 均值 9.84 → 6.26（-36%）
- [x] builder/upgrader 满仓进入工作态（2026-12-02）：统一 `isWorking`；满仓（或 withdraw）才进入，进入后用到 0，空 source 且有能量时直接工作，修复 2 能量就建造/升级
- [x] CPU 输入签名缓存（2026-12-02）：`planSignature` 含 blocking `type@x,y`、己方结构/工地 id、spawn id、RCL 目标数量；同数量换位置会重算
- [x] 经济改造（2026-12-02）：550 档 harvester 与 upgrader 改为 `3W/2C/3M`；builder/upgrader 选 source 时计入已绑定该 source 的 harvester，不再抢占固定采矿位
- [x] builder/upgrader 取能（2026-12-02，2026-12-04 修订）：容器建成后只从 container/storage 取能，ext/spawn 留给产兵；还没有容器时使用 extension 产兵盈余（可取零头，role 装满才走）；tower 不取，spawn 默认不取
- [x] 寻路修复（2026-12-02）：对 source/controller/结构/工地的 `moveTo` 显式 `range: 1`；PathFinder goal 使用 `range: 1`；`incomplete` 路径不铺路、不进建造禁区；blocking structure 纳入 255 代价并从 source 容量中排除
- [x] 房间层自举：`src/room/*` 处理任意己方房间，不再硬编码 spawn 名与 tower ID
- [x] 修复 `src/role/harvester.ts` 中 `"harvester"` 与 `CreepRole.HARVESTER`（`"Harvester"`）大小写不一致
- [x] 修复连续产兵时 harvester 分配到同一 source：角色计数与 source 占用计入本房正在孵化的 `Memory.creeps`
- [x] 修复 `Memory.creeps` 清理误删孵化中 creep：先收集所有 `spawn.spawning.name` 再清理，兼容 MMO 与私有服的 `Game.creeps` 差异
- [x] 自动建造：RCL2/3/4 的 extension/tower/storage 目标与选址，每房每 tick 最多 1 个工地，不规划 wall/rampart
- [x] 道路规划：在 spawn → source/controller 路径格铺 road，低优先级让位给容量与防御，每 tick 最多 1 个工地（2026-12-03 已被手动布局取代，不再自动创建）
- [x] builder/upgrader 按 `crowd / capacity` 动态选 source；harvester 保持固定 `sourceId`；road 按路径 cost 降序铺
- [x] `Memory.version` 与幂等迁移骨架（旧 Memory 视为 0，迁移到 1）；`Memory.config` 按房间开关
- [x] CPU 观测：每 tick 在 `Memory.stats` 记录 `cpu.used/limit/bucket`、creeps、逐房 rcl/energy
- [x] 停止每 tick `console.log`：只在 spawn 成功/异常与 loop 异常时输出
- [x] `scripts/e2e.ts`：构建 → 上传私有服 → 等 N tick → 拉 Memory → 断言关键状态
- [x] e2e 基础覆盖：spawn 不卡死、角色合法、creep 数不下降
- [x] 私有服基础链路：`.nvmrc` 固定 `lts/krypton`，修复 npm 11 install scripts，`isolated-vm` 编译通过
- [x] 加载 `screepsmod-auth` 与 `screepsmod-admin-utils`
- [x] 创建持久 API token，写入本地 `screeps.json`
- [x] 私有服 tick 从 1/s 调到约 10/s（`system.setTickDuration(100)`）
- [x] 私有服上传成功，Memory 显示角色在运行
- [x] 项目文档结构：AGENTS、ARCHITECTURE、DEVELOPMENT、TODO、USER-GUIDE
- [x] 本地 Vitest 覆盖 body、Memory 迁移、房间开关、spawn 选择、待孵化计数、tower 维修、stats、建造目标与选址、建造禁区与道路规划、crowd/capacity source 选择

## 暂缓 / 长期

长期目标先不展开，等迭代链路稳定后再定。方向顺序：经济稳定 → 防御与情报 → 扩张 → 小规模对抗。

## 续接说明

下次从“下一步”第一条开始。动手前先跑：

```bash
bun run test
bun run push-pserver
```

确认私有服链路仍然可用，再改逻辑。
