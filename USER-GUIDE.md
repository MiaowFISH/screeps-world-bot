# USER-GUIDE.md

面向使用这个 bot 的人，不要求读源码。

## 这个 bot 现在能做什么

当前是最小可用版本：采集、建造、升级、单塔防御、自动补 creep。它还不是完整的持久世界 bot，没有多房间扩张、情报和成体系战斗。

## 第一次使用

1. 安装 Bun。
2. 安装依赖：

```bash
bun install
```

3. 复制配置模板并填写：

```bash
cp screeps.sample.json screeps.json
```

`screeps.json` 里每个 key 是一个上传目标，至少配置：

- `default`：公开世界，填 token 和分支
- `pserver`：本地私有服，默认 `http://127.0.0.1:21025`，token 与用户名在 `server/.local-auth.json`
- `pserver-remote`：可选远端私有服 `100.98.76.83:21025`

未特别说明环境时，房间和线上状态默认指 `default` 公开世界。私有服操作需明确指定 `pserver`。

`screeps.json` 不要提交到 git。

4. 验证：

```bash
bun run test
bun run build
```

## 日常部署

```bash
# 私有开发服
bun run push-pserver

# 发布前在私服用公开服状态验证（覆盖私服 staging 房间并保留 Memory）
bun run stage:sync -- --ticks 60
bun run e2e --dest pserver --ticks 60 --room E27S57 --room E28S57

# 确认无误后由用户手动推送公开世界
bun run push-default
```

每次上传会覆盖目标分支的 `main` 模块。公开世界的代码在下一个 tick 生效，回滚方式是重新上传上一份 `dist/main.cjs`。`stage:sync` 会把私服旧世界备份为 `db.json.bak-pre-stage-<timestamp>`，并说明如何用备份恢复。

## 看运行状态

- 私有服 Memory：

```bash
curl -H "X-Token: <token>" http://127.0.0.1:21025/api/user/memory
```

返回的 `data` 是 `gz:` 前缀的 base64 gzip，解压后可读。

- 本地私有服日志在 `server/logs/`；远端私服日志在 `/root/screeps-world-server/logs/`。
- MMO 用游戏内控制台或 Memory 查看。

## 手动控制 Creep

`Memory.creeps` 中每只 Creep 都可以设置 `controlMode`。设为 `"manual"` 后，bot 会跳过该单位的角色逻辑、孤儿迁房和物流岗位改派，也不会把它计入自动岗位需求。自动系统可能会为仍有缺口的岗位补充其他 Creep。

该行为需要运行已包含手动控制支持的 bot 版本。只修改 Memory 不会改变尚未更新的代码行为。

在 Screeps 游戏内控制台输入以下表达式，将指定单位切换到手动控制：

```js
Memory.creeps["Builder_E27S57_84845382"].controlMode = "manual";
```

读取该单位的 Memory：

```js
Memory.creeps["Builder_E27S57_84845382"];
```

手动控制后，可以直接调用 Screeps 的 `Creep` API。例如让单位走到 E27S57 的坐标 `(25, 20)`：

```js
Game.creeps["Builder_E27S57_84845382"].moveTo(new RoomPosition(25, 20, "E27S57"));
```

控制台表达式每次只提交一次指令。需要持续移动或重复执行采集、建造等动作时，应按 tick 重复提交相应 API 调用。

### 控制台表达式与 bot 脚本

两种方式运行在同一个 Screeps 游戏环境中，都能访问 `Game`、`Memory` 和 Screeps API。主要区别是执行频率和保存位置：bot 的 `loop` 脚本每个 tick 自动运行，控制台表达式只运行一次；`Memory` 会跨 tick 保存，普通 JavaScript 变量不会。

一个 tick 内先运行 bot 脚本，再运行控制台表达式。控制台表达式相当于追加在 bot 脚本末尾执行，因此同 tick 中的 API 指令可能与 bot 已提交的指令冲突。把单位切换为手动控制后，等待下一个 tick 再发手动动作，bot 就会先跳过该单位的自动逻辑。

用控制台适合查看状态、修改 Memory 和临时下达动作。例如先设置 `controlMode`，等下一个 tick 后再执行 `moveTo`。通过 HTTP API 发送的 `expression` 也属于这类单次控制台表达式。

持续或重复的行为应写入 bot 脚本，例如修改 `src/role/` 下对应角色的 `run(creep)` 逻辑。主循环会在每个 tick 调用角色逻辑，跨 tick 需要保留的数据写入 `creep.memory`。手动控制检查由主循环统一执行：

```ts
if (creep.spawning || creep.memory.controlMode === "manual") continue;
getRoleRunner(creep.memory.role)?.(creep, state);
```

因此，给自动角色增加行为时，修改对应的 `run(creep, state)`；临时接管单只 Creep 时，设置 `controlMode` 并从控制台提交动作。改过 bot 脚本后，运行 `bun run build`，再按部署流程上传，新的角色行为会从后续 tick 开始执行。

