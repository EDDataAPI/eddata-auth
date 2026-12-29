const crypto = require('crypto')
const { authDb } = require('./db')
const { EDDATA_ADMIN_TOKEN } = require('./consts')

const LINK_TOKEN_TTL_SECONDS = 300 // 5 minutes

const insertTokenStmt = authDb.prepare(`
  INSERT INTO discord_link_tokens (token, discordUserId, expiresAt)
  VALUES (?, ?, ?)
`)
const selectTokenStmt = authDb.prepare('SELECT * FROM discord_link_tokens WHERE token = ?')
const deleteTokenStmt = authDb.prepare('DELETE FROM discord_link_tokens WHERE token = ?')
const purgeExpiredTokensStmt = authDb.prepare('DELETE FROM discord_link_tokens WHERE expiresAt < ?')

const selectLinkStmt = authDb.prepare('SELECT * FROM discord_links WHERE discordUserId = ?')
const upsertLinkStmt = authDb.prepare(`
  INSERT INTO discord_links (discordUserId, cmdrId, cmdrName, linkedAt, updatedAt)
  VALUES (@discordUserId, @cmdrId, @cmdrName, @now, @now)
  ON CONFLICT(discordUserId) DO UPDATE SET
    cmdrId = @cmdrId,
    cmdrName = @cmdrName,
    updatedAt = @now
`)
const deleteLinkStmt = authDb.prepare('DELETE FROM discord_links WHERE discordUserId = ?')

function createLinkToken (discordUserId) {
  const nowIso = new Date().toISOString()
  purgeExpiredTokensStmt.run(nowIso)

  const token = crypto.randomBytes(32).toString('base64url')
  const expiresAt = new Date(Date.now() + LINK_TOKEN_TTL_SECONDS * 1000).toISOString()
  insertTokenStmt.run(token, String(discordUserId), expiresAt)
  return { token, expiresAt, expiresInSeconds: LINK_TOKEN_TTL_SECONDS }
}

function isLinkTokenValid (token) {
  if (!token || typeof token !== 'string') return false
  const row = selectTokenStmt.get(token)
  if (!row) return false
  if (Date.parse(row.expiresAt) <= Date.now()) {
    deleteTokenStmt.run(token)
    return false
  }
  return true
}

function consumeLinkToken (token) {
  if (!token || typeof token !== 'string') return null
  const row = selectTokenStmt.get(token)
  if (!row) return null
  deleteTokenStmt.run(token)
  if (Date.parse(row.expiresAt) <= Date.now()) return null
  return row.discordUserId
}

function getDiscordLink (discordUserId) {
  if (!discordUserId) return null
  return selectLinkStmt.get(String(discordUserId)) || null
}

function upsertDiscordLink (discordUserId, cmdrId, cmdrName) {
  upsertLinkStmt.run({
    discordUserId: String(discordUserId),
    cmdrId: String(cmdrId),
    cmdrName: cmdrName || null,
    now: new Date().toISOString()
  })
}

function deleteDiscordLink (discordUserId) {
  if (!discordUserId) return false
  const info = deleteLinkStmt.run(String(discordUserId))
  return info.changes > 0
}

function isAuthorizedInternalRequest (ctx) {
  // Must arrive directly over internal Docker network (not external proxy)
  if (ctx.headers['x-forwarded-for']) return false
  if (!EDDATA_ADMIN_TOKEN) return false

  const provided = ctx.get('X-Admin-Token') || ''
  if (!provided) return false

  const expectedBuf = Buffer.from(EDDATA_ADMIN_TOKEN, 'utf8')
  const providedBuf = Buffer.from(provided, 'utf8')
  if (expectedBuf.length !== providedBuf.length) return false

  return crypto.timingSafeEqual(expectedBuf, providedBuf)
}

module.exports = {
  LINK_TOKEN_TTL_SECONDS,
  createLinkToken,
  isLinkTokenValid,
  consumeLinkToken,
  getDiscordLink,
  upsertDiscordLink,
  deleteDiscordLink,
  isAuthorizedInternalRequest
}
