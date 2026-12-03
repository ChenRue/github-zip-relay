# EdgeOne 工程集合

> 基于 EdgeOne Pages 的工程合集，每个子目录是一套独立的 Pages 项目

本仓库收纳自建的 EdgeOne Pages 工程，按用途分子目录存放。每个子目录自成一套，可直接单独部署到 EdgeOne Pages；子目录内的 README 说明该工程的路由、实现与使用方式。

---

## 工程列表

| 子目录 | 说明 |
| --- | --- |
| `github-zip-relay/` | GitHub 仓库压缩包中转：代理 codeload 源码包，支持 zip / tar.gz 与边缘缓存 |

---

## 项目结构

```text
.
├── github-zip-relay/          # GitHub 仓库压缩包中转
│   ├── index.html             # 链接生成页
│   ├── functions/gh/          # Pages Functions 路由与核心逻辑
│   └── README.md              # 该工程的说明
└── README.md                  # 本文件
```

---

## 使用约定

- 新增工程：在根目录新建 `<工程名>/`，保持目录名全小写 kebab-case
- 每个工程自带 README，写清路由、参数与部署前提
- 部署时把子目录作为 Pages 项目根目录，`functions/` 必须位于该根目录下
- 工程之间不共享代码，公共逻辑在各自目录内实现，避免跨目录依赖导致部署失败

---

## 声明

本仓库为个人自用工程集合，各工程的上游服务与使用限制见对应子目录的 README。
