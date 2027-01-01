import { existsSync } from 'node:fs'
import { cp, mkdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

export async function backupWorkspace({ dbPath, piPath, materialsPath, dest }) {
  if (!existsSync(dbPath)) throw new Error(`找不到业务库 ${dbPath}。`)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const folder = resolve(dest || join(dirname(dbPath), 'backups', stamp))
  if (existsSync(join(folder, basename(dbPath)))) throw new Error(`备份目录已有同名文件：${folder}`)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const files = []
  for (const path of [dbPath, piPath]) {
    if (!path || !existsSync(path)) continue
    const db = new DatabaseSync(path)
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      db.prepare('VACUUM INTO ?').run(join(folder, basename(path)))
    } finally {
      db.close()
    }
    files.push(basename(path))
  }
  if (materialsPath && existsSync(materialsPath)) {
    await cp(materialsPath, join(folder, 'materials'), { recursive: true })
    files.push('materials/')
  }
  await writeFile(join(folder, 'README.txt'), [
    `医学情报工作区备份 ${new Date().toISOString()}`,
    `包含：${files.join('、')}`,
    '',
    '恢复步骤：',
    '1. 停止工作台进程。',
    '2. 移走原位置的数据库文件及其 -wal、-shm 附属文件。',
    `3. 把 ${basename(dbPath)} 放回 ${resolve(dbPath)}。`,
    piPath ? `4. 把 ${basename(piPath)} 放回 ${resolve(piPath)}。` : '',
    materialsPath ? `5. 把 materials/ 放回 ${resolve(materialsPath)}。` : '',
    '最后用相同的 MI_DB 重新启动。'
  ].filter((line, index) => line || index === 2).join('\n'))
  return folder
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dbPath = process.env.MI_DB || fileURLToPath(new URL('../.data/workspace.sqlite', import.meta.url))
  try {
    console.log(`备份已保存到 ${await backupWorkspace({
      dbPath, piPath: process.env.MI_PI_DB || `${dbPath}.pi.sqlite`,
      materialsPath: process.env.MI_MATERIALS_DIR || join(dirname(dbPath), 'materials'), dest: process.env.MI_BACKUP_DIR
    })}`)
  } catch (error) {
    console.error(`备份失败：${error.message}`)
    process.exitCode = 1
  }
}
