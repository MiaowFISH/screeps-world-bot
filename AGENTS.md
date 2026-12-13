# AGENTS.md

进入本项目先读这里，再按需读 [ARCHITECTURE.md](ARCHITECTURE.md)、[DEVELOPMENT.md](DEVELOPMENT.md)、[TODO.md](TODO.md)、[USER-GUIDE.md](USER-GUIDE.md)。本文件只写项目特定信息，通用编码规则以仓库外的全局约定为准。

## 项目是什么

Screeps 持久世界 bot。TypeScript 源码在 `src/`，由 yakumo + esbuild 打包为 CommonJS 单文件 `dist/main.cjs`，导出 `loop`。

- 私有开发服：`100.98.76.83:21025`，SSH `root@100.98.76.83`，部署目录 `/root/screeps-world-server`
- 公开世界：`screeps.com`
- 未特别说明时，房间、活动数据和线上行为默认指公开世界 MMO（`screeps.com`）；私有服需明确说明。
- 本地包管理：Bun；服务器运行时：Node 24 LTS（`lts/krypton`）

## 快速命令

| 命令                   | 作用                              |
| ---------------------- | --------------------------------- |
| `bun run build`        | 类型检查 + 打包到 `dist/main.cjs` |
| `bun run test`         | Vitest 单测                       |
| `bun run lint`         | oxlint                            |
| `bun run format:check` | oxfmt 检查                        |
| `bun run push-pserver` | 构建并上传到私有服 `$activeWorld` |
| `bun run push-default` | 构建并上传到公开世界 `default`    |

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
- `Game.creeps` 不包含正在孵化中的 creep。`Game.spawns` 名称全局唯一，不可假设为 `Spawn1`。

## 代码约定

- 新行为先有验证：纯逻辑写 Vitest；跨 tick 行为在私有服跑 scenario。
- 扩展任何房间时，优先打通交通，再建设中央容器、Spawn 和后续设施。矿点 Worker 从各自矿点向中央铺路；矿路联通后固定采矿，由独立 Carrier 运输，中央容器交给母房 Builder 在道路完成后建设。
- 不要把未验证逻辑直接推到公开世界。发布顺序：私有服 → 观察 → MMO 灰度。
- Memory 字段先改 `src/types.ts`，再加逻辑。
- 新增 role 时同时处理：body、spawn 配额、role 分发、Memory 字段。
- 迁移或上线新计划时，先按岗位盘点在役 Creep；优先让合适的现役人员借调或接班，保留未交接的关键岗位，仍有缺口才孵化。
- Creep 退役后交还余货、避开道路待命，等待自然到期；永远不得调用 `Creep.suicide()`、`StructureSpawn.recycleCreep()` 或以其他方式主动销毁 Creep。
- 失败就地暴露；不要用 catch 掩盖错误。若确实需要故障隔离，必须记录完整错误并只在一个明确的边界处理。
- 不要提交 `screeps.json`，里面有 token。

## 环境陷阱

- 服务器 `.nvmrc` 固定为 `lts/krypton`。`lts/*` 会漂移到 Node 26，screeps 原生依赖不可用。
- npm 11 默认阻止 install scripts。安装或升级依赖后先跑 `npm install-scripts ls`，确认 `isolated-vm` 等没有被跳过；需要时 `npm install-scripts approve <pkg>` 再 `npm rebuild`。
- 私有服 `mods.json` 写 `node_modules/screepsmod-auth` 这类路径，不能只写包名。
- 私有服原生 token 是 60 秒会话 token。长期自动化使用 `screepsmod-auth` 的持久 token（`auth.createAuthToken`），已写入本地 `screeps.json`。
- `$activeWorld` 是私有服 API 的特殊分支名，指向 `activeWorld: true` 的那份代码。
- 私有服 tick 用 `system.setTickDuration(ms)` 调整；`setTickRate` 已弃用。

## 文档

- [ARCHITECTURE.md](ARCHITECTURE.md)：运行时模型、数据流、模块边界、私有服拓扑
- [DEVELOPMENT.md](DEVELOPMENT.md)：环境、命令、私有服运维、回归与发布清单
- [TODO.md](TODO.md)：当前进度与下一步
- [USER-GUIDE.md](USER-GUIDE.md)：面向使用者的操作说明
- 本地官方文档：`docs/official/`，Screeps 官方文档源码。玩法与机制在 `source/`，API 参考在 `api/source/`。查 API 先读这里，不要凭记忆。
