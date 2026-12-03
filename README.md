# GitHub 仓库压缩包中转

把 GitHub 仓库源码包（zip / tar.gz）转成可缓存、可直接下载的中转链接。只支持公开仓库。

## 怎么用

页面：填仓库、分支、格式，点生成，复制链接。链接带签名，10 分钟有效。

脚本：

| 请求 | 说明 |
| --- | --- |
| `GET /d/<owner>/<repo>` | 默认分支 zip |
| `GET /d/<owner>/<repo>/<ref>` | 指定分支 / 标签 / commit |
| `GET /d/<owner>/<repo>/<ref>.tar.gz` | 指定 tar.gz |
| `GET /d?url=<完整链接>&token=<密钥>` | 快速接口，`/tree/<ref>` 之后整体当 ref |
| `POST /d/sign` | 页面用，body `{"path":"/d/owner/repo"}`，返回带时效 token |
| `HEAD /d/...` | 只取响应头，不下载 |

部署在 EdgeOne Pages，`functions/` 自动生效。需校验时加环境变量 `RELAY_TOKEN`（同时用作签名密钥），不设则全公开。

## 部署

```bash
npm install -g edgeone                     # 安装 CLI
edgeone login                              # 登录

edgeone pages dev                          # 本地调试，带上 functions 与签名接口
edgeone pages deploy -n github-zip-relay   # 直接部署
```

- 也可以把仓库推到 Git 远端，由 Pages 项目自动构建部署，无需构建命令，根目录即站点
- 环境变量 `RELAY_TOKEN` 在控制台「项目设置 → 环境变量」添加，改完重新部署生效
- 部署后用 `/d/facebook/react` 验证，再按需绑定域名

## 注意

- token 分两种：页面签名 10 分钟过期，刷新后重新生成；脚本用 `RELAY_TOKEN` 长期有效
- 缓存 24 小时，按 `{owner}/{repo}/{ext}/{ref}` 分开，分支移动不会自动刷新，要最新内容在链接后加时间戳
- 大仓库靠 300 秒回源超时兜底，仍断开先查部署区域的出网
- `404` 多为 repo / ref 不存在，`502` 是上游异常
- 格式只认 `zip` 与 `tar.gz`，`tar` / `tgz` 归一化为 `tar.gz`
