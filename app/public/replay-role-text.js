export function replayRoleText(item, text) {
  if (item.origin && item.origin !== 'replay') return text
  return text?.replace(/(?:情报)?分析师/g, 'BD 人员')
}
