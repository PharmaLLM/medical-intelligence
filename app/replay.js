export const studies = {
  NCT03574597: {
    name: 'SELECT', domain: '心血管代谢', topic: '肥胖与心血管结局',
    question: '既有心血管疾病的超重或肥胖人群，结局证据表需要新增哪一项？',
    design: '多中心、双盲、随机、安慰剂对照优效性试验 · 17,604 人',
    population: '年龄 ≥45 岁，BMI ≥27 kg/m²，既有心血管疾病，无糖尿病史。',
    arms: '每周皮下注射司美格鲁肽 2.4 mg vs 安慰剂'
  },
  NCT02296125: {
    name: 'FLAURA', domain: '肿瘤', topic: 'EGFR 突变晚期肺癌',
    question: 'EGFR 突变晚期非小细胞肺癌一线治疗，是否已有最终总生存期结果？',
    design: 'Ⅲ期、双盲、随机对照试验 · 556 人',
    population: '既往未接受晚期疾病治疗，携带 EGFR 外显子 19 缺失或 L858R 突变的晚期非小细胞肺癌患者。',
    arms: '奥希替尼 vs 吉非替尼或厄洛替尼'
  }
}

export const sources = {
  'select-registry': {
    type: '试验登记', title: 'ClinicalTrials.gov · SELECT', identifier: 'NCT03574597',
    location: 'Study Overview · Study Design', text: '登记号用于关联各次披露。此链接指向现行登记页。',
    url: 'https://clinicaltrials.gov/study/NCT03574597'
  },
  'select-release': {
    type: '企业公告', title: 'Novo Nordisk · SELECT 首次结果公告', date: '2023-08-08',
    location: '公告正文 · 主要终点段落', text: '申办方披露主要心血管不良事件相对降幅为 20%。这次公告未给出精确置信区间。',
    url: 'https://www.novonordisk.com/content/nncorp/global/en/news-and-media/news-and-ir-materials/news-details.html?id=166301'
  },
  'select-aha': {
    type: '会议新闻稿', title: 'AHA Scientific Sessions · SELECT', date: '2023-11-11',
    location: '会议新闻稿 · 研究结果', text: '会议新闻稿披露了 SELECT 心血管主要终点，和同日上线的论文来自同一项研究。',
    url: 'https://newsroom.heart.org/news/major-cvd-event-risk-cut-by-20-in-adults-without-diabetes-with-overweight-or-obesity'
  },
  'select-main': {
    type: '期刊论文', title: 'Semaglutide and Cardiovascular Outcomes in Obesity without Diabetes',
    identifier: 'PMID 37952131', date: '2023-11-11',
    location: '摘要 · Methods、Results', text: '平均随访 39.8 个月。首发心血管复合事件 569/8,803 vs 701/8,801。因不良事件永久停用试验产品 1,461 人 vs 718 人。',
    url: 'https://pubmed.ncbi.nlm.nih.gov/37952131/#abstract'
  },
  'select-kidney': {
    type: '期刊论文', title: 'Long-term kidney outcomes of semaglutide in obesity and cardiovascular disease in the SELECT trial',
    identifier: 'PMID 38796653', date: '2024-05-25',
    location: '摘要 · 肾脏复合终点，图 1 脚注',
    text: '预设肾脏复合终点为 1.8% vs 2.2%。图 1 注明 P 值未经多重性调整。图 2 可用于核对各组分。',
    url: 'https://pubmed.ncbi.nlm.nih.gov/38796653/#abstract'
  },
  'flaura-registry': {
    type: '试验登记', title: 'ClinicalTrials.gov · FLAURA', identifier: 'NCT02296125',
    location: 'Study Overview · Study Design', text: '登记号用于关联期中和最终分析。此链接指向现行登记页。',
    url: 'https://clinicaltrials.gov/study/NCT02296125'
  },
  'flaura-main': {
    type: '期刊论文', title: 'Osimertinib in Untreated EGFR-Mutated Advanced Non-Small-Cell Lung Cancer',
    identifier: 'PMID 29151359', date: '2017-11-18',
    location: '摘要 · Methods、Results', text: '总生存期在期中分析时成熟度为 25%。原文按该次分析规则判定未达显著。',
    url: 'https://pubmed.ncbi.nlm.nih.gov/29151359/#abstract'
  },
  'flaura-esmo': {
    type: '会议摘要', title: 'ESMO 2019 · FLAURA 最终 OS 分析', identifier: 'LBA5_PR', date: '2019-10',
    location: '会议摘要 · Results', text: '会议摘要与随后发表的论文报告同一项最终总生存期分析。',
    url: 'https://www.sciencedirect.com/science/article/pii/S0923753419604369'
  },
  'flaura-final': {
    type: '期刊论文', title: 'Overall Survival with Osimertinib in Untreated, EGFR-Mutated Advanced NSCLC',
    identifier: 'PMID 31751012', date: '2019-11-21',
    location: '摘要 · Results，正文 · Overall Survival',
    text: '中位总生存期为 38.6 vs 31.8 个月。HR 0.80 所对应的置信水平为 95.05%。',
    url: 'https://pubmed.ncbi.nlm.nih.gov/31751012/#abstract'
  }
}

