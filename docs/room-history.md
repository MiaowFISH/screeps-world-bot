# Screeps 公开服 Room History 拉取与解析指南

本文档说明如何从 Screeps 公开服（`screeps.com`）拉取房间回放（Room History）数据，以及如何正确解析其增量差分格式。

> 说明：Screeps 官方文档未记录公开 Web API 的房间回放端点，以下内容均基于 `@screeps/common` 引擎差分源码及 `screeps.com` 实测结果整理。

---

## 1. 接口说明

### 1.1 查询当前时间（确定可拉取的 tick 范围）

```http
GET https://screeps.com/api/game/time?shard={shard}
```

示例响应：

```json
{
  "ok": 1,
  "time": 84750448
}
```

### 1.2 拉取房间历史分片

```http
GET https://screeps.com/room-history/{shard}/{room}/{baseTime}.json
```

| 参数 | 说明 | 示例 |
|---|---|---|
| `shard` | 分片名称 | `shard0` / `shard1` / `shard2` / `shard3` |
| `room` | 房间名 | `E1N1` / `W22N19` |
| `baseTime` | 分片起始 tick，**必须是 `100` 的整数倍** | `84750100` |

### 1.3 请求与响应特征

- **无需鉴权**：该端点直接提供静态回放文件，不需要 `X-Token`，也不计入 Auth Token 限流额度。
- **Gzip 压缩**：响应头包含 `content-encoding: gzip`、`content-type: application/octet-stream` 与长期缓存头 `cache-control: max-age=315360000`。
  - 使用 `curl` 时需加 `--compressed` 自动解压。
  - 使用 Node / Bun / 浏览器的 `fetch()` 会自动解压，可直接 `await res.json()`。
- **分片步长**：公开服固定每 **100 ticks** 一个分片，覆盖 `[baseTime, baseTime + 99]`。
- **落盘延迟**：正在运行中的当前分片（`Math.floor(nowTick / 100) * 100`）尚未打包上传，会返回 `404`。最新可稳定拉取的分片通常是 `Math.floor(nowTick / 100) * 100 - 100`。
- **404 常见原因**：
  1. `baseTime` 未对齐到 `100` 的整数倍。
  2. 该时间段房间未激活（无玩家视野/无活动）或房间不存在。
  3. 当前分片尚未落盘。
  4. 历史数据已超过公开服保留期（实测 7 天前仍可拉取，14 天前已过期返回 `404`；如需长期归档应定期拉取保存）。

命令行快速验证：

```bash
curl --compressed -s "https://screeps.com/room-history/shard3/E1N1/84750100.json" | head -c 500
```

---

## 2. JSON 数据结构

每个分片文件都是一个 JSON 对象，顶层包含 4 个字段：

```json
{
  "timestamp": 1796757102383,
  "room": "E1N1",
  "base": 84750100,
  "ticks": {
    "84750100": {
      "<objectId>": { /* 首 tick 全量房间对象 */ }
    },
    "84750101": {
      "<objectId>": { /* 相对上一 tick 的差分 */ }
    }
  }
}
```

| 字段 | 类型 | 含义 |
|---|---|---|
| `timestamp` | `number` | 该分片生成时的 Unix 毫秒时间戳 |
| `room` | `string` | 房间名 |
| `base` | `number` | 分片起始 tick（100 的整数倍） |
| `ticks` | `Record<string, Record<string, any>>` | 以字符串 tick 号为键的对象字典；`ticks[String(base)]` 为全量快照，后续 tick 为相对前一 tick 的差分 |

### 2.1 首 tick 对象示例（Creep）

首 tick 中每个 `objectId` 对应数据库里的原始房间对象（与游戏内 API 对象字段略有区别，例如使用 `_id`、`store`、`ageTime`、`actionLog` 等）：

```json
{
  "_id": "6b1838dd56329b9240dede2b",
  "type": "creep",
  "name": "gy[3F350E77]",
  "room": "E1N1",
  "x": 41,
  "y": 45,
  "user": "625ae6b9c59df2794d0224a8",
  "hits": 4700,
  "hitsMax": 4700,
  "spawning": false,
  "fatigue": 0,
  "ageTime": 84750130,
  "store": {
    "energy": 364
  },
  "storeCapacity": 400,
  "body": [
    { "type": "move", "hits": 100 }
  ],
  "actionLog": {
    "attacked": null,
    "healed": null,
    "attack": null,
    "rangedAttack": null,
    "rangedMassAttack": null,
    "rangedHeal": null,
    "harvest": { "x": 42, "y": 45 },
    "heal": null,
    "repair": null,
    "build": null,
    "say": null,
    "upgradeController": null,
    "reserveController": null
  }
}
```

