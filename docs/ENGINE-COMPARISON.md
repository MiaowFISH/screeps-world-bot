# 公开服与私有服引擎对比

观测时间：公开服 2026-12-17（shard3），私有服 2026-12-19 至 2026-12-20。默认私有服为本地 `server/`（`http://127.0.0.1:21025`，Node 26.15.0），远端旧服 `100.98.76.83:21025` 保留为 `pserver-remote`（Node 26.13.1）；两者均为 `@screeps/engine@4.4.3` / `@screeps/common@2.17.0`，不再安装 `screeps` 元包，直接逐包安装并以 `@screeps/launcher` 启动。

## 1. 运行时版本

| 项目 | 公开服 MMO | 私有服（staging） |
| --- | --- | --- |
| Node.js | 26（官方已升级） | 本地 26.15.0、远端 26.13.1（`.nvmrc` = `26`） |
| 启动包 | 官方闭源新版，`/api/version` 返回 `package: 251`、`protocol: 14` | `@screeps/launcher@4.2.1` 直接启动（`node node_modules/@screeps/launcher/bin/screeps.js start`） |
| 游戏引擎 | 支持 `terminalNode`、终端连通、`pvpDamage` 等 | `@screeps/engine@4.4.3`、`@screeps/common@2.17.0` |
| backend / driver | 官方实现 | `@screeps/backend@3.3.3`、`@screeps/driver@5.3.0` + `mods/engine-443-driver-compat.cjs` |
| 其他依赖 | 官方构建 | `@screeps/storage@5.1.4`、`@screeps/pathfinding@0.4.17`、`isolated-vm@7.0.3`、`nan@2.30.0`（overrides） |
| 数据库 | 官方持久世界存储 | LokiJS 单文件 `db.json` |
| Tick | 固定实时节拍 | `env.data.tickRate = 100`（约 10 tick/s，可调） |
| CPU 限制 | 账号真实 CPU（20/shard3）与 GCL 规则 | 用户 `cpu` 可设（staging 取 MMO 账号的 20），bucket 10000 |
| 账号鉴权 | 官方 token / Web | `screepsmod-auth` 持久 token + 密码；`mods/no-steam-api.cjs` 跳过 Steam API 初始化 |

`@screeps/engine@4.4.3` / `@screeps/common@2.17.0` 相对 `screeps@4.3.4` 元包固定的 4.3.4 / 2.16.0 增加了 `terminalNode`（`STRUCTURE_TERMINAL_NODE`、`TERMINAL_NODE_HITS = 2000000`、`TERMINAL_NODE_REPAIR_PER_TICK = 400`、`ERR_ACCESS_DENIED = -16`、`calcWorldBounds` 等）、`Game.map.hasTerminalConnection`、终端节点处理器与终端连通网格、`pvpDamage` 统计、stronghold 寻敌改动和移除 spawn stomping 等。npm 上 `screeps@4.3.4` 仍固定依赖 4.3.4 / 2.16.0，因此私有服改为逐包安装。

`@screeps/driver@5.3.0` 未实现 engine 4.4.3 需要的驱动接口，私有服用 `mods/engine-443-driver-compat.cjs` 补齐：

- `driver.terminalNodes`：使用 `@screeps/common` 2.17 的节点选址规则（避开 blocker、墙格需有相邻可行走格）。
- `driver.getTerminalGrid()`：在主循环 tick 起始按世界边界与 `active: true` 的 terminalNode 计算连通分量网格，并写入共享 env `terminalGrid`（仅内容变化时写入）。
- `driver.getInterRoom()` 第 6 项与 `runtimeData.terminalConnectivity`：供 processor 全局市场和玩家沙箱读取同一 tick 起始网格。

terminalNode 由 4.4.3 引擎在已处理的普通房间中自动重生（缺少节点且无 terminalNode ruin 时插入 `hits: 400` 节点），每 tick 修复 400 hits，经过 4,999 tick 达到 2,000,000 hits 转为 `active: true`；staging 导入的 `terminalNode` 保留 MMO 的 active/hits 状态并成为真实 `StructureTerminalNode`。

## 2. 引擎行为差异