export const baseline = [
  {
    id: 'select-mace', study: 'NCT03574597', endpoint: '心血管复合终点（MACE）', stage: '主要结果',
    leading: 'HR 0.80', interval: '95% CI 0.72–0.90', pValue: 'P < 0.001',
    result: '6.5%（569/8,803） vs 8.0%（701/8,801）',
    scope: '首次发生心血管死亡、非致死性心肌梗死或非致死性卒中。平均随访 39.8 个月。',
    safety: '因不良事件永久停药 16.6%（1,461 人） vs 8.2%（718 人）。',
    sources: ['select-main', 'select-release', 'select-aha', 'select-registry']
  },
  {
    id: 'flaura-os-interim', study: 'NCT02296125', endpoint: '总生存期（OS）', stage: '期中分析',
    leading: 'HR 0.63', interval: '95% CI 0.45–0.88', pValue: 'P = 0.007',
    result: '总生存期数据成熟度为 25%',
    scope: '总生存期是次要终点。按该次期中分析规则判定未达显著。',
    sources: ['flaura-main', 'flaura-registry']
  }
]

export const disclosures = [
  {
    id: 'select-kidney', study: 'NCT03574597', endpoint: '肾脏复合终点', stage: '预设肾脏结局分析',
    leading: 'HR 0.78', interval: '95% CI 0.63–0.96', pValue: 'P = 0.02',
    result: '1.8% 司美格鲁肽组 vs 2.2% 安慰剂组',
    scope: '包含肾病死亡、长期肾脏替代治疗、持续 eGFR <15 mL/min/1.73 m²、eGFR 持续下降至少 50% 或新发持续大量白蛋白尿。',
    sources: ['select-kidney']
  },
  {
    id: 'flaura-os-final', study: 'NCT02296125', endpoint: '总生存期（OS）', stage: '最终分析',
    leading: 'HR 0.80', interval: '95.05% CI 0.64–1.00', pValue: 'P = 0.046',
    result: '中位总生存期 38.6 vs 31.8 个月',
    scope: '同一试验的次要终点最终分析，奥希替尼组列于对照组之前。',
    sources: ['flaura-final', 'flaura-esmo']
  }
]

const eventDetails = {
  'select-kidney': {
    title: 'SELECT 新增肾脏结局分析', type: '新增终点', priority: '周审',
    date: '2024-05-25', summary: 'SELECT 报告预设肾脏复合终点。建议在同一项研究下新增一行肾脏结局。',
    boundary: '肾脏与心血管复合终点的定义不同。报告 P 值未经多重性调整。单凭复合结果无法判断各组分是否均有相同变化。',
    task: '如需评估长期肾脏替代治疗这一组分，由 BD 人员查图 2、补充材料和方案，下次周审复核事件数及不确定性。',
    taskKind: '组分数据待提取'
  },
  'flaura-os-final': {
    title: 'FLAURA 总生存期最终分析', type: '分析成熟', priority: '优先复核',
    date: '2019-11-21', summary: 'FLAURA 已有最终总生存期论文，建议更新基线并保留期中结果及其判定。',
    boundary: '同一研究的期中与最终分析应沿时间线保留，各自使用原文的置信水平与显著性判定。',
    task: '签发后关闭“等待最终总生存期结果”，保留期中分析记录。',
    taskKind: '等待读出'
  }
}

export function compareEvidence(before, after) {
  const relation = before.endpoint === after.endpoint ? '同一终点的后续分析' : '同一研究的不同终点'
  return { ...eventDetails[after.id], id: after.id, study: after.study, before, after, relation }
}
