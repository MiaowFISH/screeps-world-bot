# DEVELOPMENT.md

## 环境

- 本地：Bun，Node 24 LTS
- 私有服：Node 24 LTS（`lts/krypton`），Screeps `4.3.3`
- 公开世界：由 `screeps.com` 托管

服务器 `.nvmrc` 必须是 `lts/krypton`。`lts/*` 会漂移到 Node 26，screeps 的 `isolated-vm` 原生模块不可用。

## 命令

```bash
bun install
bun run build
bun run test
bun run lint
bun run format:check
bun run push-pserver
bun run push-default
bun run e2e
```

`bun run build` 先由 `yakumo-tsc` 做类型检查，再由 `yakumo-esbuild` 打包。产物是 `dist/main.cjs`。

## 私有服运维

SSH：

```bash
ssh root@100.98.76.83
cd /root/screeps-world-server
```

### Node 版本

```bash
export NVM_DIR=/root/.nvm
. "$NVM_DIR/nvm.sh"
nvm use   # .nvmrc -> lts/krypton
node -v   # v24.x
```

### 启动与重启

```bash
pkill -f "node_modules/.bin/screeps start"
setsid nohup node node_modules/.bin/screeps start > start.log 2>&1 < /dev/null &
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
  "mods": ["node_modules/screepsmod-auth", "node_modules/screepsmod-admin-utils"],
  "bots": {
    "simplebot": "node_modules/@screeps/simplebot/src"
  }
}
```

只写包名会被 `path.resolve` 解析成项目根下的错误路径。

### 持久 API token