- **`Game.creeps` 与孵化中的 creep**：公开 MMO 的 `Game.creeps` 不包含正在孵化的 creep；私有服 4.4.3 仍在 `populateRegister` 中把所有属于当前用户的 creep 注册进 `game.creeps`（`spawning` 只关闭其方法并影响 `FIND_CREEPS`）。`src/memory.ts` 的 `findDeadCreepMemoryNames` 已先收集 `spawn.spawning.name` 白名单，兼容两种行为。
- **`Game.map.getRoomLinearDistance`**：4.4.3 废弃了 `continuous` 参数并停止跨世界边界回绕；`src/main.ts` 不传 `continuous`，不受影响。
- **世界与功能面**：私有服没有公开世界的市场、power、shard、portal、nuke、真实入侵者/据点和跨 shard 机制；商业/竞技相关行为仍只能在 MMO 或 PTR 验证。
- **CPU 与时间**：私有服可以把 tick 压到 100ms 并修改用户 CPU，但不能替代 MMO 的实时节拍、CPU bucket 和 GCL 规则。
- **API 细节**：两家 `/api/version` 都是 `protocol: 14`；公开服带 `package: 251`、`historyChunkSize: 100`，私有服 `historyChunkSize: 20` 且没有 `packageVersion`。两边 `/api/user/memory` 都返回 `gz:<base64>`。私有服 `/api/game/room-objects` 返回 `{objects, users}`（没有 `ok` 字段），公开服返回 `{ok: 1, objects, users}`；共享客户端两者都接受。
- **房间数据**：两边地形字符串均为 2500 字符、`y*50+x` 索引（`0` plain / `1` wall / `2` swamp / 位掩码时可为 `3`）。自然对象（source / controller / mineral）可以直接生成在墙格上，这是正常地图数据；玩家结构、creep 与地形在同一坐标网格上。
- **已知日志噪音**：私有服 backend 对 `/api/game/time` 注册了两次路由，GET 该接口会写 `ERR_HTTP_HEADERS_SENT` 未处理拒绝日志，但响应本身正常；轮询时间会放大该日志。`logs/backend.log` 还有 `simplebot` 路径缺失警告。引擎 `engine_main` / `engine_processor*` / `engine_runner*` 无异常。

## 3. 同一份脚本在两个引擎上能否得到相同结果

**结论：对当前 bot 使用的 API 面（`Game.creeps`、`Room` 结构/工地、`Source`/`Controller`、`Spawn`、`Memory`、`CPU`、`terminalNode` 与引擎地形）逻辑一致，可以产生相同语义的结果；逐 tick 完全一致不能保证。**

2026-12-19 私有服实测（本地构建 `dist/main.cjs`，193,485 字节，sha256 `f06b30befe659967a0c2d50f8103270dab815a58ac6e404eb5c03cd2f4aaec1e`）：

- `bun run stage:sync`：拉取公服 `E27S57` / `E28S57` 共 145 + 251 = 396 个对象（含 2 个 active terminalNode）与 Memory，`$activeWorld` 与本地构建一致；新 launcher 启停下 `Game.time` 从 84,964,312 推进到 84,964,383（+71 tick），`Memory.version=4`，观测到 13 个 creep（Carrier=4, Claimer=1, Harvester=4, Upgrader=4），CPU 约 8.4/20，两房 RCL6 能量容量 1,800 / 2,300。
- `bun run e2e --dest pserver --ticks 60 --room E27S57 --room E28S57`：PASS，`Game.time` +70，角色/身体/能量/creep 稳定断言全过，最大身体 21 部件 / 1,050 能量。
- 引擎 4.4.3 隔离验证：respawn 插入 `terminalNode`（hits=400, hitsMax=2,000,000, active=false），4,999 次修复 tick 后 active=true；连通网格 52×78、1 个分量，`E27S57`/`E28S57` 连通、`W0N0` 不连通。
- `test/scenarios/movement.cjs` 在 4.4.3 下的对向换位、堵塞、预留、地形场景全部通过。
- 引擎日志 `engine_main.log`、`engine_processor*.log`、`engine_runner*.log` 未见异常；`logs/backend.log` 仅有上述时序噪音与 `simplebot` 警告。

2026-12-20 本地 `server/` 复测（Node 26.15.0，`screeps.json` 的 `pserver` 指向 `127.0.0.1:21025`，`stage:sync` 自动进入本地模式）：

- `bun run stage:sync -- --ticks 60`：PASS，导入 `E27S57` / `E28S57` 共 396 个对象（含 2 个 active terminalNode），`Game.time 84,968,079 -> 84,968,139 (+60)`，`Memory.version=4`，12 个 creep，两房 RCL6。
- `bun run e2e --dest pserver --ticks 60 --room E27S57 --room E28S57`：PASS，`Game.time 84,968,243 -> 84,968,305 (+62)`，14 个 creep，时间推进、Memory、角色、能量、身体与数量稳定断言全部通过。