### 2.2 后续 tick 差分示例

1. **对象字段变化**（仅包含变化字段，嵌套对象仅包含变化子键）：

```json
{
  "6b1838dd56329b9240dede2b": {
    "actionLog": {
      "harvest": null
    }
  }
}
```

2. **对象消失**（如 creep 死亡、资源耗尽、建筑拆除），值为 `null`：

```json
{
  "6b1838dd56329b9240dede2b": null
}
```

3. **新对象出现**（如生成 tombstone、新孵化 creep、新放 constructionSite），值为完整对象：

```json
{
  "6b18552f68455a1c8b45d164": {
    "_id": "6b18552f68455a1c8b45d164",
    "type": "tombstone",
    "room": "E1N1",
    "x": 41,
    "y": 45,
    "deathTime": 84750129,
    "decayTime": 84750364,
    "creepId": "6b1838dd56329b9240dede2b",
    "store": {}
  }
}
```

---

## 3. 差分算法原理与解析注意事项

Screeps 引擎使用 `@screeps/common` 中的 `getDiff(oldData, newData)` 生成每 tick 差分，流程如下：

```mermaid
flowchart TD
    A[获取 baseTime 对应分片 JSON] --> B[读取 ticks base 作为初始全量状态 state]
    B --> C[按 tick 升序遍历 base+1 到 base+99]
    C --> D{diff 中每个 id}
    D -->|patch === null| E[从 state 删除该对象]
    D -->|state 中无该 id| F[作为完整新对象写入 state]
    D -->|state 中已有该 id| G{遍历 patch 每个 key}
    G -->|val === null| H[将该字段置 null 或删除]
    G -->|val 与原值均为对象| I{原字段是否为数组}
    I -->|是 Array| J[按数字下标更新数组元素]
    I -->|否 Object| K[按一层子键合并到原对象]
    G -->|基本类型或类型切换| L[直接覆盖该字段]
```

### 解析时必须注意的 3 个细节

1. **只做一层子键合并，且数组会变成索引对象**
   引擎使用 lodash 3，`_.isObject([])` 为 `true`。当数组字段（例如 creep 的 `body` 某部件受损）发生局部变更时，差分不会输出整个数组，而是输出以字符串下标为键的对象，例如 `{"0": {"type": "tough", "hits": 50}}`。还原时若目标原字段是 `Array`，必须按 `Number(subkey)` 更新对应下标，避免把数组覆盖成普通对象。

2. **`null` 的双重含义**
   - 在对象层级（`diff[id] === null`）：表示该对象在本 tick 被删除。
   - 在字段层级（`patch[key] === null`）：既可能表示该字段从对象上被移除（`getDiff` 会将 `undefined` 转为 `null`），也可能表示该字段本身被设为 `null`（例如 `spawning: null`）。还原时可统一赋值为 `null` 或按业务需要删除该键。

3. **跨分片还原无需强依赖上一分片**
   每个分片的 `ticks[String(base)]` 都是独立的全量快照。跨多个分片（例如连续拉 1000 ticks）时，每进入新分片直接用新分片的首 tick 重置 `state` 即可，不会累积误差。

---

## 4. 解析与拉取示例（TypeScript / Bun）

下面的代码展示了如何拉取指定范围的分片并将每个 tick 还原为完整房间状态：

```ts
export interface HistoryChunk {
  timestamp: number;
  room: string;
  base: number;
  ticks: Record<string, Record<string, any>>;
}

export type RoomState = Record<string, Record<string, any>>;

const CHUNK_SIZE = 100;

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function alignBaseTime(tick: number): number {
  return Math.floor(tick / CHUNK_SIZE) * CHUNK_SIZE;
}

export async function fetchHistoryChunk(
  shard: string,
  room: string,
  baseTime: number,
): Promise<HistoryChunk | null> {
  const url = `https://screeps.com/room-history/${shard}/${room}/${baseTime}.json`;
  const res = await fetch(url);
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  }
  return (await res.json()) as HistoryChunk;
}

