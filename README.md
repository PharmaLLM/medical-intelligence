# 医学情报 Agent

供 BD 和医学团队监测文献、试验登记、会议及企业动态。BD 人员核对材料和补检，医学复核人审阅，签发人发布可追溯的简报。项目包含 SELECT 和 FLAURA 的公开材料演练。 [详细设计](docs/DESIGN.md) · [历史案例](docs/cases.md) · [优化方案](docs/optimization-plan.md)

## 本地启动

需要 Node.js 24 或更高版本。首次创建数据库时，可通过环境变量 `MI_ADMIN_PASSWORD` 设置 `admin` 的 12–200 字符初始密码；未设置时，打开工作台后的初始化页也可完成。

离线演练：

```sh
npm ci
MI_REPLAY_MODEL=1 MI_ADMIN_PASSWORD='your-admin-password' MI_DB=.data/team-workbench.sqlite MI_PORT=4176 npm start
```

打开 [本地工作台](http://127.0.0.1:4176/) 并使用 `admin` 登录。离线演练使用内置数据源和回放模型，无需配置外部服务。

在线最短路径不依赖供应商 MCP。设置 `OPENAI_API_KEY` 并去掉 `MI_REPLAY_MODEL=1` 后，工作台使用 PubMed E-utilities 和 ClinicalTrials.gov API v2 作为主通道：

```sh
OPENAI_API_KEY=... MI_ADMIN_PASSWORD='your-admin-password' MI_DB=.data/live-workbench.sqlite npm start
```

用同一 `MI_DB` 路径重启可继续使用原账号和记录。未指定时，业务库为 `.data/workspace.sqlite`，Pi 运行库默认为 `<MI_DB>.pi.sqlite`，可用 `MI_PI_DB` 单独指定。默认监听 `127.0.0.1`，端口 `4173`。内网试点建议经 HTTPS 反向代理访问，见[部署与运维](docs/operations.md)。备份：

```sh
MI_DB=.data/team-workbench.sqlite npm run backup
```

## 使用工作台

1. **创建账号。** 管理员首次登录后，在上手向导中为 BD 人员、医学复核人和签发人分别创建账号。在线使用前，由复核人或签发人在「证据库」确认基线；没有基线时，首批结果标为“建立基线”。
2. **运行检索。** 用 BD 账号进入「Agent 运行」，检查连接，选择任务卡。切换任务卡会带出检索词和建议观察窗；演练模式下 FLAURA 自动使用 `2019-11-01` 至 `2019-11-30`。在线模式同时执行研究追踪、未解问题和人群与干预检索。完成后打开待审事件查看候选和原文位置；未送审的命中可在运行明细中单独分析或排除，摘要缺少登记号的论文由复核人确认研究身份。
3. **复核和补检。** 用医学复核人账号在「待审工作台」点击数字或脚注定位原文，填写理由并提交决定。普通接受可使用「已核对本次标注的依据」。若退回补检，填写问题和期限并分派给 BD 人员。
4. **签发简报。** 用签发人账号进入「医学简报」，预览覆盖、待决定事项和已复核数字后签发。没有新变化时可签发覆盖记录。可下载 Markdown，并在「证据库」查看基线、本期签发结果、研究时间线和跨周跟进。

管理员可以启动检索，但不能代替医学复核人提交决定。

### 排程、导入和更正

- 在「监测与来源」先看今日覆盖，再维护任务卡和采集排程。保存任务卡后可试检检索式。排程按任务卡时区每日或每周定时执行。历史回放填写固定观察窗，常规监测可留空，按最近完整覆盖日滚动。
- 从「监测与来源」导入获准的会议材料、企业公告或监管文件。按完备度选择仅索引、已有摘录或有全文定位。仅索引的条目进入待获取，取得可用摘录后用相同发布方和编号补交。
- BD 人员可在原文依据处或「复核质量与更正」登记勘误。医学复核人确认受影响的条目，再由签发人签发更正版。同一页面的「试点计量」默认本周窗口，可导出 JSON 或 CSV；默认排除演练记录。配对周、重要事件和漏检复盘登记在「试点评估」。
- 管理员、复核人和签发人可在「负责人视图」查看未决事项、逾期补检、异常运行和操作审计。

## 接入在线 MCP

公开主通道已经覆盖 `search`、`article` 和 `trial`。供应商 MCP 作为补充：用管理员账号进入「Agent 运行 → 配置 MCP 服务」，依次试连、选择工具、试检并映射返回字段。勾选公开通道兜底后只需映射部分动作；否则启用前须配置这三个动作。 [动作映射说明](docs/agent-harness.md#mcp-mapping)

将令牌放在工作台进程的环境变量中。工作台配置用 `MI_MCP_TOKEN_` 开头的名称引用凭据，例如 `{"Authorization":{"env":"MI_MCP_TOKEN_VENDOR","prefix":"Bearer "}}`。

勾选「下次启动使用在线 MCP」并保存模式。重启时使用同一 `MI_DB`，设置 `OPENAI_API_KEY` 并移除 `MI_REPLAY_MODEL=1`。可通过 `MI_MODEL` 指定模型。保存后的 MCP 配置在重启后生效。

也可以用 `MI_MCP_CONFIG` 为一个新工作区提供初始配置。同一工作区在工作台保存过配置后，启动时优先读取数据库中的配置。 [配置样例](mcp.example.json)

医药魔方、智慧芽和药智网可使用本项目申请的供应商凭据试连。供应商 `article` 若不能按 PMID 返回可定位段落，不要把它标成主通道。 [直连配置](mcp.vendors.json) · [工具与医学动作对照](docs/vendor-mcp.md)

```sh
cp mcp.example.json mcp.local.json
# 按实际服务填写 mcp.local.json，并在环境中设置对应凭据。
MI_MCP_CONFIG=./mcp.local.json MI_DB=.data/select-live.sqlite MI_PORT=4175 npm start
```

PubMed 请求可通过 `MI_NCBI_EMAIL`、`MI_NCBI_API_KEY` 提高限额；也可用 `MI_PUBMED_BASE` 和 `MI_CTGOV_BASE` 指向批准的镜像。

## 前端开发

工作台前端位于 `web/`，使用 Vite、React 和 Tailwind CSS。`npm start` 会在构建产物缺失或过期时自动构建到 `dist/`。前后端共用的 `narrative.js`、`locate.js` 和 `replay-role-text.js` 保留在 `app/public/`。

开发时先启动后端，再在另一个终端运行 `MI_PORT=<后端端口> npm run dev`，`/api` 请求会代理到后端。手动构建用 `npm run build`。

待审工作台支持快捷键：`J` / `K` 切换条目，`1`–`4` 预选复核决定，`/` 搜索当前页队列，`?` 查看快捷键。

## 本地验证

运行 `npm test` 执行回归测试。端到端测试会在本机回环地址监听临时端口。测试场景和试点指标见[详细设计](docs/DESIGN.md#实施顺序与验收)。