差异带来的限制：

- 涉及 `Game.creeps` 是否包含孵化中 creep 的边缘路径在两端行为不同，现有代码已显式处理；若后续代码直接用 `Game.creeps` 统计孵化中单位，两端会分叉。
- 私有服 4.4.3 已支持 `terminalNode` 与终端连通网格，但市场、power、shard、nuke 等对象/接口仍不存在或不模拟，不能替代 MMO 验证。
- 实时节拍与 CPU 限制不同，长时间运行后的绝对 Game.time、死亡/再生时间与真实 MMO 会自然漂移；staging 只验证相对状态与逻辑推进。

## 4. 公开服地图数据能否上传并覆盖私有服

**结论：可以。已验证将公开服 `E27S57`、`E28S57` 的地形、全部房间对象与 Memory 导入私有服 4.4.3 并持续运行。**

`bun run stage:sync` 的实际处理（`scripts/stage-sync.ts` + `scripts/pserver-apply.cjs`）：

1. 从 MMO 读取 owned rooms（`/api/user/overview`）、`/api/game/time`、`/api/game/room-terrain?encoded=1`、`/api/game/room-objects`、`/api/user/memory`，保存快照到 `.cache/staging/`。
2. 本地默认目标（`server/`）：停本地私服后备份 `server/db.json` 为 `server/db.json.bak-pre-stage-<timestamp>`，把 `scripts/pserver-apply.cjs` 复制为 `server/.staging-apply.cjs`，用快照 JSON 经 stdin 调用 Node 26 执行，完成后删除 helper；远端目标仍通过 SSH/scp 传送 `.staging-apply.cjs` 与 `.staging-snapshot.json` 并清理临时文件。
3. 通过 LokiJS 修改 `db.json`：
   - `rooms.objects` 清空并写入快照对象，保留对象 `_id` 与全部状态字段，把 MMO 归属用户映射到私有服目标用户（`pserver.username`），NPC id `2`/`3` 不变；`terminalNode` 随快照带入并在 4.4.3 中生效。
   - `rooms` / `rooms.terrain` 写入对应房间与 2500 字符地形；`env.data.gameTime` 对齐 MMO 快照 tick，使 `ageTime`、`downgradeTime`、`nextDecayTime`、`nextRegenerationTime` 等绝对时间字段继续有效。
   - `env.data["memory:<userId>"]` 写入 MMO Memory；`env.data.activeRooms` 预置同步房间，`env.data.terrainData` 由全部 `rooms.terrain` 重新压缩生成，`accessibleRooms` 并入新房间；清掉旧 `env.data.terminalGrid`。
   - `users.code` 中目标用户所有 `activeWorld: true` 记录的 `modules.main` 替换为本地构建并设置时间戳，确保重启后的第一个 tick 就运行候选代码。
   - 清理旧 `rooms.flags` / `rooms.intents` 与过期的 `roomVisual` / `roomHistory` / `mapView` / `roomEventLog` / `scrScriptCachedData` 键。
4. 以 Node 26 执行 `node node_modules/@screeps/launcher/bin/screeps.js start` 重启私服（本地直接启动，远端经 SSH + nvm），校验 `$activeWorld` 与本地 `dist/main.cjs` 一致，等待 `--ticks` 个快速 tick 并输出观察摘要。

实测结果：`E27S57` 145 个对象 + `E28S57` 251 个对象，共 396 个对象（含 2 个 active terminalNode）、Memory 约 1.9 KB；私有服 Game.time 从 84,964,312 起正常推进，角色与房间状态与公服快照一致。

导入限制与注意事项：

- 只同步目标房间；不拉取其他玩家、市场、power、flags、邻房地形。当前 bot 只访问自身房间，若未来需要跨房寻路/扩张，需要扩展同步范围。
- Memory 原样保留（包括 `probe`、`probe2` 等额外键）；`Memory.stats` 会在私有服下一 tick 被重写。
- 复原私服旧世界：使用 `stage:sync` 输出的 `backupFile` 执行 `cp <backupFile> server/db.json`（本地）或 `cp <backupFile> /root/screeps-world-server/db.json`（远端），再用新 launcher 命令重启私服。
- staging 只用于验证；确认后由用户手动执行 `bun run push:default`，自动化不推送公开服。
