# MMO 状态报告

侦察时间：2026-12-01（UTC）。数据来源：`screeps.json` 的 `default` 配置（`https://screeps.com:443`，分支 `default`），通过 `X-Token` 调用官方 HTTP API；token 未出现在本文和脚本输出中。除 `place-spawn` 的无害参数探测（未提供有效落房参数，探测后复查 `world-status` 仍为 `empty`）外均为只读调用；没有上传代码、没有放置 spawn、没有改 `src/`。

## 结论摘要

- 账号 `MiaowFISH`，GCL 进度 769,009（按官方公式折合 **GCL 1**），CPU 20，位于 **shard3**。
- **当前没有任何己方房间**：`/api/user/overview` 在 shard0/1/2/3/shardX 返回的 `rooms` 全部为空。Memory 只有 `{"creeps":{}}`。没有 spawn，bot 不可能在运行。
- `default` 分支代码存在（1 个模块 `main`，16,453 字节），包含本仓库的硬编码 tower ID、`Spawn1`、三个 role 名和 `Room Energy:` 日志，确认属于本 bot 的代码。
- 账号**没有已选定的起始房**：`/api/user/world-start-room` 返回 `["shard3/W45S15"]`，但该房间没有 controller，按官方规则不能作为初始 spawn 房。详见下文。
- 候选房（已实测 owner/地形/source）：A 方案 `W21N22`/`W22N23`/`W22N19`（2-source，非 novice）；B 方案 9 个 novice 1-source 自由房全部 controller 中立、无 spawn/creep。修正 RCL 阈值后最终推荐 **A：`W22N19`，spawn `(41,44)`，名字 `Spawn1`**。
- `POST /api/game/place-spawn` 的格式已确认（`room`、`name`、`x`、`y`、`shard`，`X-Token` 鉴权）；只做了无写入探测，没有执行落房。

## 1. 账号状态

| 字段 | 实测值 | 说明 |
| --- | --- | --- |
| username | `MiaowFISH` | `/api/auth/me` |
| user id | `690c85c4b4671f001266eca3` | 同上 |
| gcl | `769009` | API 原始字段 |
| GCL 等级 | `1`（推导） | 官方公式 `(level-1)^1.8 × 1,000,000`；769,009 < 1,000,000，故为 GCL 1 |
| cpu | `20` | `/api/auth/me` |
| cpuShard | `{"shard3":20}` | 只有 shard3 有 CPU 配额 |
| credits | `0` | 同上 |
| money | `0` | 同上 |
| subscriptionTokens | `0` | 同上 |
| powerExperimentations | `30` | 同上 |

- **CPU unlock / 订阅**：`subscriptionTokens` 为 0；`/api/auth/me` 没有直接返回 CPU unlock 字段，`cpuShard` 仅 `shard3=20`。是否购买过 CPU unlock **未确认**。
- **所在 shard**：`/api/user/world-start-room` 返回 `["shard3/W45S15"]`，`cpuShard` 也指向 shard3，因此持久世界在 **shard3**。`/api/game/shards/info` 显示 shard3 当前 `cpuLimit: 20`、`rooms: 10374`、`users: 1295`，与账号配额一致。
- 分支：`/api/user/branches` 返回 `default`（`activeWorld: true`）与 `sim`（`activeSim: true`）。

### Memory

`GET /api/user/memory?shard=shard3` 返回 `gz:` 前缀内容，解压后为：

```json
{ "creeps": {} }
```

解码后 13 字节，`creeps` 表为空。说明当前没有存活 creep 的 Memory 记录；**无法据此判断历史运行时长**，只能确认现在没有 creep。

不带 `?shard=` 调用 `/api/user/memory` 会返回 `{"error":"invalid shard"}`（HTTP 200），脚本必须显式传 shard。

### 代码

`GET /api/user/code?branch=default`：

- `ok: 1`，模块只有 `main`。
- `main` 长度 16,453 字节（脚本输出；jq 读到的字符串长度 16,424 字符，差异来自换行/编码处理）。
- 关键标记全部命中：
  - tower ID `e3891982c47ea10bca1c19f1`
  - `Spawn1`
  - `"Harvester"` / `"Builder"` / `"Upgrader"`
  - `Room Energy: `
- 与本地 `dist/main.cjs` **不是逐字节相同**（本地构建产物 17,592 字节，`matches deployed=false`）。`dist/` 可能被其他 worker 重新构建，因此只能确认“同属本 bot 的代码”，不能确认“就是当前工作区这份构建”。

结论：`default` 分支上的代码存在，且是本仓库这套 harvester/builder/upgrader + 硬编码 `Spawn1`/tower 的版本。

## 2. 己方房间

**没有己方房间。** 依据：

- `/api/user/overview?shard=shard3` 返回 `rooms: []`、`totals: {}`；`shard0`、`shard1`、`shard2`、`shard3`、`shardX` 的 `rooms` 也全部为空。
- `Game.creeps` 对应的 Memory 为空表，没有 creep。
- 没有 spawn（没有房间就不可能有 spawn）。

**起始房**：

- `/api/user/world-start-room` 返回 `["shard3/W45S15"]`。
- `W45S15` 的 `/api/game/room-objects` 共 31 个对象：3 个 source（每个 4000 容量）、1 个 L 矿、1 个 extractor、26 个 `constructedWall`，**没有 controller**。
- 中立 controller 在该 API 中会正常返回（例如 `W43S19`、`W46S18` 都返回了 `user: null, level: 0` 的 controller），因此 `W45S15` 的“没有 controller”是真实数据，不是被过滤。
- 官方文档（`docs/official/source/respawn.md`）要求初始 spawn 必须放在“有中立 controller 的房间”。`W45S15` 不满足，不能作为合法初始房。
- 结论：`world-start-room` 只是服务器给出的提示/镜头位置，**账号尚未选定可用的起始房**，也没有已放置的 spawn。

**是否在运行**：没有房间和 spawn，Screeps 不会为该账号执行 `loop`；Memory 中也没有 creep。因此 bot 当前不运行。游戏内 console 需要 socket.io，REST API 拿不到，本轮没有尝试连接 socket；该结论由“无房间 + 无 spawn + 空 Memory”交叉得出。

## 3. 候选房（均已实测）

### 3.1 筛选方法与限制

