# 公开服与私有服引擎对比

观测时间：2026-12-17。公网 `screeps.com`（shard3）与私有服 `100.98.76.83:21025` 均为实测；私有服在 Node 26 下运行 `screeps@4.3.4`。

## 1. 运行时版本

| 项目 | 公开服 MMO | 私有服（staging） |
| --- | --- | --- |
| Node.js | 26（官方已升级） | 26.13.1（nvm `.nvmrc` = `26`） |
| `screeps` 包 | 官方闭源新版，`/api/version` 返回 `package: 251`、`protocol: 14` | `screeps@4.3.4`（npm 最新 standalone） |
| 游戏引擎 | 新于 standalone 4.3.4；已出现 `terminalNode` 对象与新战斗/据点特性 | `@screeps/engine@4.3.4`、`@screeps/common@2.16.0` |
| backend / driver | 官方实现 | `@screeps/backend@3.3.3`、`@screeps/driver@5.3.0` |
| 原生依赖 | 官方构建 | `isolated-vm@7.0.3`、`nan@2.30.0`（package overrides） |
| 数据库 | 官方持久世界存储 | LokiJS 单文件 `db.json` |
| Tick | 固定实时节拍 | `env.data.tickRate = 100`（约 10 tick/s，可调） |
| CPU 限制 | 账号真实 CPU（20/shard3）与 GCL 规则 | 用户 `cpu` 可设（staging 取 MMO 账号的 20），bucket 10000 |
| 账号鉴权 | 官方 token / Web | `screepsmod-auth` 持久 token + 密码；`mods/no-steam-api.cjs` 跳过 Steam API 初始化 |

`@screeps/engine@4.4.3` / `@screeps/common@2.17.0` 相对 standalone 使用的 4.3.4 / 2.16.0 增加了 `terminalNode`（`STRUCTURE_TERMINAL_NODE`、`TERMINAL_NODE_HITS`、terminal network/processor）、`pvpDamage` 统计、stronghold 寻敌相关改动与移除 spawn stomping 等。当前 `screeps@4.3.4` 仍固定依赖 4.3.4 / 2.16.0，因此私有服能保存 `terminalNode` 对象，但引擎不会实例化或模拟它。

## 2. 引擎行为差异

- **`Game.creeps` 与孵化中的 creep**：公开 MMO 的 `Game.creeps` 不包含正在孵化的 creep；私有服引擎在 `populateRegister` 中把所有属于当前用户的 creep 都注册进 `game.creeps`（`spawning` 只关闭其方法并影响 `FIND_CREEPS`）。`src/memory.ts` 的 `findDeadCreepMemoryNames` 已先收集 `spawn.spawning.name` 白名单，兼容两种行为。
- **世界与功能面**：私有服没有公开世界的市场、power、shard、portal、nuke、真实入侵者/据点和跨 shard 机制；商业/竞技相关行为只能在 MMO 或 PTR 验证。
- **CPU 与时间**：私有服可以把 tick 压到 100ms 并修改用户 CPU，但不能替代 MMO 的实时节拍、CPU bucket 和 GCL 规则。
- **API 细节**：两家 `/api/version` 都是 `protocol: 14`；公开服带 `package: 251`、`historyChunkSize: 100`，私有服 `historyChunkSize: 20` 且没有 `packageVersion`。两边 `/api/user/memory` 都返回 `gz:<base64>`。私有服 `/api/game/room-objects` 返回 `{objects, users}`（没有 `ok` 字段），公开服返回 `{ok: 1, objects, users}`；共享客户端两者都接受。
- **房间数据**：两边地形字符串均为 2500 字符、`y*50+x` 索引（`0` plain / `1` wall / `2` swamp / 位掩码时可为 `3`）。自然对象（source / controller / mineral）可以直接生成在墙格上，这是正常地图数据；玩家结构、creep 与地形在同一坐标网格上。
- **已知日志噪音**：私有服 backend 对 `/api/game/time` 注册了两次路由，GET 该接口会写 `ERR_HTTP_HEADERS_SENT` 未处理拒绝日志，但响应本身正常；轮询时间会放大该日志。引擎 `engine_main` / `engine_processor*` / `engine_runner*` 无异常。

## 3. 同一份脚本在两个引擎上能否得到相同结果

**结论：对当前 bot 使用的 API 面（`Game.creeps`、`Room` 结构/工地、`Source`/`Controller`、`Spawn`、`Memory`、`CPU` 与引擎地形）逻辑一致，可以产生相同语义的结果；逐 tick 完全一致不能保证。**

已实测证据（2026-12-17）：

