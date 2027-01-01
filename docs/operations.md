# 试点部署与运维

## 内网部署

工作台是单进程、单写者的 SQLite 应用。让反向代理负责 HTTPS，工作台继续监听本机：

```sh
MI_DB=/srv/mi/pilot.sqlite MI_ADMIN_PASSWORD='...' OPENAI_API_KEY='...' \
MI_SECURE_COOKIE=1 MI_TRUST_PROXY=1 npm start
```

启动时会按需构建前端到 `dist/`，构建需要开发依赖。若部署环境使用 `npm ci --omit=dev`，请先在构建环境执行 `npm run build`，并随代码一起发布 `dist/`。

Caddy 示例：

```
mi.intra.example.com {
  reverse_proxy 127.0.0.1:4173
}
```

| 变量 | 作用 |
| --- | --- |
| `MI_BIND` | 监听地址，默认 `127.0.0.1`。只有在代理位于另一台主机或容器外时才改为 `0.0.0.0`。 |
| `MI_PORT` | 端口，默认 `4173`。 |
| `MI_SECURE_COOKIE=1` | 会话 Cookie 只经 HTTPS 发送。 |
| `MI_TRUST_PROXY=1` | 按代理传来的客户端地址限制登录尝试。仅在代理之后开启。 |
| `MI_ADMIN_PASSWORD` | 初始管理员密码。初始化页只接受本机直连，经代理部署时请用此变量。 |

`GET /api/health` 可用于健康检查。缺少模型密钥、MCP 配置无法读取或缺少供应商凭据时，工作台仍会启动，并在页面上提示。

## 隔离演练与试点

演练库和试点库使用不同的 `MI_DB`。同一库内，证据库、覆盖仪表和基线按当前模式区分，试点计量默认排除演练记录。

## 备份与恢复

```sh
MI_DB=/srv/mi/pilot.sqlite MI_BACKUP_DIR=/backup/mi-20261230 npm run backup
```

备份包含业务库、Pi 运行库和资料目录（`MI_MATERIALS_DIR`，默认为业务库旁的 `materials/`）。两个库分别生成一致性快照；为让两者完全对齐，建议在停止工作台后备份。

恢复时先停止进程，移走原库及 `-wal`、`-shm` 文件，再按备份目录中 `README.txt` 的路径放回。

## 数据源

- PubMed：`MI_NCBI_EMAIL`、`MI_NCBI_API_KEY`、`MI_PUBMED_BASE`。每条检索式每页 50 条，最多 200 条，超出即记为已截断。
- ClinicalTrials.gov：`MI_CTGOV_BASE`。
- 需要经 HTTP 代理出网时，可设置 `HTTPS_PROXY` 和 `NODE_USE_ENV_PROXY=1`（Node 24.5 及以上）。
- 供应商 MCP：在配置顶层设置 `"publicFallback": true`，未映射或调用失败的核心动作由公开通道承担。`meeting` 和 `competitor` 映射须在向导中试检通过并重启后才会启用。
- 分页：在动作映射中加入 `"paging": {"param": "page", "nextPath": ["next"], "maxPages": 5}`。省略 `nextPath` 时按页码递增。

## 留出材料验收

1. 医学负责人选定一篇未用于调试的 PubMed 论文及其 NCT，不提前告知配置人员。
2. 在任务卡中把该 PMID 写入已知正例，用覆盖其发表日的窗口试检。
3. 运行检索，核对候选的数字、定位和比较结论。
4. 未命中记为发现失败，命中但抽取错误记为抽取失败，都登记在「复核质量与更正 → 试点评估」。