- 用 `POST /api/game/map-stats`（body 含 `rooms`、`statName`、`shard`）拉了 shard3 共 14,400 个房间的 owner 数据（x/y ∈ [-60, 60]，跳过 0 轴）。
- 对安静区域里的自由房间逐个调用 `/api/game/room-objects`，筛出“中立 controller + 2 个 source + 无 spawn”。
- 对候选调用 `/api/game/room-terrain` 统计墙体与出口。

限制与未确认项：

- shard3 的自由 2×3000（正常房间）只出现在地图边界外（`W51N52`、`W52N51`、`W52N52` 等，`room-status` 返回 `out of borders`），不能作为落房目标。
- 找到正常 2×3000 的自由房 `E3S22`，但该房 controller 正被玩家 `65af51edd1f50000127de9ca` 预约，房内有 3 个该玩家 creep（含 claimer、harvester），属于活跃争夺区，排除。
- 号内所有可用自由 2-source 房都是“历史 novice 区”房间，source 容量为 1500（普通房为 3000），单房总能量约 3,000，而不是 6,000。
- `/api/game/room-overview` 的 `energyHarvested` 统计对已验证的活跃房间（例如有 13 个 creep 的 `W47S15`）也全部返回 0，**不能用来判断活跃度**；因此“周边玩家是否活跃”只能按房间对象（creep 数、spawn 数、建筑）判断，实际运行状态**未确认**。
- `map-stats` 的 `statName` 参数测试了 `owner0`/`claim0`/`rcl0`/`mineral0`/`novice0`，返回内容相同，实际只返回 owner/novice/openTime 字段。

### 3.2 novice 区判定

规则（`docs/official/source/start-areas.md`）：

- 只有 GCL ≤ 3 的玩家可以在 novice 区放置初始 spawn。
- novice 区被盲墙（不可破坏）与外部隔离，只能通过初始 spawn 进入。
- 每名玩家最多 claim 3 个房间；reservation 不限。
- 区内 safemode 无冷却，禁止使用 nuker。
- 区有倒计时；倒计时结束后盲墙消失、限制取消，区并入普通世界。

三个候选的实测结果：

- `room-status` 的 `novice` 字段均为过去时间：`W21N22` 2022-11-03、`W22N23` 2023-09-23、`W22N19` 2020-01-13。
- 三个房间的 controller 都有玩家 sign（例如 `W22N19` 的 sign 是 “🌾energy farming…”，user `582fb3cbe7bdc06d35f31745`），不是 `SYSTEM_USERNAME` 的 novice/respawn 规划 sign。
- 结论：**三个候选都不在 novice 区内**，落房不会获得盲墙与 novice 保护。

对 shard3 当前所有 active novice 区（`novice` 时间戳晚于当前时间）的重新扫描：

- 共 149 个 novice 房间、34 个自由房间。
- 自由房里 25 个是 source keeper 房：3 × 4000 source、无 controller，不能放 spawn。
- 另外 9 个是 1 × 1500 source + 中立 L0 controller（`E3N54`、`E52N16`、`E53N13`、`E53N18`、`E59N16`、`E6N59`、`E9N53`、`E9N55`、`W34S28`）。
- **没有“2 source + 中立 controller”的自由 novice 房**。因此“在 novice 区内找 2-source 房”这一方案在当前 shard3 无法满足，候选房只能选非 novice 区。

### 3.2b Respawn Areas

- 官方规则（`docs/official/source/start-areas.md`）：蓝色区，任何 GCL 都可以放置初始 spawn，只禁止 nuke；与外部有隔离墙。
- 识别字段：`room-status` / `map-stats` 的 `respawnArea`。全 shard3 扫描 14,400 个房间，共 2,948 个房间带该字段，时间戳全部落在 2018-11 .. 2020-01，**没有晚于当前时间的值**。
- 该字段是结束时间而非“当前有效”标记：`W34S28` 同时有 `respawnArea: 2019-01-15` 和正在生效的 `novice: 2026-12-21`，说明同一房间先作为 respawn 区、后转为 novice 区。
- 因此 **shard3 当前没有 active Respawn Area，也就没有可用的 Respawn Area 自由房**。历史 `respawnArea` 房间中有 1,491 个自由房，但区域状态已过期，不作为候选。
- 限制：REST 不返回 `Game.map.getRoomStatus` 的动态 `respawn` 状态；本条结论基于 `respawnArea` 时间戳，未用游戏内 console 复核。

### 3.3 三个候选（含 spawn 坐标）

地形数据来自 `/api/game/room-terrain`；对象数据来自 `/api/game/room-objects`；出口列是 N/S/W/E 边界上非墙格的数量。

| 房间 | controller | source | 边界开口 N/S/W/E | 墙体 | 5x5 内玩家房 | spawn 坐标 |
| --- | --- | --- | --- | --- | --- | --- |
| `W21N22` | 中立 L0，无预约，位置 (35,26) | 2 × 1500，(24,10) 与 (14,44) | 0 / 6 / 6 / 4 | 1364/2500（54.6%） | 2 个：`W22N21` R8、`W21N24` R8 | (37,26)，两种索引下 3x3 均非墙；controller 东侧 2 格 |
| `W22N23` | 中立 L0，无预约，位置 (6,6) | 2 × 1500，(20,33) 与 (37,35) | 25 / 0 / 8 / 0 | 1439/2500（57.6%） | 3 个：`W23N25` R0、`W22N21` R8、`W21N24` R8 | (22,34)，两种索引下 3x3 均非墙；靠近 source (20,33)，距 controller 约 32 格 |
| `W22N19` | 中立 L0，无预约，位置 (42,39) | 2 × 1500，(31,40) 与 (39,45) | 0 / 0 / 25 / 10 | 761/2500（30.4%） | 4 个：`W24N18` R8、`W22N18` R8、`W22N21` R8、`W21N17` R7 | (41,44)，两种索引下 3x3 均非墙；距 controller 5.1 格、距最近 source 2.2 格 |

候选补充：

- 三个房间都没有 spawn、没有 creep、没有玩家建筑（只有 constructedWall 和矿），controller 均无 reservation。
- `W22N19` 有 3 个 road 工地，创建时间为 2026-06-18（两个）和 2026-11-09（一个），说明近期有玩家经过或正在铺路。
- 三个房间周边还有实测自由、2-source、无 spawn 的 `W19N21`、`W23N19`，可作为后续 GCL 提升后的扩张点。
- 周边玩家房不是空房：`/api/game/room-objects` 显示上述 RCL7/8 房间各有 2–5 个 creep 和 6 个 tower。它们当前是否运行代码、是否具有攻击性**未确认**（见 3.1 中 `room-overview` 统计不可用的限制）。
- 自然对象（source/controller/mineral）可能生成在墙格上；`room-terrain` 与 `room-objects` 使用同一 `y*50+x` 坐标网格。spawn 坐标仍以 3x3 可行走格为准，source/controller 坐标可直接采用 `room-objects` 返回值。