恢复自动控制时删除字段：

```js
delete Memory.creeps["Builder_E27S57_84845382"].controlMode;
```

也可以通过 Screeps HTTP API 提交控制台表达式。公开服请求示例：

```bash
curl -X POST "https://screeps.com/api/user/console" \
  -H "X-Token: $SCREEPS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"expression":"Memory.creeps[\"Builder_E27S57_84845382\"].controlMode = \"manual\"","shard":"shard3"}'
```

`X-Token` 使用账号的 API token。请求体中的 `expression` 是游戏内控制台执行的 JavaScript，`shard` 指定目标 shard。响应中的 `insertedCount` 表示表达式已进入执行队列，不表示代码已经执行。表达式会在游戏 tick 中运行，可通过游戏内控制台读取 `Memory.creeps`，或用 `GET /api/user/memory?shard=shard3` 检查 Memory 更新。Memory 接口的 `data` 可能是 `gz:` 前缀的 gzip 数据。

## 私有服管理（管理员）

### 本地私有服（默认）

完整环境位于仓库 `server/` 目录，`screeps.json` 的 `pserver` 指向 `http://127.0.0.1:21025`，运行参数为 Node 26（当前 v26.15.0）、100ms tick、MichaelBot CPU 20；本地 token、用户名和密码在 `server/.local-auth.json`。

启动：

```bash
cd server
node node_modules/@screeps/launcher/bin/screeps.js start
```

`bun run stage:sync` 会自动完成停服、备份、应用快照和重启，日常无需手动启停。启动日志在 `server/start.log`，各进程日志在 `server/logs/`。

### 远端私有服（pserver-remote，可选）

SSH：

```bash
ssh root@100.98.76.83
```

目录：

```bash
cd /root/screeps-world-server
```

服务器使用 Node 26 LTS：

```bash
export NVM_DIR=/root/.nvm
. "$NVM_DIR/nvm.sh"
nvm use   # 读取 .nvmrc: 26（当前 v26.13.1）
```

启动 / 重启（找父进程组后整组结束，再重新启动）：

```bash
pid=$(pgrep -f "^node node_modules/@screeps/launcher/bin/screeps.js start$" | head -1)
if [ -n "$pid" ]; then pgid=$(ps -o pgid= -p "$pid" | tr -d ' '); kill -TERM -- -"$pgid"; sleep 2; kill -KILL -- -"$pgid" 2>/dev/null || true; fi
cd /root/screeps-world-server
export NVM_DIR=/root/.nvm && . "$NVM_DIR/nvm.sh" && nvm use >/dev/null
(setsid nohup node node_modules/@screeps/launcher/bin/screeps.js start > start.log 2>&1 < /dev/null &)
```

调整 tick 速度：

```bash
node node_modules/@screeps/launcher/bin/screeps.js cli
# CLI 内：
system.setTickDuration(100)   # 100ms，约 10 tick/s
```

恢复默认：

```js
system.setTickDuration(1000);
```

创建持久 API token：

```js
auth.createAuthToken("MichaelBot", "omp-dev");
```

把返回的 token 写入本地 `screeps.json` 的对应目标（本地为 `pserver.token`，远端为 `pserver-remote.token`）。

## 常见问题

**上传返回 401 / unauthorized**

token 失效。私有服原生 token 只有 60 秒；确认使用的是 `auth.createAuthToken` 生成的持久 token，并且请求带 `X-Token`。

**服务器重启后 bot 不跑**

先看本地 `server/start.log` 和 `server/logs/backend.log`（远端对应 `/root/screeps-world-server/start.log` 与 `logs/backend.log`）。常见原因是 Node 版本不是 26，或 Node 26 下 `isolated-vm`/`nan` 覆盖未生效、`@screeps/driver` 原生模块未重建、driver runtime（`build/runtime.bundle.js` 与 `runtime.snapshot.bin`）未手动构建，或 `mods/engine-443-driver-compat.cjs` 未放入 `mods.json`。

**npm install 很慢但没报错**

npm 11 会跳过 install scripts。运行：

```bash
npm install-scripts ls
npm install-scripts approve --allow-scripts-pin @screeps/driver@5.3.0 isolated-vm@7.0.3
npm rebuild isolated-vm @screeps/driver
(cd node_modules/@screeps/driver && npm run build)
```

Node 26 需要 `isolated-vm@7.0.3` 与 `nan@2.30.0`（package.json `overrides`）；私有服逐包安装 `@screeps/engine@4.4.3` 等 `@screeps/*` 包，不使用 `screeps` 元包。

**spawn 一直不出 creep**

检查 Memory 中的角色数量、spawn 是否处于 `spawning`，以及 creep body 是否超过当前 `energyCapacityAvailable`。

## 注意

- 不要在公开世界直接测试未经验证的逻辑。
- 不要在仓库里提交 token、密码、SSH 私钥。
- 世界重置前先备份 `db.json`。