```bash
node node_modules/.bin/screeps cli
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

staging 把 `MichaelBot` 调到接近新号：

```js
storage.db.users.update({ username: "MichaelBot" }, { $set: { cpu: 20 } });
```

CLI 的集合方法返回 Promise，读回要用 `.then(print)`：

```js
storage.db.users.findOne({ username: "MichaelBot" }).then(print);
```

输出中应有 `cpu: 20`。2026-12-01 已实测设为 20 并读回。验证完再调回 100。CPU 限制只在私有服模拟，不能替代 MMO 的真实 GCL 规则。

### staging 备份

改 staging 参数前先备份数据库，不做世界重置：

```bash
ssh root@100.98.76.83
cd /root/screeps-world-server
cp db.json db.json.bak-2026-12-01
```

同名存在时加序号（`db.json.bak-2026-12-01.1` 等）。2026-12-01 实测备份：`/root/screeps-world-server/db.json.bak-2026-12-01`，1,280,807 字节，sha256 与源 `db.json` 一致。

### staging 状态注入

命令清单来自 `node node_modules/.bin/screeps cli` 内 `help()` 与 `help(object)` 的真实输出。顶层只有 `storage`、`map`、`bots`、`strongholds`、`system` 五个对象，外加 `help()` / `print(value)`。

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
pkill -f "node_modules/.bin/screeps start"
cp db.json.bak-2026-12-01 db.json
setsid nohup node node_modules/.bin/screeps start > start.log 2>&1 < /dev/null &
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

npm 11 默认不执行 install scripts，容易造成“安装成功但原生模块缺失”：

```bash
npm install-scripts ls
npm install-scripts approve isolated-vm @screeps/driver screeps
npm rebuild isolated-vm
node -e "require('isolated-vm')"
```

先诊断再重试，不要反复 `npm install` 空转。

## 回归清单

每次改行为，至少走完：

1. `bun run test`
2. `bun run build`
3. `bun run push-pserver`
4. 等 20 到 60 tick，拉 Memory：

```bash
curl -H "X-Token: <token>" http://100.98.76.83:21025/api/user/memory
```

5. 检查：spawn 是否继续出 creep、energy 是否归零、角色数量是否合理、loop 是否抛错
6. 检查 CPU：私有服把用户 CPU 设成 20 模拟新号，看是否超限

跨 tick/战斗/扩张行为，先在私有服构造 scenario，再推 MMO。

道路移动回归用私有服现有的 Screeps 引擎在独立进程结算。场景覆盖对向换位、堵塞解除后回到 road、装货位预留和占位格的地形成本。运行器使用内存中的房间数据，按 tick 打印两只 creep 的坐标。

```bash
bun x esbuild test/scenarios/movement-player.ts --bundle --format=cjs --outfile=.tmp/movement-scenario-player.cjs
ssh root@100.98.76.83 'mkdir -p /root/screeps-world-server/.movement-scenario'
scp test/scenarios/movement.cjs .tmp/movement-scenario-player.cjs root@100.98.76.83:/root/screeps-world-server/.movement-scenario/
ssh root@100.98.76.83 'cd /root/screeps-world-server && export NVM_DIR=/root/.nvm && . "$NVM_DIR/nvm.sh" && nvm use >/dev/null && node .movement-scenario/movement.cjs .movement-scenario/movement-scenario-player.cjs'
```

## E27S57 西房扩建

部署后，在 `shard3` 的控制台执行 `Memory.rooms.E28S57.westExpansion = true` 启动西房开拓。母房增援路仍在施工时先完成该路段。Scout 提供西房视野，GCL 有空位且控制器可占领时再派 Claimer。占领后母房为两座矿各派一名空载 Worker，由它们就地采矿供能。Worker 目标身体是 `5W/2C/13M`，空载沼泽 2 tick 走一格；预算不足时减少 WORK，MOVE 按同一目标重算。

西房取得控制权后按 `src/room/westLayout.ts` 中的建筑和物流坐标施工。两个矿箱并行开工，本地 Worker 继续建设中央箱；母房班组负责入口、东西矿路和控制器通道，全部通道齐备后继续建设 Spawn。Worker 满仓开始一轮施工，用空后回矿；母房通道任务期间跳过专用 road 工地。矿箱建成后若暂时没有本地工地，Worker 会把剩余能量卸进各自矿箱并继续采矿。旧 Builder 转为 Worker，旧跨房 Carrier 返回母房交还余货并自然退役。中央驳首次为西房 Spawn 或 Extension 送能后，母房停止补本地 Worker，通道班组仍会完成尚缺的通道。删除 `Memory.rooms.E28S57.westExpansion` 可撤回开拓队，退役 Creep 在路外待命直到自然到期；西房的本地施工可通过其 `manualLayout` 暂停。

母房通道班组依次建设东北入口 23 格、西矿 17 格、东矿主路 14 格、控制器支线 13 格，共 67 格。后续 44 格包括东矿尾部两格和生产区连接格 `(25,26)`，均来自现有蓝图。入口为 `(48,7) → (38,7) → (26,19)`，造价 28,500 能量。班组沿用 `entrance-builder` / `entrance-carrier`，Builder 身体 `8W2C8M`，Carrier `13C13M`；已有成员直接续建，不存在时重新派工。入口按进度 0% / 5% / 10% / 20% 补至 3 / 5 / 7 / 8 辆，后续按全部通道累计进度补员，上限 8 辆。`src/room/westRoads.ts` 从已建 road 推导分段，已有工地继续使用；换段保留供能状态。施工期间 `westEntrance=true`，只规划当前分段，本地 Worker 跳过专用 road；全部建成后清标记，班组返回母房交还余货并等待自然到期。撤销 `westExpansion` 同样会清理施工和供能标记。

Carrier 每轮在 Storage 补满再放行，按单车卸货所需时间错峰：650 载重、8 WORK 建造时为 `ceil(650 / 40) = 17 tick`。供能车持续服务到空仓，随后下一辆接班；同时到场时优先用邻近且已有消耗的车辆，避免多车分摊卸货后一起返程。其他车辆沿当前分支排队，空车沿路返回；后续路段 Builder 站在道路旁的 range 3 施工位，转场时挡在供能车前的候车通过换位让行。母房装货等待避开道路和 Storage 邻格。母房 `westEntranceSupply` 记录供能车和下一次放行时间，任务结束或撤销扩建时自动清理。

控制器临时保级使用 `Keeper` 角色，避免在正式 upgrader 上线前把资源投进完整升级链路。默认身体 `1W2C2M`（300 能量），低能量退化 `1W1C1M`（200 能量）；`upgradeController` 每次成功动作固定恢复约 100 tick，与 WORK 数无关，所以 1 WORK 已足够，保级平均只需 `0.01 energy/tick`。RCL1 满窗口 20,000 tick，计时降到 10,000 tick（半窗口）时触发；keeper 从东矿 `(39,26)` 采能，走到控制器 range 3 的专用站位 `(17,36)` 升级。无道路路径成本 74，`1W2C2M` 空载去矿 48 tick、满载回控制器 122 tick、采满 50 tick、升级 100 tick，一轮约 320 tick；100 能量可把半窗口补回接近满窗口。没有 upgrader 时由本地 Spawn 或母房增援派 keeper；upgrader 在线后停止升级并自然退役，不再派新 keeper。

私有服独立回放的入口是 `test/scenarios/west-expansion.cjs`。从私有服安装目录用 Node 24 执行，依次传入构建产物、`E28S57` 与 `E27S57` 地形 JSON、西房蓝图、MMO `E28S57` 的 `room-objects` 快照 JSON、场景名。`opening` / `handoff` / `mine-boxes` / `keeper` 验证开荒、交接、矿箱卸货回采和控制器保级；`entrance` / `entrance-supply` 验证入口施工与单线补给。`roads`（同 `mine-roads`）/ `roads-dispatch` / `roads-cancel` 分别验证已有班组续建、重新派工和中途撤销，场景名后再传道路分段 JSON。上传时将 `west-entrance-supply.cjs`、`west-roads.cjs` 与主运行器放在同一目录。分段数据通过 `bun test/scenarios/export-west-roads.ts > .tmp/west-road-works.json` 导出，避免在测试里重复维护蓝图。运行器逐 tick 断言没有自毁或 Spawn 回收意图；道路场景还验证单车供能、分段完成顺序、标记清理和自然到期。

## 私有服链路体检

按顺序真实执行，不要只看进程存活：

```bash
bun run test
bun run build
bun run push-pserver
bun run e2e
```

`bun run e2e` 会重新 build 并上传，然后等到 `Game.time` 前进 30 tick，再拉取 Memory 断言。它同时检查私有服链路和运行时状态，优先用它代替手工 curl。

需要手工排查时：

```bash
# 进程、Node 版本、启动时长
ssh root@100.98.76.83 'export NVM_DIR=/root/.nvm; . "$NVM_DIR/nvm.sh"; nvm use >/dev/null; pgrep -af "screeps start"; node -v'

