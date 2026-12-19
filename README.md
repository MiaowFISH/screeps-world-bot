# Screeps Bot

持久世界用的 Screeps TypeScript bot，构建链使用 yakumo + esbuild。

## 环境

- Bun 1.4+
- Screeps 账号 Token

## 初始化

```bash
bun install
cp screeps.sample.json screeps.json
```

编辑 `screeps.json` 填入 Token。`screeps.json` 已被 git 忽略。

## 构建

```bash
bun run build
```

产物为 `dist/main.cjs`，CommonJS 格式，包含 `loop` 导出。

## 上传

```bash
bun run push-pserver
bun run push-default   # 确认 staging 通过后由用户手动执行
```

上传脚本读取 `screeps.json` 中对应目的地的配置，将 `dist/main.cjs` 推送到指定分支。

## 公开服发布前验证（staging）

```bash
bun run stage:sync -- --ticks 60
bun run e2e --dest pserver --ticks 60 --room E27S57 --room E28S57
```

`stage:sync` 默认操作本地 `server/` 私有服：拉取公开服 owned rooms 的地形、房间对象与 Memory 覆盖本地对应房间，保留状态与绝对 tick，部署当前构建并用私有服 100ms tick 观察；`e2e` 断言时间推进、Memory、角色、spawn/房间能量、800 能量/12 部件身体与 creep 数量稳定。需要远端私服验证时使用 `--dest pserver-remote --ssh root@100.98.76.83 --server-dir /root/screeps-world-server`。确认后由用户手动执行 `bun run push-default`。

## 检查

```bash
bun run lint
bun run format:check
```

## 地图数据

日常只需缓存当前房间和附近区域，供路径、建造和扩张规划离线分析。

```bash
bun run map:pull --current        # 当前房间 + 3x3（radius 1）
bun run map:pull --current --radius 2
bun run map:pull --current --max-age-hours 0   # 忽略缓存年龄，强制重拉
bun run map:pull --room W22N19 --radius 1      # 指定房间
bun run map:analyze --current     # 当前房间详情 + 9 房汇总
bun run map:analyze --current --paths   # 加 spawn→source/controller 路径剖面与铺路建议
bun run map:analyze --current --json
bun run map:analyze --room W22N19 --radius 1 --compare
```

缓存在 `.cache/map/<shard>/<room>.json`（已 git 忽略），每个文件包含 2500 字符地形（`y*50+x` 索引，`0` plain / `1` wall / `2` swamp）和 source/controller/mineral 摘要；`_current.json` 记录最近一次 `--current` 拉取时的己方房间列表。

- 增量：缓存文件 `mtime` 在 `--max-age-hours`（默认 24）内就跳过；过期、缺失以及新范围内缺失的邻房会补拉；`--force` 全部重拉。输出统计 `pulled / skipped-fresh / skipped-existing / failed`，其中 `skipped-existing` 是已缓存但不在本次范围内、保持不动的房间；每个处理过的房间都会打印 age。
- 默认 5 请求/秒，429/5xx 指数退避，单次请求最多重试 3 次。
- `--all` 仅用于离线全量快照，**不推荐日常使用**：shard3 为 122×122 = 14,884 房，每房 2 个请求，受官方 `room-terrain` 360 次/小时限制，约 41 小时 / 40 MiB；不带 `--yes` 只打印计划。

地形索引是 `y*50+x`（engine 口径）。`room-objects` 使用同一坐标网格；自然对象（source/controller/mineral）可能生成在墙格上，因此路径终点取对象相邻的可行走格，而不是对象格本身。

`--paths` 的 PathFinder cost 仅为路径代价（plain 1 / swamp 5 / wall 不可走），**不等于 creep 速度**。真实疲劳是每次移动 plain 2 / swamp 10 / road 1，每个 MOVE 部件抵消 2 点；铺路建议按“疲劳节省”排序（沼泽 9/格、plain 1/格），并标注长直线段与 source/controller 的采集/升级站位格。

## 测试

```bash
bun run test
bun run test:watch
bun run typecheck:test
```

测试使用 Vitest，`test/setup.ts` 定义测试需要的 Screeps body part 常量。

## 说明

- 安装依赖使用 Bun，`bun.lock` 是实际锁文件。
- Screeps 运行时自带 lodash 3.10.1，源码直接使用全局 `_`；`lodash` 与 `@types/lodash` 作为开发依赖安装，不进入 bundle。
- `bunfig.toml` 将 `@oxlint` scope 指向 npmjs，因为 npmmirror 缺少对应平台的 native binding。
- yakumo 4 只接受 npm、pnpm、yarn 作为 `packageManager`，因此 `package.json` 保留了 `yarn@4.12.0` 供 yakumo 做 workspace 检测。
- `yakumo build` 先由 `yakumo-tsc` 做类型检查并输出声明文件，再由 `yakumo-esbuild` 打包。
- `esbuild` 由 `dumble` 驱动，入口和输出由 `package.json#main` 与 `tsconfig` 的 `rootDir`、`outDir` 决定。

## 文档

- [AGENTS.md](AGENTS.md)：进入项目先读的约定、命令与环境陷阱
- [ARCHITECTURE.md](ARCHITECTURE.md)：运行时模型、数据流、模块边界、私有服拓扑
- [DEVELOPMENT.md](DEVELOPMENT.md)：开发命令、私有服运维、staging 流程、回归与发布清单
- [docs/ENGINE-COMPARISON.md](docs/ENGINE-COMPARISON.md)：公开服与私有服引擎差异、同脚本一致性与地图导入结论
- [TODO.md](TODO.md)：当前进度与下一步
- [USER-GUIDE.md](USER-GUIDE.md)：面向使用者的部署与排障说明
- [docs/official](docs/official)：Screeps 官方文档源码，本地 API 与机制参考
