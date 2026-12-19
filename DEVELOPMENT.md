# DEVELOPMENT.md

## 环境

- 本地：Bun（脚本用 Bun 运行）
- 私有服：Node.js 26 LTS（本地默认目录 `server/`，当前 v26.15.0；远端可选 `pserver-remote`，当前 v26.13.1；`.nvmrc` = `26`），逐包安装 `@screeps/engine@4.4.3` / `@screeps/common@2.17.0` / `@screeps/backend@3.3.3` / `@screeps/driver@5.3.0` / `@screeps/launcher@4.2.1` / `@screeps/storage@5.1.4` / `@screeps/pathfinding@0.4.17`（不安装 `screeps` 元包）
- 公开世界：由 `screeps.com` 托管；官方已更新至 Node.js v26，服务端引擎支持 `terminalNode`、`pvpDamage` 等特性（详见 [docs/ENGINE-COMPARISON.md](docs/ENGINE-COMPARISON.md)）
- 未特别指定环境时，房间数据和线上行为默认按公开世界 MMO 处理；私有服只用于明确指定的 staging 与回归。

Node 26 下旧版原生依赖无法编译：私有服用 `overrides` 固定 `isolated-vm@7.0.3` 与 `nan@2.30.0`，并重建 `@screeps/driver` 原生模块。移除 `screeps` 元包后其 postinstall 不再执行，安装依赖后需在 `node_modules/@screeps/driver` 手动 `npm run build` 生成 `build/runtime.bundle.js` 与 `runtime.snapshot.bin`。旧 `.nvmrc` 的 `lts/krypton` 限制已移除。

## 命令

```bash
bun install
bun run build
bun run test
bun run lint
bun run format:check
bun run stage:sync
bun run e2e --dest pserver --ticks 60 --room E27S57 --room E28S57
bun run push-pserver
bun run push-default   # 仅用户确认后手动执行
```

`bun run build` 先由 `yakumo-tsc` 做类型检查，再由 `yakumo-esbuild` 打包。产物是 `dist/main.cjs`。

## 发布前 staging 流程（公开服）

推送公开服之前，先在私有服用公开服的真实房间状态与 Memory 验证同一份构建：

1. 本地检查：`bun run test`、`bun run build`、`bun run lint`、`bun run format:check`。
2. 同步并快速验证：

```bash
bun run stage:sync -- --ticks 60
```

`scripts/stage-sync.ts` 会：

- 构建当前代码；
- 从公开服拉取 owned rooms（默认全部，可用 `--room` 指定）的 `/api/game/time`、`room-terrain?encoded=1`、`room-objects`、`user/memory`，保存到 `.cache/staging/`；
- 默认目标为本地 `server/`（`screeps.json` 的 `pserver` 主机为回环地址时自动启用；也可传 `--local`，或 `--server-dir` 指定目录）：停本地私服（匹配 `node_modules/@screeps/launcher/bin/screeps.js start` 的 launcher 及其子进程）、备份 `server/db.json` 为 `server/db.json.bak-pre-stage-<timestamp>`，把 `scripts/pserver-apply.cjs` 复制到 `server/.staging-apply.cjs` 并用快照 JSON 经 stdin 调用 Node 26 执行（LokiJS），结束后清理临时 helper；远端可选路径仍走 SSH/scp；
- 应用内容：清掉旧对象与 `terminalGrid` 缓存，写入公开服对象（保留 `_id`/状态，owner 映射到目标用户名）、地形、Memory、`gameTime` 对齐快照 tick，重建 `terrainData` 并把同步房间写入 `activeRooms`，把本地 `dist/main.cjs` 写入 `activeWorld` 代码记录；
- 用 Node 26 启动 `node node_modules/@screeps/launcher/bin/screeps.js start` 重启私服并等待 `--ticks` 个 100ms 快速 tick，输出 `Game.time`、Memory 版本/角色/CPU/房间状态摘要，并校验 `$activeWorld` 与本地构建一致。

同步会在停服前拉取第三方对象 owner 的公开 profile，并检查私服是否存在 ID 或名称冲突。导入时为该真实 owner 建立无认证的离线用户记录，保留原 owner ID、结构归属与 `my` 判断；若 profile 不可读或发生冲突，会在停服前退出。扩张场景需要把出生房、目标房及所有途经房间都重复传给 `--room`，这样地图对象与地形会一起进入 staging。

3. 断言 E2E：

```bash
bun run e2e --dest pserver --ticks 60 --room E27S57 --room E28S57
```

