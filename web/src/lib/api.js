export async function request(path, options) {
  const response = await fetch(path, options)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(new Error(body.error || `请求失败（${response.status}）`), { status: response.status })
  return body
}

const send = method => (path, data) => request(path, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
})

export const post = send('POST')
export const patch = send('PATCH')
export const put = send('PUT')
export const remove = path => request(path, { method: 'DELETE' })

export async function readDetail(type, id) {
  if (!id) return undefined
  try {
    return await request(`/api/${type}/${id}`)
  } catch (error) {
    if (error.status !== 404) throw error
  }
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