### 3.4 地形索引与自然对象

- `/api/game/room-terrain?encoded=1` 返回 2500 字符串，索引 `y*50+x`：`0` plain、`1` wall、`2` swamp；engine 源码 `staticTerrainData[id][y*50+x]` 与 `/api/game/room-terrain` 非编码输出逐格一致。
- `/api/game/room-objects` 的坐标与 terrain 使用同一 `y*50+x` 网格；source/controller/mineral 等自然对象可能直接生成在墙格上（MMO `E28S57`/`E27S57` 与私有服 `W9N9` 均实测如此），玩家建筑、creep 与 terrain 完全对齐。
- 自然对象所在格即使为墙，仍可从相邻可行走格采集/升级；路径终点统一取对象相邻的可行走格。
- spawn 选址仍要求 3x3 全为 plain/swamp，避免贴墙或入口被堵。

### 3.5 B 方案：novice 区 1-source 自由房

对 shard3 全部 active novice 区（149 个 novice 房、34 个自由房）逐一验证，只有以下 9 个是“真正中立”的：controller L0、`user: null`、无 reservation、无 spawn/creep，且都是 1 × 1500 source。

| 房间 | controller | source | novice 到期（UTC） | 剩余 | 5x5 玩家房 / 最高 RCL | 墙体 | 出口（段数；开放边） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `E3N54` | (13,38) | (36,33) | 2026-12-17 19:46 | 16.4d | 12 / RCL8 | 575/2500（23.0%） | 5；N16/W21/E4 |
| `E52N16` | (42,23) | (22,25) | 2026-12-18 23:14 | 17.6d | 12 / RCL8 | 1160/2500（46.4%） | 4；N37/S11/W7 |
| `E53N13` | (8,23) | (4,11) | 2026-12-18 23:14 | 17.6d | 15 / RCL8 | 1235/2500（49.4%） | 7；N8/S17/W23/E9 |
| `E53N18` | (23,38) | (34,5) | 2026-12-18 23:14 | 17.6d | 16 / RCL8 | 812/2500（32.5%） | 3；S16/E19 |
| `E59N16` | (40,28) | (14,25) | 2026-12-18 23:14 | 17.6d | 13 / RCL8 | 806/2500（32.2%） | 6；N26/S13/W40 |
| `E6N59` | (44,7) | (36,23) | 2026-12-17 19:46 | 16.4d | 12 / RCL8 | 842/2500（33.7%） | 5；N24/S22/E11 |
| `E9N53` | (29,28) | (9,16) | 2026-12-17 19:46 | 16.4d | 11 / RCL8 | 934/2500（37.4%） | 2；W16 |
| `E9N55` | (22,5) | (25,38) | 2026-12-17 19:46 | 16.4d | 13 / RCL8 | 872/2500（34.9%） | 4；S15/E19 |
| `W34S28` | (34,29) | (7,24) | 2026-12-21 11:55 | 20.1d | 16 / RCL7 | 768/2500（30.7%） | 2；N18/E4 |

注：5x5 玩家房包含新手区内的既有基地；除 `W34S28` 外，其余 8 个房 5x5 内都有 RCL8 玩家。

分组与相邻性：

- 按 novice 到期时间/坐标，9 个房分属 **3 个不同的 novice 区**：`E3N54`、`E6N59`、`E9N53`、`E9N55`（12-17 组）；`E52N16`、`E53N13`、`E53N18`、`E59N16`（12-18 组）；`W34S28`（12-21 组）。
- **没有任何两房相邻**：最近的是 `E9N53` 与 `E9N55`，相距 2 格；其余更远。因此无法组成连续的 3 房群。
- 4x4 quarter：系统墙线（`constructedWall.decayTime` 等于 novice 到期）显示 `E3N54` 的 N/W、`E53N13` 的 N/W、`E52N16` 的 S、`E53N18`/`E6N59` 的 E、`E59N16` 的 N 位于 quarter/sector 边界；`E9N53`、`E9N55`、`W34S28` 边缘没有系统墙。精确 quarter 编号未逐房验证，但“没有相邻对”已足以否定连续 3 房群；当前 bot 也只支持单房。

### 3.6 RCL 阈值纠正与时间对比

先纠正阈值口径：`control.md` 的 “Energy to upgrade” **不是累计阈值**。官方 API 文档 `docs/official/api/source/StructureController.md` 的表头是 “Upgrade to next level”：Level 1 → 200，Level 2 → 45,000，Level 3 → 135,000。私有服引擎源码也按“当前等级”取下一级阈值：

- `node_modules/@screeps/common/lib/constants.js`：`CONTROLLER_LEVELS: {1:200, 2:45000, 3:135000, 4:405000, ...}`
- `@screeps/engine/src/processor/intents/creeps/upgradeController.js`：`nextLevelProgress = C.CONTROLLER_LEVELS[target.level]`；升级时 `progress += effect - nextLevelProgress`。

所以：RCL1→2 = 200，RCL2→3 = 45,000，累计到 RCL3 = 45,200。135,000 是 RCL3→4 的增量，不是“累计到 RCL3”。

| 方案 | 收入 | 100% 理论 RCL2 / RCL3 | 50% 效率 RCL2 / RCL3 |
| --- | --- | --- | --- |
| A：`W22N19` 单房 2×1500 | 10/tick | 20 / 4,520 ticks | 40 / 9,040 ticks |
| B：单房 1×1500 | 5/tick | 40 / 9,040 ticks | 80 / 18,080 ticks |
| B：3 房群 3×1500 | 15/tick 总量 | 每房 40 / 9,040 ticks | 每房 80 / 18,080 ticks |

- 20k tick 初始 safemode：50% 效率下 A 用 9,040 tick（余量 10,960），B 用 18,080 tick（余量 1,920）。B 只有在实际效率低于 45% 时才会超过 20k；不是“B 到 RCL2 要 18k tick”。
- novice 墙：`W34S28` 到 2026-12-21（20.1 天），其余到 2026-12-17/18（16.4/17.6 天）。

