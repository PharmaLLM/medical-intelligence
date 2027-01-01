export async function readTrial(nct, { fetchImpl = fetch, signal } = {}) {
  if (!/^NCT\d{8}$/.test(nct)) throw new Error('登记号无效。')
  const base = process.env.MI_CTGOV_BASE || 'https://clinicaltrials.gov/api/v2'
  const timeout = AbortSignal.timeout(12_000)
  let response
  try {
    response = await fetchImpl(`${base}/studies/${nct}`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout, headers: { Accept: 'application/json' }
    })
  } catch (error) {
    signal?.throwIfAborted()
    throw new Error(error.name === 'TimeoutError' ? 'ClinicalTrials.gov 请求超时。' : '无法连接 ClinicalTrials.gov，请检查网络或 MI_CTGOV_BASE。')
  }
  if (response.status === 404) throw new Error('ClinicalTrials.gov 未找到该登记号。')
  if (!response.ok) throw new Error(`ClinicalTrials.gov 请求失败（HTTP ${response.status}）。`)
  const study = await response.json()
  const protocol = study.protocolSection || {}
  const ident = protocol.identificationModule || {}
  const status = protocol.statusModule || {}
  const design = protocol.designModule || {}
  const eligibility = protocol.eligibilityModule || {}
  const arms = protocol.armsInterventionsModule || {}
  const outcomes = protocol.outcomesModule || {}
  const updatedAt = day(status.lastUpdatePostDateStruct?.date || status.lastUpdateSubmitDate)
  return {
    nct: ident.nctId || nct,
    title: ident.officialTitle || ident.briefTitle || nct,
    design: designText(design),
    population: populationText(eligibility),
    arms: armsText(arms),
    version: updatedAt ? `ClinicalTrials.gov ${updatedAt}` : 'ClinicalTrials.gov 现行记录',
    updatedAt: updatedAt || '',
    status: [status.overallStatus, status.whyStopped && `终止原因：${status.whyStopped}`].filter(Boolean).join(' · '),
    primaryOutcomes: (outcomes.primaryOutcomes || []).map(item => item.measure && (item.timeFrame ? `${item.measure}（${item.timeFrame}）` : item.measure)).filter(Boolean),
    enrollment: design.enrollmentInfo?.count != null ? String(design.enrollmentInfo.count) : '',
    resultsPosted: study.hasResults ? `已发布结果${status.resultsFirstPostDateStruct?.date ? ` ${status.resultsFirstPostDateStruct.date}` : ''}` : '尚未发布结果'
  }
}

function designText(design) {
  const info = design.designInfo || {}
  return [design.studyType, (design.phases || []).join('/'), info.allocation, info.interventionModel, info.primaryPurpose,
    info.maskingInfo?.masking, design.enrollmentInfo?.count != null ? `入组 ${design.enrollmentInfo.count}` : '']
    .filter(Boolean).join('，') || '登记未提供设计摘要。'
}

function populationText(eligibility) {
  return [eligibility.sex && `性别 ${eligibility.sex}`, eligibility.minimumAge && `最小年龄 ${eligibility.minimumAge}`,
    eligibility.maximumAge && `最大年龄 ${eligibility.maximumAge}`, eligibility.eligibilityCriteria]
    .filter(Boolean).join('。').slice(0, 1800) || '登记未提供入排摘要。'
}

function armsText(arms) {
  const groups = (arms.armGroups || []).map(item => item.label || item.type).filter(Boolean)
  const interventions = (arms.interventions || []).map(item => item.name).filter(Boolean)
  return [...new Set([...groups, ...interventions])].join('；').slice(0, 1800) || '登记未提供组别摘要。'
}

function day(value) {
  if (!value) return ''
  const match = String(value).match(/(\d{4}-\d{2}-\d{2})/)
  return match ? match[1] : ''
}
