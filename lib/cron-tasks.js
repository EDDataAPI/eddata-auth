const { secondsSinceEpoch } = require('./utils/auth')
const { authDb } = require('./db')
const { rotateTokens } = require('./cmdr')
const logger = require('./logger')

// Refresh Frontier OAuth Access Tokens before they expire (4h lifetime)
const TOKEN_MAX_EXPIRY_BEFORE_REFRESH_SECONDS = 60 * 60
const CACHE_PRUNE_AGE_SECONDS = 60 * 5

const selectTokensByExpiry = authDb.prepare('SELECT cmdrId, expiresAt FROM sessions WHERE expiresAt < @expiresAt ORDER BY expiresAt')
const deleteInvalidTokens = authDb.prepare('DELETE FROM sessions WHERE cmdrId = @cmdrId')
const pruneExpiredCache = authDb.prepare('DELETE FROM cache WHERE updatedAt < @cutoff')
const pruneExpiredLinkTokens = authDb.prepare('DELETE FROM discord_link_tokens WHERE expiresAt < @now')

let isRotating = false

async function rotateAccessTokens () {
  if (isRotating) {
    logger.warn('Skipping rotateAccessTokens: previous run still in progress')
    return
  }
  isRotating = true
  try {
    const expiresAt = new Date((secondsSinceEpoch() + TOKEN_MAX_EXPIRY_BEFORE_REFRESH_SECONDS) * 1000).toISOString()
    const tokens = selectTokensByExpiry.all({ expiresAt })
    for (const { cmdrId } of tokens) {
      try {
        await rotateTokens(cmdrId)
      } catch (e) {
        if (e?.isInvalidToken) {
          deleteInvalidTokens.run({ cmdrId })
          logger.warn({ cmdrId }, 'Deleted expired/revoked Frontier session')
        } else {
          logger.warn({ cmdrId, err: e?.message }, 'Transient error rotating Frontier token — keeping session for retry')
        }
      }
    }

    // Periodically purge stale CAPI cache entries and expired Discord link tokens
    const cacheCutoff = new Date((secondsSinceEpoch() - CACHE_PRUNE_AGE_SECONDS) * 1000).toISOString()
    pruneExpiredCache.run({ cutoff: cacheCutoff })
    pruneExpiredLinkTokens.run({ now: new Date().toISOString() })
  } finally {
    isRotating = false
  }
}

module.exports = {
  rotateAccessTokens
}
