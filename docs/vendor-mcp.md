# 供应商 MCP 直连

工作台通过 Streamable HTTP 连接供应商 MCP，使用本项目的供应商凭据和供应商工具原名。 [直连配置](../mcp.vendors.json)

## 供应商和服务地址

| 供应商服务 | 地址 | 本项目需要的凭据和条件 |
| --- | --- | --- |
| 医药魔方医疗数据 | `https://mcp-openapi.pharmcube.com/mcp` | 医疗数据 AppKey，通过 `Authorization: Bearer` 传入。 |
| 智慧芽生命科学 | `https://connect.zhihuiya.com/096456/logic-mcp` | 本项目开通该市场服务后获得的 API Key，通过 `Authorization: Bearer` 传入。 |
| 智慧芽专利与文献融合 | `https://connect.zhihuiya.com/2b0355/logic-mcp` | 本项目开通该市场服务后获得的 API Key，通过 `Authorization: Bearer` 传入。 |
| 医药魔方销售数据库 | `https://agent-mcp-platform.pharmcube.com/mcp` | 销售数据库单独签发的 Bearer Key。 |
| 药智网仿制药品种评估 | `https://api.yaozh.com/v1/mcptools/mcp` | 药智网签发的 API Key，通过 `Authorization: Bearer` 传入。 |

## 医学动作候选

| 工作台动作 | 供应商工具原名 | 适配要点 |
| --- | --- | --- |
| `trial` 试验登记 | 医药魔方 `pharmcube-mcp-clinicalTrialTopic`，智慧芽生命科学 `ls_evidence_fetch` | 医药魔方收 `nctId` 数组和 `pageNo`。智慧芽收 `evidence_type: "clinical_trial"` 和 `registration_number` 数组。需核对试验设计、分组、登记版本和更新时间。 |
| `meeting` 会议披露 | 医药魔方 `pharmcube-mcp-medicalMeeting` | 支持会议日期、药名、机构和摘要号查询。目录说明含摘要正文、摘要号及 NCT。按返回的 NCT 关联任务卡，再核对原文链接和分页。 |
| `search` 临床论文发现 | 医药魔方 `pharmcube-mcp-drugClinicalPaper`，智慧芽生命科学 `ls_paper_search`，智慧芽融合检索 `search_literature` | 医药魔方支持按 NCT 和发表日期定向查找 PMID。智慧芽可补充主题检索，需核对 PMID、发表日期和分页覆盖。 |
| `competitor` 企业与竞品 | 医药魔方 `pharmcube-mcp-newsSearch`，智慧芽生命科学 `ls_evidence_by_entity_search` 的 `news` 来源 | 可按药名、公司、关键词和日期查找新闻线索。需核对发布方、原始链接和材料类型。 |
| `article` 论文原文 | 暂无符合工作台原文契约的候选 | 智慧芽融合检索 `fetch_literature` 用内部论文 ID 取书目信息和摘要，医药魔方论文工具提供 PMID 和原文链接。当前动作需要可按 PMID 取得和定位的原文段落。 |

## 目录试连

医药魔方医疗数据和上述两个智慧芽地址的无凭据握手均返回 HTTP `401`。可用工具以本项目凭据下的 `tools/list` 结果为准。

用 `MI_MCP_CONFIG=./mcp.vendors.json` 为尚未保存 MCP 配置的工作区加载草稿。将供应商签发的凭据注入草稿引用的环境变量，再在「Agent 运行 → 配置 MCP 服务」选择对应条目并点击「试连并查看工具」。草稿中的服务均为停用状态，试连可读取目录供核对。动作映射待确认输入和返回结构后填写。

## 映射向导

试连后为动作选择上游工具，用已知 PMID 或 NCT 试检，再从返回字段中选择映射并复检。没有映射的草稿显示为“待映射”。`article` 未达到契约时不要映射，并开启公开通道兜底。`meeting` 和 `competitor` 只有试检通过后才能自动采集；映射内容改变后需要重新试检。
