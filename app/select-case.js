export const selectTask = {
  study: 'NCT03574597',
  question: 'SELECT 是否新增了预设的肾脏复合终点结果？与已签发的心血管主要结果有何关系？',
  from: '2024-05-01',
  through: '2024-05-31',
  keywords: 'SELECT semaglutide kidney outcomes'
}

export const selectArticle = {
  pmid: '38796653',
  title: 'Long-term kidney outcomes of semaglutide in obesity and cardiovascular disease in the SELECT trial',
  date: '2024-05-25',
  sections: [
    {
      id: 'results', location: '摘要 · 肾脏复合终点结果', anchor: 'abstract',
      text: '1.8% versus 2.2%, respectively (hazard ratio 0.78; 95% confidence interval 0.63, 0.96; P = 0.02).'
    },
    {
      id: 'population', location: '摘要 · 人群和研究登记', anchor: 'abstract',
      text: 'SELECT enrolled people with established cardiovascular disease and overweight or obesity, without diabetes. Trial registration: NCT03574597. Weekly semaglutide 2.4 mg was compared with placebo.'
    },
    {
      id: 'endpoint', location: '摘要 · 终点定义', anchor: 'abstract',
      text: 'Prespecified kidney composite: death from kidney disease, chronic kidney replacement therapy, persistent eGFR below 15, persistent eGFR decline of at least 50%, or persistent macroalbuminuria.'
    },
    {
      id: 'figure1', location: '图 1 · 多重性脚注', anchor: 'figures',
      text: 'P values are two-sided and were not adjusted for multiplicity.'
    }
  ]
}

export const selectRegistration = {
  nct: 'NCT03574597',
  title: 'Semaglutide Effects on Cardiovascular Outcomes in People With Overweight or Obesity (SELECT)',
  design: '双盲、随机、平行组、安慰剂对照，实际入组 17,604 人。',
  population: '年龄至少 45 岁，BMI 至少 27 kg/m²，既有心血管疾病，无糖尿病史。',
  arms: '每周司美格鲁肽 2.4 mg 与安慰剂。',
  version: '离线公开资料摘录 · 仅用于研究关联'
}

export const replayDisclosures = {
  meeting: [
    {
      id: 'AHA-SELECT-2023', study: 'NCT03574597', date: '2023-11-11', publisher: 'American Heart Association',
      title: 'SELECT 心血管主要结局在 AHA Scientific Sessions 披露',
      location: 'AHA 新闻稿 · SELECT 主要结局',
      text: '会议新闻稿披露了 SELECT 的心血管主要结局。可结合随后公开的完整论文校核效应量和安全性。',
      url: 'https://newsroom.heart.org/news/major-cvd-event-risk-cut-by-20-in-adults-without-diabetes-with-overweight-or-obesity'
    },
    {
      id: 'ESMO-LBA5-2019', study: 'NCT02296125', date: '2019-09-28', publisher: 'ESMO',
      title: 'FLAURA 总生存期最终分析进入 ESMO 会议日程',
      location: 'LBA5_PR · 会议摘要索引',
      url: 'https://www.sciencedirect.com/science/article/pii/S0923753419604369'
    }
  ],
  competitor: [
    {
      id: 'NVO-SELECT-2023-08-08', study: 'NCT03574597', date: '2023-08-08', publisher: 'Novo Nordisk',
      title: 'Novo Nordisk 发布 SELECT 顶线结果',
      location: '公告正文 · 顶线结果及拟后续披露',
      text: '申办方宣布 SELECT 达到主要心血管终点，并预告将在学术会议公开详细结果。',
      url: 'https://www.novonordisk.com/content/nncorp/global/en/news-and-media/news-and-ir-materials/news-details.html?id=166301'
    }
  ]
}
