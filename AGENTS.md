# AGENTS.md

进入本项目先读这里，再按需读 [ARCHITECTURE.md](ARCHITECTURE.md)、[DEVELOPMENT.md](DEVELOPMENT.md)、[TODO.md](TODO.md)、[USER-GUIDE.md](USER-GUIDE.md)。本文件只写项目特定信息，通用编码规则以仓库外的全局约定为准。

## 项目是什么

Screeps 持久世界 bot。TypeScript 源码在 `src/`，由 yakumo + esbuild 打包为 CommonJS 单文件 `dist/main.cjs`，导出 `loop`。

- 私有开发服（默认验证目标）：本地 `server/`，地址 `http://127.0.0.1:21025`，配置在 `screeps.json` 的 `pserver`（与 `server/.local-auth.json` 对应）；远端旧服保留为 `pserver-remote`：`100.98.76.83:21025`，SSH `root@100.98.76.83`，部署目录 `/root/screeps-world-server`
- 公开世界：`screeps.com`
- 未特别说明时，房间、活动数据和线上行为默认指公开世界 MMO（`screeps.com`）；私有服需明确说明。
- 本地包管理：Bun；私有服运行时：Node 26 LTS（`.nvmrc` = `26`，本地当前 v26.15.0，远端 v26.13.1）

## 快速命令

| 命令                   | 作用                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `bun run build`        | 类型检查 + 打包到 `dist/main.cjs`                                                                                     |
| `bun run test`         | Vitest 单测                                                                                                           |
| `bun run lint`         | oxlint                                                                                                                |
| `bun run format:check` | oxfmt 检查                                                                                                            |
| `bun run push-pserver` | 构建并上传到私有服 `$activeWorld`                                                                                     |
| `bun run stage:sync`   | 拉取公开服房间状态与 Memory 覆盖本地 `server/` staging（`--dest pserver-remote` 可选远端），部署当前构建、观察快 tick |
| `bun run e2e`          | 构建上传私有服并轮询断言 Memory/能量/身体状态（可重复 `--room`）                                                      |
| `bun run push-default` | 构建并上传到公开世界 `default`（确认 staging 后由用户手动执行）                                                       |

## 目录职责

- `src/main.ts`：唯一入口，只做 tick 编排、内存清理、spawn 决策、role 分发
- `src/role/<role>.ts`：角色行为，导出 `run(creep)`
- `src/utils/body.ts`：身体部件计算
- `src/types.ts`：`CreepMemory` 等运行时契约
- `scripts/push.ts`：上传脚本，读取 `screeps.json`
- `test/`：Vitest 单测
- `dist/`：构建产物，不手改

## 运行时约束

- 代码运行在 Screeps 引擎，不是 Node：没有文件系统、没有 `process`、没有 `require` 动态加载。
- 全局 `_` 是 lodash 3.10.1，不要按 lodash 4 的 API 写。
- 每个 tick 都会执行 `loop`；一个未捕获异常会让该 tick 剩余逻辑全部跳过。
- CPU 与 Memory 都是稀缺资源；避免每 tick 重复 `room.find`、全量遍历 `Game.creeps`。
- 公开 MMO 的 `Game.creeps` 不包含正在孵化中的 creep；私有服 4.4.3 会把孵化中的 creep 放进 `Game.creeps`。`Game.spawns` 名称全局唯一，不可假设为 `Spawn1`。

## 代码约定

- 新行为先有验证：纯逻辑写 Vitest；跨 tick 行为在私有服跑 scenario。
- 扩展任何房间时，优先打通交通，再建设中央容器、Spawn 和后续设施。矿点 Worker 从各自矿点向中央铺路；矿路联通后固定采矿，由独立 Carrier 运输，中央容器交给母房 Builder 在道路完成后建设。
- 推送公开服前先用 `bun run stage:sync` 拉取公开服对应房间的地图与 Memory 到本地私有服 `server/`，跑 `bun run e2e --dest pserver --ticks 60 --room <room>...` 验证并观察；确认无误后要求用户手动执行 `bun run push:default`，自动化不得直接推送公开服。
- Memory 字段先改 `src/types.ts`，再加逻辑。
- 新增 role 时同时处理：body、spawn 配额、role 分发、Memory 字段。
- 迁移或上线新计划时，先按岗位盘点在役 Creep；优先让合适的现役人员借调或接班，保留未交接的关键岗位，仍有缺口才孵化。
- Creep 退役后交还余货、避开道路待命，等待自然到期；永远不得调用 `Creep.suicide()`、`StructureSpawn.recycleCreep()` 或以其他方式主动销毁 Creep。
- 失败就地暴露；不要用 catch 掩盖错误。若确实需要故障隔离，必须记录完整错误并只在一个明确的边界处理。
- 不要提交 `screeps.json`，里面有 token。