- 本地 `dist/main.cjs` 为 164,676 字节，sha256 `0d28073fec654e433f035b3a288a87f4405f7b257991b4b623611845813c202d`。
- 公开服 `/api/user/code?branch=default` 的 `main` 与本地构建逐字节一致；私有服 `$activeWorld` 的 `main` 在 `stage:sync` / `e2e` 后也与本地构建逐字节一致。
- 公服 `E27S57` / `E28S57` 的实时状态与 Memory 导入私有服后，同一份构建在私有服 100ms tick 下连续运行：40 tick staging + 60 tick E2E 全通过，`Memory.version=3`，15 个 creep 角色分布为 `Builder=1, Carrier=5, Harvester=4, Supplier=1, Upgrader=4`，`cpu.used ≈ 7.67/20`，两个 RCL6 房间能量容量 1,800 / 2,300，最大身体 15 部件 / 1,250 能量。
- 引擎日志 `engine_main.log`、`engine_processor*.log`、`engine_runner*.log` 未见异常；`logs/backend.log` 仅有上述已知 `/api/game/time` 路由噪音。

差异带来的限制：

- 涉及 `Game.creeps` 是否包含孵化中 creep 的边缘路径在两端行为不同，现有代码已显式处理；若后续代码直接用 `Game.creeps` 统计孵化中单位，两端会分叉。
- 公开服的 `terminalNode`、市场、power、shard、nuke 等对象/接口在私有服 4.3.4 上不存在或不模拟，不能在私有服验证。
- 实时节拍与 CPU 限制不同，长时间运行后的绝对 Game.time、死亡/再生时间与真实 MMO 会自然漂移；staging 只验证相对状态与逻辑推进。

## 4. 公开服地图数据能否上传并覆盖私有服

**结论：可以。已验证将公开服 `E27S57`、`E28S57` 的地形、全部房间对象与 Memory 导入私有服并持续运行。**

`bun run stage:sync` 的实际处理（`scripts/stage-sync.ts` + `scripts/pserver-apply.cjs`）：

1. 从 MMO 读取 owned rooms（`/api/user/overview`）、`/api/game/time`、`/api/game/room-terrain?encoded=1`、`/api/game/room-objects`、`/api/user/memory`，保存快照到 `.cache/staging/`。
2. 停私服前备份 `db.json` 为 `db.json.bak-pre-stage-<timestamp>`；停服后通过 LokiJS 修改 `db.json`：
   - `rooms.objects` 清空并写入快照对象，保留对象 `_id` 与全部状态字段，把 MMO 归属用户映射到私有服目标用户（`pserver.username`），NPC id `2`/`3` 不变。
   - `rooms` / `rooms.terrain` 写入对应房间与 2500 字符地形；`env.data.gameTime` 对齐 MMO 快照 tick，使 `ageTime`、`downgradeTime`、`nextDecayTime`、`nextRegenerationTime` 等绝对时间字段继续有效。
   - `env.data["memory:<userId>"]` 写入 MMO Memory；`env.data.activeRooms` 预置同步房间，`env.data.terrainData` 由全部 `rooms.terrain` 重新压缩生成，`accessibleRooms` 并入新房间。
   - `users.code` 中目标用户所有 `activeWorld: true` 记录的 `modules.main` 替换为本地构建并设置时间戳，确保重启后的第一个 tick 就运行候选代码。
   - 清理旧 `rooms.flags` / `rooms.intents` 与过期的 `roomVisual` / `roomHistory` / `mapView` 键。
3. 以 Node 26 重启私服，校验 `$activeWorld` 与本地 `dist/main.cjs` 一致，等待 `--ticks` 个快速 tick 并输出观察摘要。

实测结果：`E27S57` 145 个对象 + `E28S57` 254 个对象，共 399 个对象、15 个 creep、Memory 约 3.3 KB；私有服 Game.time 从 84,912,848 起正常推进，角色与房间状态与公服快照一致。

导入限制与注意事项：

- `terminalNode`（两房共 2 个）在 4.3.4 中作为惰性对象保存在 `rooms.objects` 并可由 API 读出，但不会进入 `Game.structures`、不会运行终端网络逻辑；需要完整支持时应升级到 engine 4.4.3 / common 2.17 或更高。
- 只同步目标房间；不拉取其他玩家、市场、power、flags、邻房地形。当前 bot 只访问自身房间，若未来需要跨房寻路/扩张，需要扩展同步范围。
- Memory 原样保留（包括 `probe`、`probe2` 等额外键）；`Memory.stats` 会在私有服下一 tick 被重写。
- 复原私服旧世界：使用 `stage:sync` 输出的 `backupFile` 执行 `cp <backupFile> /root/screeps-world-server/db.json`，再重启私服。
- staging 只用于验证；确认后由用户手动执行 `bun run push:default`，自动化不推送公开服。