### 3.7 活跃度证据与最终结论（A）

`W22N19` 周边 5x5 的 4 个玩家房：

| 房间 | RCL | creep | tower | 近期工地 | 最近 sign |
| --- | --- | --- | --- | --- | --- |
| `W22N18` | 8 | 5 | 6 | 0 | 2020-02-08 |
| `W22N21` | 8 | 2 | 6 | 0 | 2024-06-13 |
| `W24N18` | 8 | 6 | 6 | 0 | 2020-03-10 |
| `W21N17` | 7 | 2 | 3 | 0 | 2026-10-19 |

- 4 个邻居都有 creep 和 tower，但都没有近期 construction site；3 个 sign 是 2020/2024，只有 `W21N17` 在 2026-10-19 有近期 sign。没有证据表明这 4 个邻居正在向 `W22N19` 扩张。
- `W22N19` 内确实有 3 个 road 工地：(36,24)、(37,23)、(36,23)，进度 550 / 10,160 / 33,850（总 45,000），owner `2435339086`（`W28N25` RCL6，距 `W22N19` 6 格）；创建时间 2026-06-18、2026-06-18、2026-11-09。该玩家在 `W28N25` 还有 2026-11-18/20 的 5 个新工地，说明其活跃；但这是 6 格外的远程道路施工，不是这 4 个邻居的 claim 扩张，也没有证据表明会拆新建的 spawn。
- `(41,44)` 当前没有任何对象；3x3 在两种 terrain 索引下全非墙。详见 3.4。

对比 B 的 novice 区：`W34S28` 的 7 个 RCL6-7 邻居各有 8-14 个 creep、2-3 个 tower；`W35S27` 有 2 个工地 + 2026-10-31 sign，`W33S28` 有 5 个工地，`W32S26`/`W36S28` 的 sign 是 2026-11-13/11-14。B 的墙外保护到 2026-12-21，但墙内是一个比 A 活跃得多的 RCL6-7 社区；20k safemode 结束后，B 面对 16 个高活跃邻居，而 A 面对 4 个 mostly quiet 的邻居（外加 6 格外的远程道路玩家）。

**最终结论：A（`W22N19`，spawn `(41,44)`，`Spawn1`）。** 正确阈值下 A 的 RCL3 在 50% 效率约 9,040 tick（B 18,080），A 的 2×1500 经济是 B 的两倍；A 的 4 个邻居没有近期工地（3 个 sign 是 2020/2024），只有 `W21N17` 近期 sign，唯一活跃施工是 6 格外的远程道路玩家，没有证据表明会拆新房；B 的 novice 墙虽能挡外部，但区内 7 个高 RCL 邻居有 8-14 creep 和近期工地/sign，反而更可能在 safemode 结束后被顺手清理，因此选 A。

最大风险：A 无 novice 保护，20k safemode 结束后暴露；`W22N19` 的 3 个 road 工地属于 6 格外的活跃 RCL6 玩家，若其远程路线与新基地冲突可能被攻击；4 个邻居均有 tower/creep，且 bot 无 rampart/战斗/有效塔逻辑（tower ID 硬编码）。

## 4. 初始 spawn 放置（place-spawn）

本轮只确认调用格式，没有执行落房。

### 4.1 路由与参数

- 路由：`POST https://screeps.com/api/game/place-spawn`
- 鉴权：`X-Token` 请求头（与其它 API 相同）。
- body：`{"room": "<房间名>", "name": "<spawn 名>", "x": <0-49>, "y": <0-49>, "shard": "shard3"}`
- 来源：社区维护的 Endpoints 文档（`screepers/python-screeps` 的 `docs/Endpoints.md`）记录了该路由与上述字段；官方后端源码未公开，本轮没有拿到源码级实现。

### 4.2 无害探测（不包含有效落房参数）

| 请求 | 结果 |
| --- | --- |
| 不带 token，body `{}` | HTTP 401 `{"error":"unauthorized"}` |
| 带 token，body `{}` | HTTP 200 `{"error":"invalid shard"}` |
| 带 token，body `{"shard":"shard3"}` | HTTP 200 `{"error":"invalid params"}` |
| 带 token，body `{"shard":"shard3","room":"NOT_A_ROOM"}` | HTTP 200 `{"error":"invalid params"}` |

结论：路由存在（不是 404），且鉴权、`shard`、其他参数是分开校验的。探测没有提供 `room`/`name`/`x`/`y` 的有效组合，没有执行落房。探测后复查 `/api/user/world-status` 仍为 `"empty"`，`/api/user/overview?shard=shard3` 的 `rooms` 仍为 `[]`，确认没有产生任何写入。

成功响应的格式**未确认**（本轮不执行有效落房）。调用示例（仅示意，不要直接执行）：

```bash
curl -X POST "https://screeps.com/api/game/place-spawn" \
  -H "X-Token: <token>" \
  -H "Content-Type: application/json" \
  -d '{"room":"W22N19","name":"Spawn1","x":41,"y":44,"shard":"shard3"}'
```

### 4.3 落房方案

- 推荐房：`W22N19`
- spawn 坐标：`(41, 44)`
- spawn 名：`Spawn1`
- 依据：该格在两种 terrain 索引下 3x3 全非墙且无对象；距 controller 5.1 格（A）/2.8 格（B），距最近 source 2.2 格（A）/6.4 格（B）。详见 3.3 / 3.7。
- 落房后立刻用 `bun run mmo:status` 复核 `Owned rooms`、RCL 和 spawn 数量。

## 5. 官方 API 使用注意（本轮实测）

- 所有请求用 `X-Token`，不要放在 URL/日志里；`GET /api/auth/query-token?token=...` 会回显 token，脚本和文档都不应调用或打印它。
- `GET /api/user/memory` 必须带 `?shard=shard3`，否则 `{"error":"invalid shard"}`。
- `GET /api/user/code?branch=default` 返回完整模块源码，注意体积与频率；官方限流表见 `docs/official/source/auth-tokens.md`（GET user/code 60/小时，GET user/memory 1440/天，POST map-stats 60/小时）。
- `GET /api/user/overview?shard=shard3` 是获取己方房间列表的可靠入口；`GET /api/game/rooms` 返回 404，不要使用。
- `GET /api/game/room-objects?room=...&shard=...` 会返回 controller（中立时 `user: null`）、source、spawn、creep、建筑等，是判断房间是否可落房的主要依据。
- `POST /api/game/map-stats` 需要 body：`{"rooms":["W45S15", ...],"statName":"owner0","shard":"shard3"}`；单次可传数千个房间。`statName` 本轮未观察到影响，返回固定为 owner/novice/openTime。
- `GET /api/game/room-status` 对部分地图边缘房间返回 `status: "out of borders"`，这类房间即使 `map-stats` 有数据也不能作为落房目标。
- `room-overview` 的统计序列（`energyHarvested` 等）在 shard3 对活跃房间也返回全 0，暂不可作为活跃度指标；需要活跃度时应改用房间对象或游戏内 console。
- 请求失败时保留 HTTP 状态码和响应体（脚本抛错并截断到 400 字符），不要吞异常。

