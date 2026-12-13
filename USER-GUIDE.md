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
- `pserver`：私有服，填地址、token、用户名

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

# 公开世界
bun run push-default
```

每次上传会覆盖目标分支的 `main` 模块。公开世界的代码在下一个 tick 生效，回滚方式是重新上传上一份 `dist/main.cjs`。

## 看运行状态

- 私有服 Memory：

```bash
curl -H "X-Token: <token>" http://100.98.76.83:21025/api/user/memory
```

返回的 `data` 是 `gz:` 前缀的 base64 gzip，解压后可读。

- 私有服日志在服务器 `/root/screeps-world-server/logs/`。
- MMO 用游戏内控制台或 Memory 查看。

## 私有服管理（管理员）

SSH：

```bash
ssh root@100.98.76.83
```

目录：

```bash
cd /root/screeps-world-server
```

服务器使用 Node 24 LTS：

```bash
export NVM_DIR=/root/.nvm
. "$NVM_DIR/nvm.sh"
nvm use   # 读取 .nvmrc: lts/krypton
```

启动 / 重启：

```bash
pkill -f "node_modules/.bin/screeps start"
setsid nohup node node_modules/.bin/screeps start > start.log 2>&1 < /dev/null &
```

调整 tick 速度：

```bash
node node_modules/.bin/screeps cli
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

把返回的 token 写入本地 `screeps.json` 的 `pserver.token`。

## 常见问题

**上传返回 401 / unauthorized**

token 失效。私有服原生 token 只有 60 秒；确认使用的是 `auth.createAuthToken` 生成的持久 token，并且请求带 `X-Token`。

**服务器重启后 bot 不跑**

先看 `/root/screeps-world-server/start.log` 和 `logs/backend.log`。常见原因是 Node 版本不是 `lts/krypton`，或 `isolated-vm` 没有编译。

**npm install 很慢但没报错**

npm 11 会跳过 install scripts。运行：

```bash
npm install-scripts ls
npm install-scripts approve isolated-vm @screeps/driver screeps
npm rebuild isolated-vm
```

**spawn 一直不出 creep**

检查 Memory 中的角色数量、spawn 是否处于 `spawning`，以及 creep body 是否超过当前 `energyCapacityAvailable`。

## 注意

- 不要在公开世界直接测试未经验证的逻辑。
- 不要在仓库里提交 token、密码、SSH 私钥。
- 世界重置前先备份 `db.json`。