## 环境陷阱

- 私有服使用 Node 26（`.nvmrc` = `26`），直接逐包安装 `@screeps/engine@4.4.3`、`@screeps/common@2.17.0`、`@screeps/backend@3.3.3`、`@screeps/driver@5.3.0`、`@screeps/launcher@4.2.1`、`@screeps/storage@5.1.4`、`@screeps/pathfinding@0.4.17`，不使用 `screeps` 元包；启动命令是 `node node_modules/@screeps/launcher/bin/screeps.js start`。Node 26 需要 `isolated-vm@7.0.3` 与 `nan@2.30.0`，私有服 `package.json` 通过 `overrides` 固定。
- 去掉 `screeps` 元包后没有 postinstall 自动构建 driver runtime：安装后在 `node_modules/@screeps/driver` 执行 `npm run build` 生成 `build/runtime.bundle.js` 和 `runtime.snapshot.bin`；`@screeps/pathfinding` 是 driver 的 `mapgrid.js` 运行时依赖，不能省。
- npm 11 默认阻止 install scripts。安装或升级依赖后先跑 `npm install-scripts ls`，确认 `isolated-vm`/`@screeps/driver` 没有被跳过；需要时 `npm install-scripts approve --allow-scripts-pin <pkg>` 再 `npm rebuild`。
- 私有服 `mods.json` 写 `node_modules/screepsmod-auth` 这类路径，不能只写包名；`mods/no-steam-api.cjs` 用于在 Steam 网络不可达时跳过 Steam API 初始化（token/password 鉴权仍由 `screepsmod-auth` 提供）；`mods/engine-443-driver-compat.cjs` 为 engine 4.4.3 补齐公开 driver 5.3.0 缺失的 terminalNode 接口（详见 `docs/ENGINE-COMPARISON.md`）。
- 本地私有服完整目录在 `server/`（依赖、mods、`.screepsrc`、初始世界、`start.log` 与 `db.json` 均在内部），`screeps.json` 的 `pserver` 指向本地，远端旧配置保留为 `pserver-remote`；`stage:sync` 在目标主机为回环地址或传入 `--local` 时直接操作本地 `server/`，传入 `--ssh` 或非回环主机时走远端 SSH。
- 私有服 staging 用 LokiJS 单文件 `db.json`：`env.data["memory:<userId>"]` 存 Memory，`activeRooms` 必须在导入后预置同步房间，`terrainData` 是全部 `rooms.terrain` 的 deflate+base64 缓存，删除会导致引擎循环报错；`terminalGrid` 是 4.4.3 兼容 mod 写入的终端连通网格，导入时清掉。
- 私有服原生 token 是 60 秒会话 token。长期自动化使用 `screepsmod-auth` 的持久 token（`auth.createAuthToken`），已写入本地 `screeps.json`。
- `$activeWorld` 是私有服 API 的特殊分支名，指向 `activeWorld: true` 的那份代码。
- 私有服 tick 用 `system.setTickDuration(ms)` 调整；`setTickRate` 已弃用。

## 文档

- [ARCHITECTURE.md](ARCHITECTURE.md)：运行时模型、数据流、模块边界、私有服拓扑
- [DEVELOPMENT.md](DEVELOPMENT.md)：环境、命令、私有服运维、staging 流程、回归与发布清单
- [docs/ENGINE-COMPARISON.md](docs/ENGINE-COMPARISON.md)：公开服与私有服引擎差异、同脚本一致性与地图导入结论
- [TODO.md](TODO.md)：当前进度与下一步
- [USER-GUIDE.md](USER-GUIDE.md)：面向使用者的操作说明
- 本地官方文档：`docs/official/`，Screeps 官方文档源码。玩法与机制在 `source/`，API 参考在 `api/source/`。查 API 先读这里，不要凭记忆。
