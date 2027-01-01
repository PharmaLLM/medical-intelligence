import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const deriveKey = promisify(scrypt)

export const roles = {
  admin: '管理员',
  analyst: 'BD 人员',
  reviewer: '医学复核人',
  signer: '签发人'
}

const lifetime = 12 * 60 * 60

export async function openAccounts(db, adminPassword) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      username TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      credential TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS account_sessions (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
  `)
  const hasAdmin = Boolean(db.prepare("SELECT 1 FROM accounts WHERE role = 'admin'").get())
  if (!hasAdmin && adminPassword) {
    if (adminPassword.length < 12 || adminPassword.length > 200) {
      throw new Error('首次启动请通过 MI_ADMIN_PASSWORD 设置 admin 的初始密码（12–200 字符）。')
    }
    await addAccount(db, { username: 'admin', name: '工作台管理员', role: 'admin', password: adminPassword })
  }
  const guestCredential = await hashPassword(randomBytes(32).toString('hex'))
  return {
    list: () => db.prepare('SELECT username, name, role, active FROM accounts ORDER BY username').all(),
    add: input => addAccount(db, input),
    needsSetup: () => !db.prepare("SELECT 1 FROM accounts WHERE role = 'admin'").get(),
    async setup(password) {
      if (db.prepare("SELECT 1 FROM accounts WHERE role = 'admin'").get()) return false
      if (!password || password.length < 12 || password.length > 200) {
        throw new Error('管理员密码须为 12–200 字符。')
      }
      return addAccount(db, { username: 'admin', name: '工作台管理员', role: 'admin', password })
    },
    actor: req => {
      const token = sessionToken(req)
      if (!token) return undefined
      return db.prepare(`
        SELECT a.username, a.name, a.role FROM account_sessions s JOIN accounts a USING (username)
        WHERE s.id = ? AND s.expires > ? AND a.active = 1
      `).get(digest(token), Date.now())
    },
    async login(username, password) {
      const row = db.prepare('SELECT * FROM accounts WHERE username = ?').get(username)
      const [salt, expected] = (row?.credential || guestCredential).split(':')
      const matches = timingSafeEqual(await deriveKey(password, salt, 64), Buffer.from(expected, 'hex'))
      if (!matches || !row?.active) return undefined
      if (!db.prepare('SELECT 1 FROM accounts WHERE username = ? AND active = 1 AND credential = ?')
        .get(username, row.credential)) return undefined
      const token = randomBytes(32).toString('hex')
      db.prepare('DELETE FROM account_sessions WHERE expires <= ?').run(Date.now())
      db.prepare('INSERT INTO account_sessions (id, username, expires) VALUES (?, ?, ?)')
        .run(digest(token), username, Date.now() + lifetime * 1000)
      return sessionCookie(token, lifetime)
    },
    logout(req) {
      const token = sessionToken(req)
      if (token) db.prepare('DELETE FROM account_sessions WHERE id = ?').run(digest(token))
      return sessionCookie('', 0)
    },
    async update(username, { active, password }) {
      const account = db.prepare('SELECT role FROM accounts WHERE username = ?').get(username)
      if (!account || account.role === 'admin') return false
      const credential = password && await hashPassword(password)
      if (active !== undefined) db.prepare('UPDATE accounts SET active = ? WHERE username = ?').run(Number(active), username)
      if (password) db.prepare('UPDATE accounts SET credential = ? WHERE username = ?').run(credential, username)
      if (active === false || password) db.prepare('DELETE FROM account_sessions WHERE username = ?').run(username)
      return true
    }
  }
}

async function addAccount(db, { username, name, role, password }) {
  const credential = await hashPassword(password)
  return Boolean(db.prepare('INSERT OR IGNORE INTO accounts (username, name, role, credential) VALUES (?, ?, ?, ?)')
    .run(username, name, role, credential).changes)
}

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  return `${salt}:${(await deriveKey(password, salt, 64)).toString('hex')}`
}

function digest(token) {
  return createHash('sha256').update(token).digest('hex')
}

function sessionToken(req) {
  return req.headers.cookie?.match(/(?:^|;\s*)mi_session=([a-f0-9]{64})(?:;|$)/)?.[1]
}

function sessionCookie(value, maxAge) {
  return `mi_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${process.env.MI_SECURE_COOKIE === '1' ? '; Secure' : ''}`
}