## 6. 状态脚本

`scripts/mmo-status.ts`：

```bash
bun run mmo:status          # 人类可读
bun run mmo:status --json   # JSON
```

行为：

- 读取 `screeps.json` 的 `default`；token 只放在 `X-Token` 请求头，不输出。
- 调 `/api/auth/me`、`/api/user/world-start-room`、`/api/game/shards/info`、`/api/user/memory?shard=`、`/api/user/code?branch=`、`/api/user/overview?shard=`。
- 有己方房间时，逐房调 `room-overview`（近期统计）和 `room-objects`（RCL、spawn、source、creep、活动）。
- GCL 等级用官方公式从 `gcl` 推导，报告中明确标注为推导值。
- 网络错误或 JSON 解析失败直接抛错、非零退出，不吞异常。

本轮实测输出（完整）：

```text
Screeps MMO status — screeps.com / branch default
Generated: 2026-12-01T09:35:05.251Z

Account
  Username: MiaowFISH (690c85c4b4671f001266eca3)
  GCL: 1 (769,009 control points; level derived from official formula)
  CPU: 20 (per shard: shard3=20)
  Credits: 0; subscription tokens: 0
  Shard: shard3
  World start room: shard3/W45S15

Rooms
  Owned rooms: none

Code
  Branch: default; modules: main; main: 16,453 bytes
  Repo markers: towerId=yes, spawn1=yes, harvesterRole=yes, builderRole=yes, upgraderRole=yes, roomEnergyLog=yes
  Local dist/main.cjs: 17,592 bytes, matches deployed=false

Memory
  Encoding: gzip; decoded: 13 bytes; creeps: 0
  {"creeps":{}}

Shards
  shard0: tick 3558, rooms 6979, users 221, cpuLimit 0
  shard1: tick 4279, rooms 10512, users 290, cpuLimit 0
  shard2: tick 3864, rooms 10512, users 306, cpuLimit 0
  shard3: tick 4091, rooms 10374, users 1295, cpuLimit 20
  shardX: tick 2243, rooms 5402, users 109, cpuLimit n/a
```

## 7. 下一步（不在本轮范围）

1. 人工在游戏内选择 `W22N19` 的 (41,44)，用 `Spawn1` 作为名字，按 4.1 的格式放置初始 spawn；不要用脚本自动 place-spawn。
2. 落房后运行 `bun run mmo:status`，确认 `Owned rooms` 出现该房间及 RCL。
3. 当前 `src/main.ts` 的 `Spawn1` 和 tower ID 硬编码必须在落房后替换为按房间/对象查找，否则新房不会正常工作；该改动需要单独任务和验证。

### 4.4 落房记录（2026-12-01，实际执行）

- 落房请求：`POST /api/game/place-spawn`，body `{"room":"W22N19","name":"Spawn1","x":41,"y":44,"shard":"shard3"}`。
- 响应：HTTP 200 `{"ok":1,"newbie":true}`，耗时 0.77s。没有报错，未重试。
- 落房后确认：
  - `/api/user/world-status` = `normal`（不再 empty）。
  - `/api/user/overview?shard=shard3` 的 `rooms` = `["W22N19"]`。
  - `room-objects` 出现 `Spawn1` at (41,44)，store 2 energy，正在孵化 `Harvester84600327`（needTime 12，spawnTime 84600339）；controller 变为 level 1、user `690c85c4b4671f001266eca3`（本账号），`safeMode` = 84620326（落房时 Game.time 84600328，剩余约 19,998 tick）。
- 首次部署：`bun run push-default`，上传 23.9 KiB，耗时 2.716s（构建 + 上传）。
- 首次 Memory 读取（落房后约 16 tick，Game.time 84600348）：
  - `version = 1`
  - `stats.time = 84600347`
  - `stats.cpu = {"used":0.6344,"limit":20,"bucket":10000}`
  - `Memory.creeps` 1 个：`Harvester84600327`，`role="Harvester"`，`sourceId="5bbcabae9099fc012e6341c9"`。
  - `stats.rooms.W22N19 = {"rcl":1,"energyAvailable":20,"energyCapacityAvailable":300}`。
- +120 tick 验证（Game.time 84600453，落房基线 84600332 / 84600328）：
  - `version = 1`
  - `stats.time = 84600453`（等于当前 Game.time）
  - `stats.cpu.used = 0.628`（limit 20）
  - `Memory.creeps` 1 个：`Harvester84600327`，`role="Harvester"`，`sourceId="5bbcabae9099fc012e6341c9"`
  - `stats.rooms.W22N19 = {"rcl":1,"energyAvailable":126,"energyCapacityAvailable":300}`
  - room-objects：`Spawn1` (41,44) store 127，`spawning=null`；controller level 1、user 本账号、`safeMode=84620326`、`progress=0`。
- 首次观测（约 10 分钟，每 2 分钟采样；Game.time 84600456 → 84600605）：

| 采样 | Game.time | creep 数 | spawn 能量 | room energy | controller progress | CPU |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | 84600456 | 1 | 130 | 129 | 0 | 0.646 |
| 1 | 84600486 | 1 | 159 | 158 | 0 | 0.480 |
| 2 | 84600515 | 1 | 189 | 187 | 0 | 0.421 |
| 3 | 84600544 | 2 | 18 | 17 | 0 | 0.738 |
| 4 | 84600574 | 2 | 148 | 147 | 0 | 0.649 |
| 5 | 84600603 | 3 | 27 | 26 | 0 | 0.912 |
| 最终 | 84600605 | 3 | 29 | 28 | 0 | 0.842 |

