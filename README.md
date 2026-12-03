# GitHub 仓库压缩包中转（github-zip-relay）

> 用 EdgeOne Pages Functions 把 codeload.github.com 的仓库压缩包转成可缓存、可直接下载的链接

输入 `owner/repo` 与分支、标签或 commit，产出 GitHub 仓库源码包（`zip` / `tar.gz`）的下载地址；中转层负责解析路径、回源下载、边缘缓存与错误说明。附带一个 `index.html` 页面，用于在浏览器里拼装链接、复制结果、查看接口规则。

---

## 功能特性

- 路径即接口：`/gh/<owner>/<repo>[/<ref>][.zip|.tar.gz]`，格式可写在路径尾或 `format` 参数中
- 支持 query 形式：`/gh?repo=owner/repo&ref=main&format=zip`，`repo` 允许直接粘贴 GitHub 链接
- 分支名可含斜杠（`feat/new-hooks`），路径段自动 `encodeURIComponent` 后回源
- 边缘缓存：命中 `caches.default` 时返回 `x-relay-cache: HIT`，缓存 24 小时、`stale-while-revalidate` 7 天
- 条件请求透传：客户端带 `if-none-match` / `if-modified-since` 时跳过缓存并透传 `304`
- 只透传必要响应头（`content-type`、`content-disposition`、`etag`、`last-modified`），避免回源的 `content-encoding` 造成内容错乱
- 放宽回源超时（读 / 写 300 秒），避免大仓库被默认 15 秒中断
- 出错返回结构化 JSON：附 `repo`、`ref`、`format` 与下一步建议，`404` 与 `502` 分开
- 全量 CORS（`access-control-allow-origin: *`），可直接在其他站点 `fetch` 或 `<a download>`

---

## 环境要求

| 依赖 | 说明 |
| --- | --- |
| EdgeOne Pages | 提供 Pages Functions 运行时与边缘缓存 |
| Node.js 18+ | 本地预览 Functions 时需要 |
| 浏览器 | 访问 `index.html` 自动拼装链接 |

---

## 项目结构

```text
edgeone-projact/
├── index.html                 # 链接生成页：仓库、ref、格式三输入，输出可复制链接
└── functions/gh/
    ├── index.js               # /gh 精确路由，指向 relay
    ├── [[default]].js         # /gh/ 下未匹配路径（含多级 ref）兜底，指向 relay
    └── relay.js               # 核心：解析目标、回源、缓存、错误处理
```

---

## 核心实现逻辑

1. `parseTarget` 解析请求：优先取 `repo` 参数（兼容粘贴完整 GitHub 链接），否则取 `/gh/` 之后的路径段；`ref` 支持多级路径与 `ref` 参数覆盖
2. 路径或 `ref` 末尾的 `.zip` / `.tar.gz` 会被剥离并写入 `format`，最终映射为 codeload 的 `{owner}/{repo}/{zip|tar.gz}/{ref}`
3. 校验 `owner` / `repo` / `ref` 字符集，拒绝 `.`、`..` 等越权片段，非法输入直接 `400` 并返回用法
4. 非条件 GET 先查边缘缓存，命中即返回；未命中回源下载并在 `waitUntil` 中写入缓存
5. `HEAD` 只取头部并取消 body；`304` 原样透传，交由浏览器复用本地缓存
6. 回源失败与非 2xx 统一转成 JSON，区分仓库不存在（`404`）与服务侧异常（`502`）

---

## 模块与接口说明

| 接口 | 说明 |
| --- | --- |
| `GET /gh/<owner>/<repo>` | 默认分支压缩包（`zip`） |
| `GET /gh/<owner>/<repo>/<ref>` | 指定分支 / 标签 / commit |
| `GET /gh/<owner>/<repo>/<ref>.tar.gz` | 指定格式，路径尾写法 |
| `GET /gh?repo=<owner/repo>&ref=<ref>&format=<zip\|tar.gz>` | query 写法 |
| `HEAD /gh/...` | 仅返回头部，不下载 body |

响应头要点：`x-relay-cache` 标记 `HIT` / `MISS`，`content-disposition` 缺省时回退为 `<repo>-<ref>.<ext>`；仅支持 `GET`、`HEAD`，其余方法返回 `405`。

---

## 如何启动

```bash
# 1. 进入项目
cd edgeone-projact

# 2. 本地预览（EdgeOne Pages CLI 或任意静态服务器 + Functions 运行时）
#    仅看页面可直接打开 index.html

# 3. 部署到 EdgeOne Pages 后，functions/ 自动生效
#    访问 https://<你的域名>/gh/TencentEdgeOne/pages-templates
```

---

## 如何关闭

- 本地：结束预览进程即可
- 线上：在 EdgeOne Pages 控制台解绑域名或删除项目，Functions 与边缘缓存随之失效
- 临时停用某条路由：删除对应 `functions/gh/*.js` 后重新部署

---

## 常见问题

**Q：下载返回 `404` 并提示仓库或 ref 不存在**

- 检查 `owner/repo` 拼写与 `ref` 是否存在；私有仓库不在支持范围，需要额外配置 token

**Q：大仓库下载中途断开**

- 回源超时已放宽到 300 秒，仍失败时优先检查部署区域的出网与代理限制

**Q：命中缓存后拿到了旧分支内容**

- 缓存按 `{owner}/{repo}/{ext}/{ref}` 归档，分支移动不会自动失效；需要最新内容时在链接后加时间戳参数或清理边缘缓存

**Q：页面提示「格式不支持」**

- 仅接受 `zip` 与 `tar.gz`，`tar` / `tgz` 会被归一化为 `tar.gz`

---

## 声明

本项目为个人自用中转工具，仅代理 GitHub 公开仓库的源码包，不存储仓库内容；上游服务由 GitHub 提供，使用需遵守其服务条款。