export function applyTickDiff(prevState: RoomState, diff: Record<string, any>): RoomState {
  const next = clone(prevState);

  for (const [id, patch] of Object.entries(diff)) {
    if (patch === null) {
      delete next[id];
      continue;
    }

    if (!next[id]) {
      next[id] = clone(patch);
      continue;
    }

    const target = next[id];
    for (const [key, val] of Object.entries(patch)) {
      if (val === null) {
        target[key] = null;
      } else if (
        typeof val === 'object' &&
        !Array.isArray(val) &&
        target[key] !== null &&
        typeof target[key] === 'object'
      ) {
        for (const [subkey, subval] of Object.entries(val)) {
          if (Array.isArray(target[key])) {
            target[key][Number(subkey)] = clone(subval);
          } else {
            target[key][subkey] = clone(subval);
          }
        }
      } else {
        target[key] = clone(val);
      }
    }
  }

  return next;
}

export function* iterateChunkTicks(chunk: HistoryChunk): Generator<{ tick: number; state: RoomState }> {
  const tickNumbers = Object.keys(chunk.ticks)
    .map(Number)
    .sort((a, b) => a - b);

  if (tickNumbers.length === 0) {
    return;
  }

  let state: RoomState = clone(chunk.ticks[String(tickNumbers[0])]);
  yield { tick: tickNumbers[0], state };

  for (let i = 1; i < tickNumbers.length; i++) {
    const tick = tickNumbers[i];
    state = applyTickDiff(state, chunk.ticks[String(tick)]);
    yield { tick, state };
  }
}
```

### 使用方式示例

```ts
const shard = 'shard3';
const room = 'E1N1';

const { time } = await fetch(`https://screeps.com/api/game/time?shard=${shard}`).then((r) =>
  r.json(),
);
const latestBase = alignBaseTime(time) - CHUNK_SIZE;
const chunk = await fetchHistoryChunk(shard, room, latestBase);

if (chunk) {
  for (const { tick, state } of iterateChunkTicks(chunk)) {
    const creeps = Object.values(state).filter((obj) => obj.type === 'creep');
    console.log(tick, `creeps=${creeps.length}`);
  }
}
```

---

## 5. 常见分析场景与对应字段

| 分析目标 | 关注的 `type` | 关键字段 |
|---|---|---|
| Creep 行为与轨迹 | `creep` | `x`, `y`, `store`, `fatigue`, `hits`, `ageTime`, `actionLog` |
| 建筑建造与维修 | `constructionSite` / 各建筑类型 | `progress`, `progressTotal`, `hits`, `hitsMax` |
| 能源物流与库存波动 | `source` / `container` / `storage` / `link` / `spawn` / `extension` | `energy`, `store`, `storeCapacity`, `cooldown` |
| 房间升级与控制状态 | `controller` | `level`, `progress`, `progressTotal`, `downgradeTime`, `safeMode` |
| 战斗与死亡复盘 | `creep` / `tower` / `tombstone` | `actionLog.attack` / `actionLog.attacked` / `actionLog.heal` / `deathTime` |
| 能量掉落与衰退 | `energy`（resource） / `tombstone` / `ruin` | `amount`, `resourceType`, `store`, `decayTime` |

---

## 6. 本仓库 CLI 拉取工具

项目已内置公开服拉取脚本 `scripts/history-pull.ts` 与核心解析模块 `scripts/room-history.ts`，默认将分片保存到 `.cache/room-history/{shard}/{room}/{baseTime}.json`（已加入 `.gitignore`），重复执行会自动跳过已缓存分片。

```bash
# 拉取 shard3 上 W22N19 最近 5 个完整分片（500 ticks）
bun run history:pull -- --room W22N19

# 指定 shard 与分片数
bun run history:pull -- --room E1N1 --shard shard3 --chunks 10

# 按大致 tick 数拉取最近回放（自动向上取整为 100-tick 分片）
bun run history:pull -- --room E1N1 --shard shard3 --ticks 500

# 拉取指定 tick 区间
bun run history:pull -- --room E1N1 --shard shard3 --from 84750000 --to 84750300

# 强制覆盖本地缓存
bun run history:pull -- --room E1N1 --shard shard3 --chunks 3 --force
```