- 3 个 creep 的 role/sourceId：`Harvester84600327`（旧代码产出，source `…1c9`）、`Harvester_W22N19_84600527`（新代码，source `…1ca`）、`Harvester_W22N19_84600589`（新代码，source `…1c9`）。新代码的房间前缀命名说明 push 已在运行。
- controller progress 仍为 0：bot 先补 harvester 配额（`energyCapacityAvailable=300` 不满足 `<300`，按 MAX_HARVESTERS=3 处理），尚未进入 upgrader 阶段；不是故障。
- CPU 0.42–0.91，远低于 20；spawn 能量在 18–189 间循环，说明采集和孵化正常。safemode 仍为 84620326。

> 以下 4.5–4.7 为 2026-12-01 快照，source 分配策略已被 4.8 取代；保留作历史证据。

### 4.5 W22N19 路径与采矿位分析（落房后只读）

快照时间 Game.time 84601189；此时 RCL2、controller progress 37、`Spawn1` 300 energy、safeMode 84620326（剩余约 19,137 tick）。落房后 source 容量从落房前的 1500 变为 **3000**（当前 upper 2902/3000、lower 2890/3000），以下按 3000 计算。

**坐标与 PathFinder（默认 plainCost=1、swampCost=5、wall 不可走，8 方向）**

| 起点 → Spawn1 (41,44) | 路径长度 | cost | 沿途 plain/swamp |
| --- | --- | --- | --- |
| upper source (31,40) | 25 | 41 | 21 / 4 |
| lower source (39,45) | 2 | 2 | 2 / 0 |
| controller (42,39) | 5 | 5 | 5 / 0 |

补充（upgrader 用）：upper → controller 最近可达格 (42,38) cost **35**；lower → controller 最近可达格 (43,40) cost **5**。controller 自身格在 terrain 中是 wall，所以按相邻格计算。

**采矿站位**

| source | 站位 | 地形 | 可达性 |
| --- | --- | --- | --- |
| upper (31,40) | 仅 (32,39) | plain | 1 个，无第二站位 |
| lower (39,45) | (39,44)、(40,44)、(40,45) | 全部 plain | 三个站位互相连通，无需绕墙 |

**当前分配快照（Memory + room-objects）**

| creep | sourceId → source | 位置 | store | working | 最近动作/目的地 |
| --- | --- | --- | --- | --- | --- |
| `Harvester84600327` | `…1c9` → upper | (37,29) | 40 | false | `_move.dest` (31,40) |
| `Harvester_W22N19_84600527` | `…1ca` → lower | (40,44) | 47 | false | harvest (39,45) |
| `Harvester_W22N19_84600589` | `…1c9` → upper | (36,30) | 45 | false | `_move.dest` (31,40) |
| `Builder_W22N19_84600667` | — | 去 (39,43) | — | — | building，target `6b0ea831…`（extension） |
| `Upgrader_W22N19_84600727` | — | 去 (31,40) | — | — | `_move.dest` upper source |

快照时是 **2 upper + 1 lower**；upper 只有 1 个采矿位，2 个 harvester 会排队，且 upgrader 也在去 upper source，进一步争抢这 1 个站位；lower 的 3 个站位只用了 1 个。

**construction sites（快照时 5 个）**

| 类型 | 坐标 | 进度/总量 |
| --- | --- | --- |
| extension | (40,42) | 5 / 3000 |
| extension | (41,42) | 0 / 3000 |
| extension | (42,42) | 0 / 3000 |
| extension | (43,42) | 15 / 3000 |
| extension | (39,43) | 105 / 3000 |

**吞吐估算（理论上限；按 path cost 折算往返，carry 50、2 WORK）**

往返成本 = 2 × cost；周期 = 往返 + 采满时间（50/(2×WORK)=12.5）+ 1 tick 交付。单 harvester 吞吐：
- upper：50 / (82 + 12.5 + 1) ≈ **0.52/tick**
- lower：50 / (4 + 12.5 + 1) ≈ **2.86/tick**

| 方案 | 组成 | 估算吞吐 | 说明 |
| --- | --- | --- | --- |
| 当前 | upper 2 + lower 1 | upper 实际只有 1 个站位（≈0.52，另 1 个排队）+ lower 1（2.86）≈ **3.4/tick** | upgrader 还争 upper 站位 |
| A | upper 1 + lower 2 | 0.52 + 2×2.86 ≈ **6.2/tick** | 仍有 1 个 harvester 走 upper 沼泽长路 |
| B | upper 0 + lower 3 | 3×2.86 ≈ **8.6/tick**（受 lower 10/tick 再生上限约束，仍低于 10） | 消除 upper 沼泽往返 |
| C | upper drop mining + hauler | 依赖 hauler：100 carry 约 1.19/tick、200 carry 约 2.38/tick；需 2–4 个 hauler 才能追上 upper 2 WORK 的 4/tick 采集 | 需要 hauler role + container，当前代码不支持 |

按实际 body/fatigue 估算（empty CARRY 不计，loaded 计入；plain 2/swamp 10 疲劳/非 MOVE 部件，MOVE 每 tick 减 2）单 harvester 吞吐：upper 约 0.23–0.87/tick（取决于 body），lower 约 1.56–3.26/tick；排名和结论与上表一致，upper 更长更慢。

**结论（当时建议，已被 4.8 取代：现为 1A/2B）：推荐 B（放弃 upper，3 个 harvester 全去 lower）**

1. upper 只有 1 个采矿位、path cost 41（25 步、4 格沼泽），单 harvester 实际只能交付约 0.2–0.9/tick；保留 harvester 在 upper 主要是浪费 creep 和制造沼泽长距离转移。
2. lower 有 3 个互相连通的 plain 站位、path cost 2；3 个 harvester 可一位一个，不排队，RCL3 body 下约 9.8/tick，接近 lower 10/tick 的再生上限。B 比 A 多约 2.4/tick，且完全消除 upper 的沼泽运输。
3. B 只需改 source 分配（upper 配额 0、lower 配额 3）；C 需要 hauler role 和 container，当前代码没有，A 仍保留一条沼泽长路。

**权重建议（当时，已被两阶段 `pickSource` 取代）**：站位数量应作为**硬上限**（upper 最多 1、lower 最多 3），再用**路径 cost** 作为软权重；当时的算法按“harvester 数量最少”分配并用 Euclidean range 打破平局，不看站位和墙/沼泽，因此会稳定地给出 2+1。单纯用路径 cost 也不够，必须先把站位数量作为上限，否则仍会超配 upper。