# 引擎日志最后 200 行是否异常
ssh root@100.98.76.83 'tail -n 200 /root/screeps-world-server/logs/engine_main.log | grep -inE "error|exception|uncaught|CPU limit"'

# 当前 tick duration（CLI 只监听 localhost:21026；输出 > 100）
ssh root@100.98.76.83 'cd /root/screeps-world-server && export NVM_DIR=/root/.nvm; . "$NVM_DIR/nvm.sh"; nvm use >/dev/null; { printf "system.getTickDuration()\n"; sleep 2; } | timeout 5 node node_modules/.bin/screeps cli 2>/dev/null | grep -E "^> [0-9]+" | tail -1'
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

`bun run e2e` 的流程固定为：build → 上传 `$activeWorld` → 轮询 `Game.time` 直到前进 `--ticks`（默认 30）→ 拉取 Memory → 断言。

```bash
bun run e2e                      # pserver，30 tick
bun run e2e --ticks 100          # 观察更长窗口
bun run e2e --ticks 200 --room W10N11  # 新房间自举：额外断言 version/stats/harvester/spawn 能量
bun run e2e --dest default       # 结构上支持，本轮不要向 MMO 上传
```

断言：

- 上传成功（写入 `screeps.json` 对应目的地的 branch）
- `Game.time` 前进至少 `--ticks`
- `Memory.creeps` 非空
- 每个 creep 的 `role` 属于 `Harvester` / `Builder` / `Upgrader` / `Carrier`
- 如果观察房间内存在 spawn，窗口内 creep 总数不下降
- `Memory.version` 等于当前代码的 `CURRENT_MEMORY_VERSION`
- 指定 `--room` 时额外断言：`Memory.stats` 包含该房、该房至少一个 `Harvester` 命名含房名且 `sourceId` 非空、spawn 能量采样非零且归零后能恢复

输出：stdout 先打印 JSON 报告，再打印人类可读摘要；build 日志走 stderr。失败时退出码为 1，并带上 API 原始错误。脚本不使用 mock，任何上传或 API 异常都会直接判失败。

轮询间隔用 `--poll-ms`（默认 500）调整；私有服 100ms tick 约 10 tick/s，等待阶段通常 3 到 5 秒，加上 build 和上传总计约 10 秒。

## 发布与回滚

```text
build → test → push pserver → 观察 → push default（灰度） → 全量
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

私有服 e2e 跑 200 tick → MMO 灰度；不要提交 `screeps.json`。

## 经验教训

### 1. npm 11 的 allowScripts

`npm install` 显示成功，但 `isolated-vm` 没有编译，screeps 重启时才暴露。以后安装依赖先看 `npm install-scripts ls`，不要只看进程和 CPU。

### 2. nvm 别名会漂移

`lts/*` 指向当前最新 LTS（Node 26），不是项目需要的 Node 24。`.nvmrc` 写死 `lts/krypton`。

### 3. 私有服 token 不是长期凭证

原生 `authlib.genToken` 生成的是 60 秒会话 token。自动化必须用 `screepsmod-auth` 的持久 token，否则每次重启/闲置都要重新生成。

### 4. mods.json 用路径

Screeps 的 mod loader 对每一项做 `path.resolve`，包名不会去 `node_modules` 里找。

### 5. `$activeWorld` 的语义

API 中 `$` 前缀的分支名映射到 `activeWorld: true` 的代码记录。`push-pserver` 的 `branch: "$activeWorld"` 就是覆盖当前激活代码。

### 6. tick API

`system.setTickDuration(ms)` 是当前可用接口，`setTickRate` 已弃用。实测 100ms 对应约 10 tick/s。

### 7. 私有服与 MMO 的差异

私有服没有市场、power、shard、portal、nuke 和真实入侵者；CPU 可以随意改。涉及这些的功能必须在 MMO 或 PTR 验证，不能拿私有服结果当生产结论。

### 8. 先诊断再重试

本次多个 `npm install` 并行、重复编译，原因是没先看 install scripts 状态。后续排查顺序：版本 → 安装脚本 → 原生模块 → 服务日志 → 代码。