E2E 会重新 build 并上传 `$activeWorld`，轮询 60 tick 并检查：时间推进、`Memory.version`、`Memory.stats`、每房 Harvester 岗位、角色合法、spawn 能量正且归零后恢复（窗口内未采到 0 视为通过）、房间能量正且归零后恢复、至少一只 creep 达到 800 能量 / 12 部件身体、creep 总数稳定（允许换班重叠结束或死亡→补孵造成的 1 只下降，保持在基线 -1 以内）。详见 [e2e 验收](#e2e-验收)。4. 观察日志确认无异常：

```bash
tail -n 100 server/logs/engine_main.log
tail -n 60 server/logs/engine_processor1.log
```

远端私服可用 `ssh root@100.98.76.83 'tail -n 100 /root/screeps-world-server/logs/engine_main.log'`。

`logs/backend.log` 里 GET `/api/game/time` 的 `ERR_HTTP_HEADERS_SENT` 是已知重复路由噪音，不代表 loop 异常。5. 根据观察调整代码。只改代码时直接重跑 `bun run e2e --dest pserver ...` 即可在同一个 staging 快照上迭代；需要刷新公开服状态时再跑 `bun run stage:sync`。6. 确认无误后，**由用户手动执行** `bun run push:default` 推送公开服。自动化不得调用 `push:default`，也不得把 `e2e --dest default` 当作发布步骤。7. 恢复私服旧世界：按 `stage:sync` 输出的 `backupFile` 执行 `cp <backupFile> server/db.json`（本地）或 `cp <backupFile> /root/screeps-world-server/db.json`（远端），再重启私服。

限制：私有服 engine 4.4.3 / common 2.17.0 原生支持 `terminalNode`、终端节点重生/修复与终端连通网格，兼容 mod 补齐了公开 `@screeps/driver@5.3.0` 缺失的驱动接口；市场、power、shard、nuke 等 MMO 独有能力仍无法在私有服验证。详见 [docs/ENGINE-COMPARISON.md](docs/ENGINE-COMPARISON.md)。

## 私有服运维

### 本地私有服（默认）

本地完整环境位于 `server/`，`screeps.json` 的 `pserver` 指向 `http://127.0.0.1:21025`，本地 token、用户名和密码在 `server/.local-auth.json`，`db.json`、`assets/`、`logs/` 均在 `server/` 内。

`bun run stage:sync` 会自动停服、备份、覆盖快照并重启本地私服；手动启动：

```bash
cd server
node node_modules/@screeps/launcher/bin/screeps.js start
```

CLI：

```bash
cd server
node node_modules/@screeps/launcher/bin/screeps.js cli
```

本地日志位于 `server/logs/`。`stage:sync` 输出里的 `backupFile` 形如 `server/db.json.bak-pre-stage-<timestamp>`，恢复时执行 `cp <backupFile> server/db.json` 并重启本地私服。

### 远端私有服（pserver-remote，可选）

SSH：

```bash
ssh root@100.98.76.83
cd /root/screeps-world-server
```

### Node 版本

```bash
export NVM_DIR=/root/.nvm
. "$NVM_DIR/nvm.sh"
nvm use   # 读取 .nvmrc: 26
node -v   # v26.x（当前 v26.13.1）
```

### Node 26 升级要点

- `.nvmrc` 写 `26`，不再固定 `lts/krypton`。
- `package.json` 逐包依赖 `@screeps/engine@4.4.3`、`@screeps/common@2.17.0`、`@screeps/backend@3.3.3`、`@screeps/driver@5.3.0`、`@screeps/launcher@4.2.1`、`@screeps/storage@5.1.4`、`@screeps/pathfinding@0.4.17`（不装 `screeps` 元包），并用 `overrides` 固定 `isolated-vm@7.0.3`、`nan@2.30.0`（Node 26 下旧 6.x / 2.25.0 无法编译）。
- 安装与原生模块：

```bash
npm install --save-exact @screeps/engine@4.4.3 @screeps/common@2.17.0 @screeps/backend@3.3.3 \
  @screeps/driver@5.3.0 @screeps/launcher@4.2.1 @screeps/storage@5.1.4 @screeps/pathfinding@0.4.17
npm pkg set overrides.isolated-vm="7.0.3"
npm pkg set overrides.nan="2.30.0"
npm install-scripts approve --allow-scripts-pin @screeps/driver@5.3.0 isolated-vm@7.0.3
npm install
npm rebuild isolated-vm @screeps/driver
(cd node_modules/@screeps/driver && npm run build)
node -e "require('isolated-vm'); require('@screeps/driver'); require('@screeps/engine/dist/terminal-network'); console.log('ok')"
```

`allowScripts` 需保留 `@screeps/driver@5.3.0`、`isolated-vm@7.0.3`、github isolated-vm、`es5-ext@0.10.64`、`uglifyjs-webpack-plugin@0.4.6` 的批准；driver 的 webpack 构建依赖后两者的脚本。`@screeps/pathfinding` 不在 engine 4.4.3 的依赖里，但 driver 的 `mapgrid.js` 仍要求它。

- Steam 网络不可达时 backend 会卡在 `Connecting to Steam Web API`，不监听 21025；`mods/no-steam-api.cjs`（仓库 `scripts/pserver-mods/no-steam-api.cjs`）让 Steam 初始化立即返回，token/password 鉴权仍由 `screepsmod-auth` 提供。需要 Steam 登录时移除该 mod。

### 启动与重启

先找到父进程组并整组结束（Node 26 进程 `comm` 为 `node-MainThread`；不要用 `pkill node`）：

```bash
pid=$(pgrep -f "^node node_modules/@screeps/launcher/bin/screeps.js start$" | head -1)
if [ -n "$pid" ]; then pgid=$(ps -o pgid= -p "$pid" | tr -d ' '); kill -TERM -- -"$pgid"; sleep 2; kill -KILL -- -"$pgid" 2>/dev/null || true; fi
cd /root/screeps-world-server
export NVM_DIR=/root/.nvm && . "$NVM_DIR/nvm.sh" && nvm use >/dev/null
(setsid nohup node node_modules/@screeps/launcher/bin/screeps.js start > start.log 2>&1 < /dev/null &)
```

日志：

```bash
tail -f logs/backend.log
tail -f logs/engine_main.log
```

### mods

`mods.json` 里必须写相对路径：

```json
{
  "mods": ["node_modules/screepsmod-auth", "node_modules/screepsmod-admin-utils", "mods/no-steam-api.cjs", "mods/engine-443-driver-compat.cjs"],
  "bots": {
    "simplebot": "node_modules/@screeps/simplebot/src"
  }
}
```

只写包名会被 `path.resolve` 解析成项目根下的错误路径。`mods/no-steam-api.cjs` 从 `scripts/pserver-mods/no-steam-api.cjs` 复制到私服 `mods/` 目录；它只跳过 Steam Web API 方法拉取，不影响 `screepsmod-auth` 的 token/password 鉴权。`mods/engine-443-driver-compat.cjs` 从 `scripts/pserver-mods/engine-443-driver-compat.cjs` 复制，为 engine 4.4.3 补齐公开 driver 5.3.0 缺失的 `driver.terminalNodes`、`driver.getTerminalGrid`、`getInterRoom()` 第 6 项与 `runtimeData.terminalConnectivity`，并把每 tick 起始的终端连通网格写入 env `terminalGrid`。

### 持久 API token

```bash
node node_modules/@screeps/launcher/bin/screeps.js cli
```

CLI 内执行：

```js
auth.createAuthToken("MichaelBot", "omp-dev");
```

把返回的 token 写入本地 `screeps.json` 的 `pserver.token`。私有服原生 token 只有 60 秒，不要用于自动化。

### tick 速度

```js
system.setTickDuration(100); // 100ms，约 10 tick/s
system.setTickDuration(1000); // 恢复默认
```

`setTickRate` 已弃用。加速只改变下限，脚本实际耗时超过下限时会自动变慢。

### CPU 限制

`stage:sync` 会把目标用户 CPU 设为快照账号的 CPU（当前 20）；也可手动设置：

```js
storage.db.users.update({ username: "MichaelBot" }, { $set: { cpu: 20 } });
```

CLI 的集合方法返回 Promise，读回要用 `.then(print)`：

```js
storage.db.users.findOne({ username: "MichaelBot" }).then(print);
```

输出中应有 `cpu: 20`。CPU 限制只在私有服模拟，不能替代 MMO 的真实 GCL 规则。

### staging 备份

`bun run stage:sync` 停服后自动备份为 `<serverDir>/db.json.bak-pre-stage-<timestamp>` 并打印 `backupFile`；本地恢复时执行 `cp <backupFile> server/db.json`（报告末尾会打印具体命令）后重启本地私服，远端恢复则替换为 `/root/screeps-world-server/db.json`。手工改 staging 参数前另行备份：

```bash
cp server/db.json server/db.json.bak-$(date +%Y%m%d-%H%M%S)   # 本地
# 远端：
ssh root@100.98.76.83
cd /root/screeps-world-server
cp db.json db.json.bak-$(date +%Y%m%d-%H%M%S)
```

同名存在时加序号；备份前先确认没有旧私服进程仍在写库。

### staging 状态注入

命令清单来自 `node node_modules/@screeps/launcher/bin/screeps.js cli` 内 `help()` 与 `help(object)` 的真实输出。顶层只有 `storage`、`map`、`bots`、`strongholds`、`system` 五个对象，外加 `help()` / `print(value)`。

| 对象          | 命令                                                     | 说明                                                                                         |
| ------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `map`         | `map.generateRoom(roomName, [opts])`                     | 生成房间；opts 支持 exits、terrainType、swampType、sources、mineral、controller、keeperLairs |
| `map`         | `map.openRoom(roomName, [timestamp])`                    | 开放房间，可指定未来时间                                                                     |
| `map`         | `map.closeRoom(roomName)`                                | 关闭房间                                                                                     |
| `map`         | `map.removeRoom(roomName)`                               | 删除房间及其所有对象（破坏性）                                                               |
| `map`         | `map.updateRoomImageAssets(roomName)`                    | 更新房间图片资源                                                                             |
| `map`         | `map.updateTerrainData()`                                | 刷新地形缓存                                                                                 |
| `bots`        | `bots.spawn(botAiName, roomName, [opts])`                | 创建 NPC 玩家；opts 支持 username、cpu、gcl、x、y                                            |
| `bots`        | `bots.reload(botAiName)`                                 | 重载指定 bot AI                                                                              |
| `bots`        | `bots.removeUser(username)`                              | 删除 NPC 玩家及其所有对象（破坏性）                                                          |
| `strongholds` | `strongholds.spawn(roomName, [opts])`                    | 生成 NPC Stronghold；opts 支持 templateName、x、y、user、deployTime                          |
| `strongholds` | `strongholds.expand(roomName)`                           | 在邻房生成新的 Invader Core                                                                  |
| `system`      | `system.getTickDuration()`                               | 读取最小 tick duration（毫秒）                                                               |
| `system`      | `system.setTickDuration(ms)`                             | 设置最小 tick duration                                                                       |
| `system`      | `system.pauseSimulation()` / `system.resumeSimulation()` | 暂停 / 恢复模拟                                                                              |
| `system`      | `system.runCronjob(jobName)`                             | 立即运行 cronjob                                                                             |
| `system`      | `system.listCronjobs()`                                  | 列出 backend cronjobs                                                                        |
| `system`      | `system.sendServerMessage(message)`                      | 向所有在线玩家发系统消息                                                                     |
| `system`      | `system.resetAllData()`                                  | 清空世界并重置数据库（破坏性，禁止随手执行）                                                 |

CLI 没有直接的“造玩家 creep / 给能量 / 设 controller level”命令。相关能力需要走 HTTP 路由或直接改数据库：

| 需求                | 可用入口                                                                                                                                                 | 状态                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| 生成 hostile creep  | `POST /api/game/create-invader`（backend 路由，不在 CLI help 中）；参数 `room`、`x`、`y`、`size`(small/big)、`type`(Healer/Ranged/Melee)、可选 `boosted` | 已确认路由存在，未执行                                      |
| 生成 NPC 玩家       | `bots.spawn("simplebot", roomName, {cpu, gcl})`                                                                                                          | 命令存在，但当前 simplebot 路径缺失，实际会失败             |
| 生成 Stronghold     | `strongholds.spawn(roomName, {templateName: "bunker1"})`                                                                                                 | 命令存在；模板 bunker1 到 bunker5                           |
| 给 spawn 能量       | `storage.db["rooms.objects"].update({_id: "<spawn_id>"}, {$set: {energy: 300}})`                                                                         | 推测，未执行；引擎可能在下一 tick 覆盖                      |
| 设 controller level | `storage.db["rooms.objects"].update({room: "W9N9", type: "controller"}, {$set: {level: 8}})`                                                             | 推测，未执行；还需同步 progress / 归属字段，风险高          |
| 直接造玩家 creep    | `storage.db["rooms.objects"].insert({...})`                                                                                                              | 推测，不推荐；缺 body/hits/store 等一致性字段，容易污染房间 |
| 重置房间/世界       | `map.removeRoom(room)` / `system.resetAllData()`                                                                                                         | 命令存在，破坏性，本轮未执行                                |

直接改库时注意：CLI 里 `storage.db.<collection>.find/findOne` 返回 Promise，打印要 `.then(print)`；`update` 返回 `{ modified: 1 }`。

### staging 战场注入（设计）

本节只做设计，**未执行任何注入、重置或建塔操作**。schema 结论来自 2026-12-01 的 CLI 只读查询；读源码确认与推测项分别标注。

#### W9N9 只读 schema 实测

controller（`storage.db["rooms.objects"].find({room:"W9N9",type:"controller"})`）：

| 字段                | 类型 / 当前值                           |
| ------------------- | --------------------------------------- |
| `_id`               | string，`e84207717df82e1`               |
| `room` / `type`     | `"W9N9"` / `"controller"`               |
| `x` / `y`           | number，10 / 7                          |
| `level`             | number，2                               |
| `user`              | string，`a1123272b261687`（MichaelBot） |
| `progress`          | number，19140                           |
| `downgradeTime`     | number，31526                           |
| `safeMode`          | number，20001                           |
| `safeModeAvailable` | number，1                               |
| `meta`              | object（revision/created/updated 等）   |
| `$loki`             | number，1                               |

spawn（W9N9，仅 1 条）：

| 字段                         | 类型 / 当前值             |
| ---------------------------- | ------------------------- |
| `_id`                        | string，`092c3272b2c03f7` |
| `name`                       | string，`Spawn1`          |
| `user`                       | string，MichaelBot id     |
| `x` / `y`                    | number，17 / 40           |
| `hits` / `hitsMax`           | number，5000 / 5000       |
| `spawning`                   | null                      |
| `store`                      | `{ energy: 10 }`          |
| `storeCapacityResource`      | `{ energy: 300 }`         |
| `notifyWhenAttacked` / `off` | boolean，false / false    |
| `meta` / `$loki`             | object / number           |

extension（W9N9，共 5 条，取第 1 条）：

| 字段                         | 类型 / 当前值             |
| ---------------------------- | ------------------------- |
| `_id`                        | string，`ffb60d6d439f4fa` |
| `x` / `y`                    | number，14 / 39           |
| `hits` / `hitsMax`           | number，1000 / 1000       |
| `store`                      | `{ energy: 50 }`          |
| `storeCapacityResource`      | `{ energy: 50 }`          |
| `user`                       | string，MichaelBot id     |
| `notifyWhenAttacked` / `off` | boolean，true / false     |

constructionSite：**W9N9 当前 0 条**。为取得字段结构，只读查询了 W9N1 的 1 条：

| 字段                         | 类型 / 示例          |
| ---------------------------- | -------------------- |
| `_id`                        | string               |
| `type`                       | `"constructionSite"` |
| `structureType`              | `"extension"`        |
| `room`                       | `"W9N1"`             |
| `x` / `y`                    | number，35 / 10      |
| `user`                       | string               |
| `progress` / `progressTotal` | number，1050 / 3000  |
| `meta`                       | object               |

source（W9N9，2 条）：

| `_id`             | 位置     | `energy` / `energyCapacity` |
| ----------------- | -------- | --------------------------- |
| `884707717df4411` | (8, 41)  | 2626 / 3000                 |
| `1f8907717df7113` | (23, 44) | 2944 / 3000                 |

其余 source 字段：`room`、`type`、`x`、`y`、`invaderHarvested`、`nextRegenerationTime`、`meta`、`$loki`。

`rooms.terrain`（W9N9）字段：`room`、`terrain`（2500 字符地形串）、`type`（`"terrain"`）、`_id`、`meta`、`$loki`。

tower schema 从现有 NPC tower 读取（W4N5，user `2`）：`type`、`room`、`x`、`y`、`user`、`hits`（3000）、`hitsMax`（3000）、`store: { energy: 1000 }`、`storeCapacityResource: { energy: 1000 }`、`actionLog: { attack, heal, repair }`、`decayTime`、`strongholdId`、`effects`、`_id`、`meta`。注入玩家 tower 时不要复制 `strongholdId`/`decayTime`，`effects` 可留空（推测）。

#### RCL 3 + 1 tower 最小注入（未执行）

依据：`@screeps/common/lib/constants.js` 中 `CONTROLLER_LEVELS = {1:200, 2:45000, 3:135000, ...}`，`CONTROLLER_DOWNGRADE[3] = 20000`，`TOWER_HITS = 3000`，`TOWER_CAPACITY = 1000`（读源码确认）。

建议流程（全部未执行）：

1. 先再备份一次当前库：`cp db.json db.json.bak-pre-tower-2026-12-01`。
2. CLI 暂停模拟，避免 tick 内竞态：`system.pauseSimulation()`。
3. 把 controller 设为 level 3、progress 0、downgradeTime 为当前时间 + 20000：

```js
storage.env
  .get(storage.env.keys.GAMETIME)
  .then((t) => storage.db["rooms.objects"].update({ _id: "e84207717df82e1" }, { $set: { level: 3, progress: 0, downgradeTime: t + 20000 } }))
  .then(print);
```

4. 插入 tower。坐标示例 `(15, 40)`：只读检查为 plain（terrain 字符 `0`），且当时没有对象；执行前必须重新确认。`_id` 使用当前 `src/main.ts` 硬编码的 `e3891982c47ea10bca1c19f1`，该 ID 当前在库中不存在（已只读确认）。`@screeps/storage/lib/db.js` 的 `genId()` 只在 `_id` 缺失时生成，因此显式 `_id` 可用（读源码确认）。

```js
storage.db["rooms.objects"]
  .insert({
    _id: "e3891982c47ea10bca1c19f1",
    type: "tower",
    room: "W9N9",
    x: 15,
    y: 40,
    user: "a1123272b261687",
    hits: 3000,
    hitsMax: 3000,
    store: { energy: 1000 },
    storeCapacityResource: { energy: 1000 },
    actionLog: { attack: null, heal: null, repair: null },
    notifyWhenAttacked: false,
    off: false,
  })
  .then(print);
```

5. 恢复：`system.resumeSimulation()`。
6. 验证：controller `level=3`、`progress=0`；tower 查询返回 1 条且 `hits=3000`、`store.energy=1000`；`Game.time` 继续前进；bot 的 tower 逻辑能命中该 `_id`。

风险：

- controller `level` 与 `progress` 不一致：只改 level 不重置 progress 会留下旧进度；建议 `level=3, progress=0`。
- `downgradeTime` 过期或未更新：可能立即降级或长期不降级；建议设为当前时间 + `CONTROLLER_DOWNGRADE[3]`。
- tower 缺 `hits`/`hitsMax` 或 `store`/`storeCapacityResource`：引擎读到 0 或异常；必须齐字段。注意 tower 没有顶层 `energy` 字段，能量在 `store.energy`。
- 显式 `_id` 冲突：插入会失败；已确认当前不存在，执行前再查一次。
- 引擎缓存：`room.energyCapacityAvailable` 在 register 阶段汇总结构容量；注入后通常下一 tick 才反映。暂停/恢复可减少半 tick 状态。
- tick 内竞态：不暂停直接写库可能落在 tick 执行中；建议 pause → 改库 → resume。
- 坐标：`(15,40)` 仅基于当前只读快照；若被占用或地形变化，tower 会落在非法位置。
- 直接写库绕过正常建造与 RCL 结构上限，后续正常升级/建造可能与该对象冲突。
- 当前 `src/main.ts` 仍硬编码 tower ID；若另一路改了 ID 或改用房间层，注入 ID 必须同步。

#### 回滚

已有备份 `/root/screeps-world-server/db.json.bak-2026-12-01`（1,280,807 字节，sha256 与备份时源文件一致）。恢复步骤（未执行）：

```bash
ssh root@100.98.76.83
cd /root/screeps-world-server
export NVM_DIR=/root/.nvm; . "$NVM_DIR/nvm.sh"; nvm use
pid=$(pgrep -f "^node node_modules/@screeps/launcher/bin/screeps.js start$" | head -1)
if [ -n "$pid" ]; then pgid=$(ps -o pgid= -p "$pid" | tr -d ' '); kill -TERM -- -"$pgid"; sleep 2; kill -KILL -- -"$pgid" 2>/dev/null || true; fi
cp db.json.bak-2026-12-01 db.json
setsid nohup node node_modules/@screeps/launcher/bin/screeps.js start > start.log 2>&1 < /dev/null &
```

验证点：进程存活；`Game.time` 继续前进；`W9N9` controller 回到 level 2；tower 查询为空；Memory 中 creep 仍存在。注意该备份早于 CPU=20 设置，恢复后 MichaelBot 的 CPU 会回到 100，且会丢失备份之后的代码/世界改动；需要时重新执行 CPU 设置。优先使用注入前的新备份 `db.json.bak-pre-tower-2026-12-01`，它才对应“只回滚 tower 注入”的基线。

#### create-invader 路由

读源码确认：`node_modules/@screeps/backend/lib/game/api/game.js` 第 699 行：

```js
router.post('/create-invader', auth.tokenAuth, jsonResponse((request) => { ... }))
```

- 鉴权：`auth.tokenAuth`，与 `/api/user/*` 相同，使用持久 token 的 `X-Token`（私有服 `screepsmod-auth` 会把 `_token` 查询参数归一化；`X-Username` 可带）。
- 参数：`room`、`x`、`y`、`size`（`small` 或 `big`）、`type`（`Healer`/`Ranged`/`Melee`）、可选 `boosted`。
- 校验：x/y 必须是 0-49 整数（接受数字字符串）；房间名必须合法；房间内 Invader creep（user `2`）不能达到 5 只；不能有其他玩家（非 `2`、非自己）的 creep；controller 必须属于自己或 reservation 属于自己。
- 生成体：`smallMelee` 为 10 个部件（2 tough、5 move、1 ranged_attack、1 work、1 attack），`hits=1000`，`ticksToLive=1500`，`user="2"`，`userSummoned=<调用者 user id>`，写入 `rooms.objects`。
- 生效：路由直接 `db["rooms.objects"].insert(creep)`；按引擎每 tick 读取房间对象的行为，下一 tick 可见（推测，未实测）。x/y 只校验范围，不校验墙/占用，必须自行选空位。

安全调用示例（未执行；坐标 `(15,41)` 是当前只读检查的 plain 空位，执行前再确认）：

```bash
TOKEN=$(bun -e 'console.log((await Bun.file("screeps.json").json()).pserver.token)')
curl -s -X POST http://100.98.76.83:21025/api/game/create-invader \
  -H "Content-Type: application/json" \
  -H "X-Token: $TOKEN" \
  -H "X-Username: MichaelBot" \
  -d '{"room":"W9N9","x":15,"y":41,"size":"small","type":"Melee"}'
```

不要并发多次调用；单只 small Melee 已验证满足路由约束（房间当前无其他玩家 creep，且 Invader 数未超限）。

### CPU 使用历史

私有服取不到可用的 CPU 历史：

- `GET /api/user/stats?interval=60` → `{"error":"invalid params"}`；合法 interval 为 8/180/1440，但路由代码是 TODO，固定返回 `{stats: {}}`
- `GET /api/user/overview` → `{"ok":1,"rooms":["W9N9"],"stats":{},"totals":{},"gametimes":[]}`
- `GET /api/user/memory` → 只有 `creeps`，没有 CPU 字段

替代方案（本轮不改 `src/`）：让 bot 在 `loop` 里采样 `Game.cpu.getUsed()`、bucket 和限制值，写入 `Memory.stats` 的环形缓冲；后续由 e2e 或 CLI 读取。临时看当前值可用 CLI：

```js
storage.db.users.findOne({ username: "MichaelBot" }).then(print);
// 输出含 cpu、lastUsedCpu、cpuAvailable，但只是瞬时值，不是历史
```

### backend.log 已知噪音

- `Couldn't reload bot AI "simplebot": ENOENT ... node_modules/@screeps/simplebot/src`：`mods.json` 的 bots 路径指向未安装的包。修复：安装 `@screeps/simplebot` 并确认路径存在，或删除 `mods.json` 的 `bots` 配置（会失去 `bots.spawn`）。未改配置、未重启。
- `ERR_HTTP_HEADERS_SENT`：可复现地由 `GET /api/game/time` 触发，一次请求一条。`@screeps/backend/lib/game/api/game.js` 里注册了两次 `/time`（约 311 行和 694 行）；第一个 handler 发完响应后，`q-json-response` 调用 `next()` 命中第二个，第二次 `response.json` 抛错，catch 再发一次。e2e 轮询 Game.time 会放大该噪音。修复：删除重复的 `/time` 路由，或让 `q-json-response` 在 `response.headersSent` 时不再发送。风险：改的是 `node_modules`，`npm install` 后会被覆盖，需要补丁文件或安装后重放；未改、未重启。

### 依赖安装

npm 11 默认不执行 install scripts，容易造成“安装成功但原生模块缺失”。Node 26 下还必须满足 `isolated-vm >= 7`、`nan >= 2.27`：

```bash
npm install-scripts ls
npm install-scripts approve --allow-scripts-pin @screeps/driver@5.3.0 isolated-vm@7.0.3
npm rebuild isolated-vm @screeps/driver
(cd node_modules/@screeps/driver && npm run build)
node -e "require('isolated-vm'); require('@screeps/driver'); require('@screeps/engine/dist/terminal-network')"
```

`package.json` 的 `overrides` 必须包含 `isolated-vm: "7.0.3"` 与 `nan: "2.30.0"`；缺少任一会导致 `isolated-vm` 或 `@screeps/driver/native` 编译失败。移除 `screeps` 元包后，`@screeps/driver/build` 不会自动生成，必须手动执行 `npm run build`；`@screeps/pathfinding` 仍是 driver 的运行时依赖。先诊断再重试，不要反复 `npm install` 空转。

## 回归清单

每次改行为，至少走完：

1. `bun run test`
2. `bun run build`
3. `bun run stage:sync -- --ticks 60`（拉公开服 owned rooms 状态与 Memory 覆盖本地 `server/`，部署当前构建并观察快速 tick；远端用 `--dest pserver-remote --ssh root@100.98.76.83 --server-dir /root/screeps-world-server`）
4. `bun run e2e --dest pserver --ticks 60 --room E27S57 --room E28S57`（断言 Memory/角色/能量/身体/creep 稳定）
5. 检查 `server/logs/engine_main.log`、`server/logs/engine_processor*.log`、`server/logs/engine_runner*.log` 无异常；`server/logs/backend.log` 的 `/api/game/time` `ERR_HTTP_HEADERS_SENT` 是已知重复路由噪音
6. 检查：spawn 是否继续出 creep、CPU 是否在限定内、角色数量是否合理、Memory.stats 是否更新
7. 确认无误后要求用户手动执行 `bun run push:default`；自动化不得推送公开服

跨 tick/战斗/扩张行为，先在私服 staging 或 scenario 构造验证，再推 MMO。

道路移动回归用私有服现有的 Screeps 引擎在独立进程结算。场景覆盖对向换位、堵塞解除后回到 road、装货位预留和占位格的地形成本。运行器使用内存中的房间数据，按 tick 打印两只 creep 的坐标。

```bash
bun x esbuild test/scenarios/movement-player.ts --bundle --format=cjs --outfile=.tmp/movement-scenario-player.cjs
ssh root@100.98.76.83 'mkdir -p /root/screeps-world-server/.movement-scenario'
scp test/scenarios/movement.cjs .tmp/movement-scenario-player.cjs root@100.98.76.83:/root/screeps-world-server/.movement-scenario/
ssh root@100.98.76.83 'cd /root/screeps-world-server && export NVM_DIR=/root/.nvm && . "$NVM_DIR/nvm.sh" && nvm use >/dev/null && node .movement-scenario/movement.cjs .movement-scenario/movement-scenario-player.cjs'
```

## E28S57 RCL5 与 E27S57 自治

主房到 RCL5 后衔接 `src/room/rcl5Layout.ts`，先铺墙内道路，再补齐 Extension、换塔、盖 Rampart。墙体调整由玩家操作。西门 `(18,24)` 的旧墙清除后，bot 在该格先铺 Road 再建 Rampart。所有手动步骤及旧路口 `(20,24)` 的封口时机见 `TODO.md`。

西房由本地 Spawn 补齐采矿、运输、建造与升级岗位。两座矿各配一名 `5W1C1M` Harvester（600 能量），换班提前量为 110 tick，现任矿工工作到自然到期。矿驳往返两座矿箱与中央箱 `(25,19)`，先用现役车，常规补员时 900 容量用 `12C6M`，到 1,050 容量用 `14C7M`。没有现役车且中央断供时，按可用能量先补矿驳，有矿可运时不孵化应急采集员。首次运行会清掉旧调度状态，已在西房工作区的增援按本地岗位接手，其余旧跨房班组返母房交还余货并自然退役。西房可用 `Memory.rooms.E27S57.manualLayout = true` 暂停放置新工地。

从私有服安装目录用 Node 26 运行隔离回放。`test/scenarios/logistics.cjs` 接收构建产物、`live-rcl5`、主房快照和房间蓝图。快照包含 `time`、`terrain`、`objects`、`memory` 和 `roomMemory`。`test/scenarios/west-economy.cjs` 接收构建产物、主房与西房地形 JSON 及主房快照，验证矿工换班、矿驳供能、施工和旧班组自然退役。末尾加 `handoff` 验证断供时复用现役 Carrier，加 `emergency-haul` 验证没有可借调车辆时从现有预算补矿驳。

## 私有服链路体检

按顺序真实执行，不要只看进程存活：

```bash
bun run test
bun run build
bun run stage:sync -- --ticks 60
bun run e2e --dest pserver --ticks 60 --room E27S57 --room E28S57
```

`stage:sync` 拉取公开服状态、备份 db、覆盖 staging、部署当前构建并观察快速 tick；`e2e` 会重新 build 并上传，然后等到 `Game.time` 前进指定 tick 再拉取 Memory 与房间对象断言。二者输出 JSON 摘要，优先用它们代替手工 curl。

需要手工排查时：

```bash
# 进程、Node 版本、启动时长
ssh root@100.98.76.83 'export NVM_DIR=/root/.nvm; . "$NVM_DIR/nvm.sh"; nvm use >/dev/null; pgrep -af "@screeps/launcher/bin/screeps.js start"; node -v'

# 引擎日志最后 200 行是否异常
ssh root@100.98.76.83 'tail -n 200 /root/screeps-world-server/logs/engine_main.log | grep -inE "error|exception|uncaught|CPU limit"'

# 当前 tick duration（CLI 只监听 localhost:21026；输出 > 100）
ssh root@100.98.76.83 'cd /root/screeps-world-server && export NVM_DIR=/root/.nvm; . "$NVM_DIR/nvm.sh"; nvm use >/dev/null; { printf "system.getTickDuration()\n"; sleep 2; } | timeout 5 node node_modules/@screeps/launcher/bin/screeps.js cli 2>/dev/null | grep -E "^> [0-9]+" | tail -1'
```

Memory 接口的 `data` 可能是 `gz:<base64>`。手工解码：

```bash
TOKEN=$(bun -e 'console.log((await Bun.file("screeps.json").json()).pserver.token)')
curl -s -H "X-Token: $TOKEN" -H "X-Username: MichaelBot" \
  http://100.98.76.83:21025/api/user/memory \
  | bun -e 'const j = await Bun.stdin.json(); const zlib = await import("node:zlib"); const d = typeof j.data === "string" ? (j.data.startsWith("gz:") ? zlib.gunzipSync(Buffer.from(j.data.slice(3), "base64")).toString() : j.data) : JSON.stringify(j.data); console.log(d)'
```

不要把 token 写进日志、脚本或提交。

## e2e 验收

`bun run e2e` 的流程固定为：build → 上传 `$activeWorld` → 轮询 `Game.time` 直到前进 `--ticks`（默认 30）→ 收集请求房间的 spawn/creep 对象与 Memory → 断言。

```bash
bun run e2e --dest pserver --ticks 60 --room E27S57 --room E28S57
bun run e2e --ticks 100                                  # 不带 --room 时检查全部观察到房间
bun run e2e --ticks 60 --room E28S57 --min-body-cost 800 --min-body-parts 12
```

不要用 `e2e --dest default` 做发布；公开服由用户确认后手动 `push:default`。

断言：

- 上传成功（写入 `screeps.json` 对应目的地的 branch）
- `Game.time` 前进至少 `--ticks`
- `Memory.creeps` 非空，且每个 creep 的 `role` 属于 `Harvester` / `Builder` / `Upgrader` / `Carrier` / `Supplier` / `Worker`
- `Memory.version` 等于当前代码的 `CURRENT_MEMORY_VERSION`
- `Memory.stats` 包含 time、`cpu.used`、rooms；所有 `--room` 都在 `Memory.stats.rooms` 中
- 每个 `--room`：至少一只 Harvester 名称含房名，且带 `sourceId`、`logisticsJob`（`mine-*`）或 `miningSpot.sourceId`
- 每个 `--room`：spawn 能量采样 `max > 0`，若出现 0 需后续恢复，或窗口结束时仍在孵化中（`spawning` 非空）；房间 `energyAvailable > 0` 且容量 > 0，若出现 0 后续必须恢复
- 至少一只 creep 满足 `--min-body-cost`（默认 800）且 `--min-body-parts`（默认 12）
- 观察到 spawn 时 creep 总数不下降；允许死亡→补孵的最多 1 只短暂下降，但窗口内必须恢复到基线
- `--room` 可重复传递多个房间；共享客户端在 `scripts/screeps-api.ts`，兼容公开服 `room-objects` 带 `ok:1` 与私服不带 `ok` 的响应差异

输出：stdout 先打印 JSON 报告，再打印人类可读摘要；build 日志走 stderr。失败时退出码为 1，并带上 API 原始错误。脚本不使用 mock，任何上传或 API 异常都会直接判失败。

轮询间隔用 `--poll-ms`（默认 500）调整；私有服 100ms tick 约 10 tick/s，等待阶段通常 3 到 5 秒，加上 build 和上传总计约 10 秒。

## 发布与回滚

```text
test → build → stage:sync（公开服快照 → 私服 staging） → e2e(pserver) → 观察 → 用户手动 push default（灰度） → 全量
```

- 每次发布保留对应的 `dist/main.cjs` 和 git commit
- 回滚 = 重新上传上一份产物，不依赖平台的历史版本
- MMO 新逻辑用 `Memory.config` 按房间开关，先接管 1 个房
- 不要在同一天同时改经济和防御；出问题无法归因

### 发布候选指纹（2026-12-01）

发布候选来自未提交的工作区；`HEAD` 未变化：

- `HEAD`：`509c920087363a1d535e3b0dfc1e014023d20961`（`509c920 feat: refactor Screeps AI roles and improve harvester logic`）
- `dist/main.cjs` sha256：`48fb55e5e8b9a9a06486d19888eb37f5a53b5f03df5588012a88ebefbbfc78c4`
- `dist/main.cjs` 字节数：`18381`
- `git status --short` 快照：

```text
D  .editorconfig
D  .eslintrc.js
M  .gitignore
A  .gitmodules
D  .prettierrc
M  .vscode/extensions.json
M  .vscode/settings.json
A  AGENTS.md
AM ARCHITECTURE.md
AM DEVELOPMENT.md
M  README.md
AM TODO.md
A  USER-GUIDE.md
A  bun.lock
A  bunfig.toml
A  docs/.gitignore
R  toturial.md -> docs/toturial.md
AM oxfmt.config.ts
A  oxlint.config.ts
MM package.json
D  rollup.config.js
M  screeps.sample.json
AM scripts/push.ts
MM src/main.ts
 M src/role/builder.ts
MM src/role/harvester.ts
 M src/role/upgrader.ts
MM src/types.ts
A  src/utils/body.ts
A  test/body.test.ts
A  test/setup.ts
A  tsconfig.base.json
M  tsconfig.json
M  tsconfig.test.json
A  vitest.config.ts
A  yakumo.yml
?? .tmp-recon/
?? docs/MMO-STATUS.md
?? scripts/e2e.ts
?? scripts/guards.ts
?? scripts/mmo-status.ts
?? src/memory.ts
?? src/room/
?? src/stats.ts
?? test/memory.test.ts
?? test/room-config.test.ts
?? test/room-state.test.ts
?? test/spawn.test.ts
?? test/stats.test.ts
?? test/tower.test.ts
```

`dist/` 不进 git：回滚时需要单独保存这份产物，或按上面的源码状态与 sha256 重建。

## 经济与寻路行为（2026-12-02）

### 取能

- `SPAWN_ENERGY_RESERVE = 300`；不设最小支取量，extension 的零头也取。
- builder/upgrader 的装填阶段必须装满才离开：没有可支取能量时原地等待（`⏳`），不会带着零头去工作或升级；builder 只有在房间完全没有 harvester 补给来源时才使用半载。
- 容器建成后，builder/upgrader 只从 container/storage 取能，ext/spawn 留给产兵；还没有容器时才从 extension 取房间能量高于 300 的盈余。
- tower 永不取能；spawn 默认不取，`allowSpawn` 且空闲、支取后仍保留 300 时才允许。
- 投递顺序：spawn/extension → 低能量 tower → container（优先已有能量最多，fill 相同按离 spawn 距离、再按固定坐标顺序）→ storage → 高 tower 余量；spawn/ext 没满时不会投 container/storage，即使 ext 被折返过滤拒绝也先就地升级/建造，只有 spawn/ext 全满才使用这些缓冲。

### 角色

- builder/upgrader/harvester 满仓（或 withdraw）才进入工作态；进入后用到 0；空 source 且有能量时直接工作。
- 统一判定在 `src/role/energy.ts`：`isWorking(wasWorking, energy, freeCapacity) = energy > 0 && (wasWorking || freeCapacity === 0)`。
- 采集位交换：`harvestAtSpot` 在 source 旁发现相邻的满仓 harvester 且自己比它更靠近 spawn 时，朝它的矿位走一格完成同 tick 交换；只交换 range 1 且目标仍是 source 矿位的格，移动失败则照常采集。
- 所有对 source/controller/结构/工地的 `moveTo` 显式带 `range: 1`。

### 寻路

- PathFinder goal 使用 `{ pos, range: 1 }`，避免把不可站立的目标格当终点。
- `PathResult.incomplete` 不铺路、不进建造禁区。
- `findBlockingStructures` 把 constructedWall 等非己方结构纳入 255 代价；`countSourceCapacity` 排除 blocking structure。
- `pickSource` 先保证每个可用 source 至少一人，再按 `cost * (assigned + 1)` 分配。

### CPU 缓存

- `src/room/build.ts` 的 `planSignature` 由 blocking structure 的 `type@x,y` 排序、己方结构 id 排序、工地 id 排序、spawn id、RCL 目标数量组成。
- 输入未变且上次无产出时，跳过地形快照/PathFinder/选址。
- 签名包含身份而非数量：工地/结构数量相同但换位置会重算。

### 发布顺序

本地单测/构建 → `bun run stage:sync`（公开服地图/对象/Memory 覆盖私服 staging）→ `bun run e2e --dest pserver ...` → 观察日志 → 用户手动 `bun run push:default` → MMO 灰度。自动化不得推送公开服；不要提交 `screeps.json`。

## 经验教训

### 1. npm 11 的 allowScripts

`npm install` 显示成功，但 `isolated-vm` / `@screeps/driver` 原生模块没有编译，screeps 重启时才暴露。Node 26 还需 `isolated-vm@7.0.3` 与 `nan@2.30.0`。以后安装依赖先看 `npm install-scripts ls` 和 `npm ls isolated-vm nan`，不要只看进程和 CPU。

### 2. Node 26 的运行时依赖

官方服务器已升级到 Node.js v26；私有服 `.nvmrc` 写 `26`，通过 package.json `overrides` 固定 `isolated-vm@7.0.3`、`nan@2.30.0`，并重建 `screeps`、`isolated-vm`、`@screeps/driver`。Steam API 不可达时使用 `mods/no-steam-api.cjs` 跳过 Steam 初始化，token/password 鉴权不受影响。

### 3. 私有服 token 不是长期凭证

原生 `authlib.genToken` 生成的是 60 秒会话 token。自动化必须用 `screepsmod-auth` 的持久 token，否则每次重启/闲置都要重新生成。

### 4. mods.json 用路径

Screeps 的 mod loader 对每一项做 `path.resolve`，包名不会去 `node_modules` 里找。

### 5. `$activeWorld` 的语义

API 中 `$` 前缀的分支名映射到 `activeWorld: true` 的代码记录。`push-pserver` 的 `branch: "$activeWorld"` 就是覆盖当前激活代码。

### 6. tick API

`system.setTickDuration(ms)` 是当前可用接口，`setTickRate` 已弃用。实测 100ms 对应约 10 tick/s。

### 7. 私有服与 MMO 的差异

私有服 4.4.3（engine 4.4.3 / common 2.17.0）已支持 `terminalNode`、终端节点修复/重生与终端连通网格（`driver` 缺失接口由 `mods/engine-443-driver-compat.cjs` 补齐），并包含 `pvpDamage` 等更新；市场、power、shard、portal、nuke 和真实入侵者仍不模拟，CPU/tick 可任意改。`Game.creeps` 是否包含孵化中 creep 仍与 MMO 不同。完整对比与地图导入限制见 [docs/ENGINE-COMPARISON.md](docs/ENGINE-COMPARISON.md)。

### 8. 先诊断再重试

本次多个 `npm install` 并行、重复编译，原因是没先看 install scripts 状态。后续排查顺序：版本 → 安装脚本 → 原生模块 → 服务日志 → 代码。