**迁移说明**：本节表格是迁移前（2 upper + 1 lower）的快照；4.6 已把两个 upper harvester 的 `sourceId` 改为 lower，迁移后 3 个 harvester 都绑定 lower。这是 2026-12-01 的状态，已被 4.8 的 1A/2B 取代。

**额外问题（当时）**：upgrader 的 `_move.dest` 曾是 upper source (31,40)，因为旧代码取 `state.sources[0]`；upper → controller 的 cost 是 35，lower → controller 是 5。当时建议把 upgrader 的取源改为按路径 cost 选择（或固定选 lower）；现由统一的 source 分配逻辑处理（见 4.8）。

### 4.6 Memory 迁移与工地复核（2026-12-01）

**Memory 写入 API 格式（实测）**

- `POST https://screeps.com/api/user/memory`，body 为 **`{path, value, shard}`**，不是整份 Memory。
- `shard` 必须放在 **body** 里：只带 `?shard=shard3` query 的写入返回 `ok:1`，但 30 tick 后 sourceId 仍是旧值；body 带 `"shard":"shard3"` 后，响应 op 里带 `"shard":"shard3"`，写入持久。
- GET 仍用 `?shard=shard3`。
- 探测/写入均未打印 token；每次写入只改一个 `creeps.<name>.sourceId` 字段。

**迁移记录**

- upper source id：`5bbcabae9099fc012e6341c9`；lower source id：`5bbcabae9099fc012e6341ca`。
- 两个目标 creep：
  - `Harvester84600327`：`…1c9` → `…1ca`
  - `Harvester_W22N19_84600589`：`…1c9` → `…1ca`
- 两次写入均返回 HTTP 200 `ok:1`；op expression 分别为 `Memory['creeps']['Harvester84600327']['sourceId']= "…1ca"` 和 `Memory['creeps']['Harvester_W22N19_84600589']['sourceId']= "…1ca"`，均带 `"shard":"shard3"`。
- 第一次仅 query shard 的写入被回滚；body 加 shard 后重试一次成功（用户允许的 1 次重试），未再重复写、未删 creep。

**迁移后验证（Game.time 84601642，写入后约 45 tick）**

| creep | sourceId | `_move.dest` | 位置 | store |
| --- | --- | --- | --- | --- |
| `Harvester84600327` | `…1ca` | (42,42)（extension 工地） | (43,36) | 50 |
| `Harvester_W22N19_84600527` | `…1ca` | (39,45) lower | (40,44) | 47 |
| `Harvester_W22N19_84600589` | `…1ca` | (39,45) lower | (40,31) | 45 |

- 3 个 `sourceId` 全部等于 lower id；无人位于 (32,39)；无人 `_move.dest` 指向 (31,40)。
- `stats.time = 84601641`（当前 Game.time 84601642），`stats.cpu.used = 4.91`（limit 20）。
- `Harvester_W22N19_84600527` 已在下方的 (40,44) 站位；`Harvester_W22N19_84600589` 仍在从上方返回 lower 的路上（(40,31) → (39,45)），因为 fatigue/距离需要更长时间；`Harvester84600327` 因 spawn/extension 满能量，正在去 (42,42) extension 工地建造，完成后会回 lower 采集。迁移本身（sourceId/dest）已生效，位置收敛是运动时间问题。

**extension 工地复核（Game.time 84601645）**

PathFinder 检查基于 terrain（plain 1、swamp 5、wall 不可走），未把已建成 structure 计入；当前 5 个 site 全部通过：

| 类型 | 坐标 | 进度/总量 | upper 8 邻域 | lower 8 邻域 | spawn 8 邻域 | spawn→upper 路径 | spawn→lower 路径 | spawn→controller 路径 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| extension | (40,42) | 5 / 3000 | 否 | 否 | 否 | 否 | 否 | 否 |
| extension | (41,42) | 0 / 3000 | 否 | 否 | 否 | 否 | 否 | 否 |
| extension | (42,42) | 20 / 3000 | 否 | 否 | 否 | 否 | 否 | 否 |
| extension | (39,43) | 1225 / 3000 | 否 | 否 | 否 | 否 | 否 | 否 |
| extension | (43,43) | 0 / 3000 | 否 | 否 | 否 | 否 | 否 | 否 |

- 之前的 (43,42) 站点已不存在，当前该格没有 structure；当前 5 个 site 均不在两条 source→spawn 路径、controller→spawn 路径、source 8 邻域或 spawn 8 邻域内。
- 工地本身不阻挡移动；建成后的 extension 会成为障碍，实际路径可能变化，后续可在建成后用 `room-terrain` + structure 重新核算。

### 4.7 W22N19 harvester 归属与 container 机制（只读诊断，2026-12-01）

**当前 harvester（Game.time 84602001，Memory + room-objects）**

| 名字 | sourceId | 位置 | store | working | `_move.dest` | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| `Harvester_W22N19_84600527` | `…1ca`（lower） | (40,44) | 45 | true | (39,45) | 在 lower 采矿位 |
| `Harvester_W22N19_84600589` | `…1ca`（lower） | (39,44) | 49 | false | (39,45) | 在 lower 采矿位 |
| `Builder_W22N19_84600667` | — | (40,45) | 25 | — | (39,45) | 在 lower 第三个采矿位采矿 |
| `Upgrader_W22N19_84600727` | — | (41,47) | 0 | — | (39,45) | 正去 lower source |

- 当前 Memory 里只有 **2 个 harvester**，不是 4 个；`Harvester84600327` 已不在 Memory（TTL 到期/死亡）。
- lower 的 3 个采矿位被 **4 个 creep** 共用：2 harvester + builder + upgrader。builder/upgrader 没有 `sourceId`，但新代码让它们去 lower source 采矿；因此视觉上是“4 个在 lower，第 4 个排队”。
- 没有 harvester 的 `sourceId` 指向 upper；也没有 `_move.dest` 指向 (31,40)。
- `stats.time = 84602000`（当前 84602001），CPU 2.97/20。

**两个 source 的 8 邻域（引擎 terrain，`y*50+x`）**

upper (31,40)：

| 坐标 | terrain | object | 可达 |
| --- | --- | --- | --- |
| (30,39) | wall | — | 否 |
| (31,39) | wall | — | 否 |
| (32,39) | plain | — | 是 |
| (30,40) | wall | — | 否 |
| (32,40) | wall | — | 否 |
| (30,41) | wall | — | 否 |
| (31,41) | wall | — | 否 |
| (32,41) | wall | — | 否 |

非墙 1 个，可达 1 个。

lower (39,45)：

| 坐标 | terrain | object | 可达 |
| --- | --- | --- | --- |
| (38,44) | wall | — | 否 |
| (39,44) | plain | creep | 是 |
| (40,44) | plain | creep | 是 |
| (38,45) | wall | — | 否 |
| (40,45) | plain | creep | 是 |
| (38,46) | wall | — | 否 |
| (39,46) | wall | — | 否 |
| (40,46) | wall | — | 否 |

非墙 3 个，可达 3 个；creep 是临时占用，不是 structure。

**`countWalkableNeighbors` 口径**

- 源码（`src/room/spawn.ts` 的 `countWalkableNeighbors`）统计 8 邻域：跳过中心、边界与地形墙，并额外排除 `blocked` 集合里的 blocking structure；`countSourceCapacity` 会传入 `collectBlockingStructureKeys(findBlockingStructures(room))`。
- blocking structure 按 `collectBlockingStructures` 判定：constructedWall、spawn、extension、tower、storage 等排除；road、container、rampart、extractor 视为可走。
- 仍不检查动态 creep 占位，也不检查邻格是否被墙围死（这部分仍是近似）；但不会再把 blocking structure 当采矿位。
- 本房间 upper capacity = 1、lower capacity = 3，不变（两组邻格都没有 blocking structure）。

**container 机制（官方文档 + 引擎实现）**

- `Creep.transfer(target, resourceType, amount?)`：文档写 target “has to be at adjacent square”；引擎实际检查 `target.pos.isNearTo(this.pos)`，`isNearTo` 的判定是 `|dx|<=1 && |dy|<=1`，所以 **同格（range 0）也允许**。
- `Creep.withdraw(target, resourceType, amount?)`：同样走 `isNearTo`，同格/相邻均可。
- `Creep.pickup(target)`：文档明确“adjacent square or at the same square”；引擎同样 `isNearTo`。
- `Creep.drop(resourceType, amount?)`：没有 target，资源直接掉在 creep 当前格；同格/相邻 pickup 均可。
- 结论：**container 不能实现隔空/远距离/拐角资源移动**；transfer/withdraw/pickup 的上限是 Chebyshev 距离 1（含同格），不能跨 2 格，也不存在“沿墙拐角传送”。container 的作用是缓冲：miner 站在 source 邻格的 container 上，采 source（range 1）并 transfer 到脚下 container（引擎允许 range 0）；hauler 站在 container 相邻格（range 1）withdraw。最短距离：采矿 1 格、采矿→container 0 格、container→hauler 1 格。若 hauler 站到 container 格上则和 miner 争同一格，不能同时站。
- 文档措辞与引擎差异：文档说 transfer/withdraw 需要 adjacent，引擎用 isNearTo 接受同格；以引擎实际行为为准，但代码审查/文档引用时应同时注明两者。

**第 4 个 harvester 的正确归属**

- lower capacity = 3，upper capacity = 1；若存在第 4 个 harvester，正确归属是 **upper**，不是继续在 lower 排队。
- `MAX_HARVESTERS = 3`，正常情况下不应出现第 4 个 harvester。`pickSource` 现为两阶段：先保证每个可用 source（`!incomplete` 且 capacity > 0）至少 1 人，再在未满的 source 中按 `cost * (assigned + 1)` 评分分配；因此实际分配为 1 个 upper（source A）+ 2 个 lower（source B），见 4.8。旧快照里看到的 4 个 lower creep 是 2 harvester + builder + upgrader，不是 4 harvester。
- 如果确实观察到第 4 个 harvester：
  - `sourceId` 为 lower → 分配过期/手工迁移残留，应改为 upper（或等自然补员）。
  - `sourceId` 为 upper 但停在 lower → 路径/状态问题（upper 只有 (32,39) 一个采矿位且可达，`range: 1` 寻路后 cost 约 60，含 blocking structure 绕行）。

### 4.8 经济改造 MMO 灰度（2026-12-02）

- 部署：私有服 e2e 98 tests 全部通过后灰度到 MMO；部署产物 sha256 `4556f57855be2824537d62de255a7bd453c4c44c583c9e2ab93dc87634d929e1`。
- 分工：3 个 harvester，1 个绑 source A、2 个绑 source B；source A 已实际采集，A/B 能量随分配持续产出。
- road 工地：沿 x=32 推进，(32,39) 已开工；未新增 (28,40) 工地；旧 (28,40) road 保留待 decay，不主动拆除。
- CPU：1.97–2.70（limit 20）。
- 取能行为：builder 能量 50→0；upgrader 能量 46→26→2→0→34，说明有能量即工作到 0、再回采，不再只消耗零头。

### 4.9 最终角色状态与 CPU 缓存（2026-12-02）

- 最终部署：本地 / pserver / MMO `default` 为同一产物，sha256 `ccc9bd47e407685df22e20eadfda1a2dc9f4a27b7337e02d5840394b1809a9b0`，41,470 字节；4.8 保留为中间版本。
- 验证：14 个测试文件 / 106 个测试通过；build / lint / format 全绿（format 55 文件）。
- 私有服 e2e 200 tick：CPU 5.28494/20，bucket 10000，14 creep（H6/B4/U4）；`creeps-non-decreasing` 出现两次 14→13→14（死亡→补孵），最终 14，按已知 flake 接受。
- MMO `W22N19`：CPU 1.37–2.40/20，bucket 10000，5 creep；builder 工作态能量 21/16/11/6/1、upgrader 29/14/0/38/23 持续消耗，未再出现“2 能量进入工作态”。
- 角色状态统一：`src/role/energy.ts` 的 `isWorking(wasWorking, energy, freeCapacity) = energy > 0 && (wasWorking || freeCapacity === 0)`；builder/upgrader/harvester 满仓（或 withdraw）才进入工作，进入后用到 0；空 source 且有能量时直接工作。
- CPU 优化：`src/room/build.ts` 的 `planSignature` 用 blocking `type@x,y` 排序、己方结构 id 排序、工地 id 排序、spawn id、RCL 目标数量；输入未变且上次无产出时跳过地形快照/PathFinder/选址。签名含身份而非数量，同数量换位置会重算。私有服同场景 CPU 均值 9.84 → 6.26（-36%）。
