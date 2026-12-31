const { getDatabase } = require('../lib/db/auth-db')
const { verifyJwt } = require('../lib/jwt')
const logger = require('../lib/logger')

const DEFAULT_PREFERENCES = {
  defaultSystem: 'Sol',
  preferredPadSize: 3,
  includeFleetCarriers: false,
  soundEffects: true,
  theme: {
    preset: 'amber',
    hue: 22,
    saturation: 80,
    contrast: 1.15,
    highlightHueShift: 10
  }
}

function clampNumber (val, min, max, fallback) {
  const num = Number(val)
  if (!Number.isFinite(num)) return fallback
  return Math.max(min, Math.min(max, num))
}

function sanitizePreferences (raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_PREFERENCES, theme: { ...DEFAULT_PREFERENCES.theme } }
  }

  const defaultSystem = typeof raw.defaultSystem === 'string'
    ? raw.defaultSystem.trim().slice(0, 80)
    : DEFAULT_PREFERENCES.defaultSystem

  const preferredPadSize = [1, 2, 3].includes(Number(raw.preferredPadSize))
    ? Number(raw.preferredPadSize)
    : DEFAULT_PREFERENCES.preferredPadSize

  const includeFleetCarriers = typeof raw.includeFleetCarriers === 'boolean'
    ? raw.includeFleetCarriers
    : DEFAULT_PREFERENCES.includeFleetCarriers

  const soundEffects = typeof raw.soundEffects === 'boolean'
    ? raw.soundEffects
    : DEFAULT_PREFERENCES.soundEffects

  const rawTheme = raw.theme && typeof raw.theme === 'object' ? raw.theme : {}
  const preset = typeof rawTheme.preset === 'string'
    ? rawTheme.preset.trim().slice(0, 32)
    : DEFAULT_PREFERENCES.theme.preset

  const theme = {
    preset: preset || 'amber',
    hue: Math.round(clampNumber(rawTheme.hue, 0, 360, DEFAULT_PREFERENCES.theme.hue)),
    saturation: Math.round(clampNumber(rawTheme.saturation, 0, 100, DEFAULT_PREFERENCES.theme.saturation)),
    contrast: Number(clampNumber(rawTheme.contrast, 0.85, 1.75, DEFAULT_PREFERENCES.theme.contrast).toFixed(2)),
    highlightHueShift: Math.round(clampNumber(rawTheme.highlightHueShift, 0, 360, DEFAULT_PREFERENCES.theme.highlightHueShift))
  }

  return {
    defaultSystem,
    preferredPadSize,
    includeFleetCarriers,
    soundEffects,
    theme
  }
}

function isUnauthorizedError (e) {
  return Boolean(
    e && (
      e.name === 'JsonWebTokenError' ||
      e.name === 'TokenExpiredError' ||
      (e.message && (e.message.includes('JWT') || e.message.includes('signed in')))
    )
  )
}

module.exports = (router) => {
  router.get('/auth/preferences', async (ctx) => {
    try {
      const jwtPayload = await verifyJwt(ctx)
      const cmdrId = String(jwtPayload.sub)
      const row = getDatabase()
        .prepare('SELECT preferences, updatedAt FROM user_preferences WHERE cmdrId = ?')
        .get(cmdrId)

      if (!row) {
        ctx.body = {
          preferences: sanitizePreferences(null),
          updatedAt: null
        }
        return
      }

      let parsed = null
      try {
        parsed = JSON.parse(row.preferences)
      } catch {
        parsed = null
      }

      ctx.body = {
        preferences: sanitizePreferences(parsed),
        updatedAt: row.updatedAt
      }
    } catch (e) {
      if (isUnauthorizedError(e)) {
        ctx.body = { authenticated: false, preferences: null, updatedAt: null }
        return
      }
      logger.error({ err: e }, 'Error reading user preferences')
      ctx.status = 500
      ctx.body = { error: 'Failed to load preferences' }
    }
  })

  router.put('/auth/preferences', async (ctx) => {
    try {
      const jwtPayload = await verifyJwt(ctx)
      const cmdrId = String(jwtPayload.sub)
      const sanitized = sanitizePreferences(ctx.request.body?.preferences ?? ctx.request.body)
      const updatedAt = new Date().toISOString()

      getDatabase()
        .prepare(`
          INSERT INTO user_preferences (cmdrId, preferences, updatedAt)
          VALUES (?, ?, ?)
          ON CONFLICT(cmdrId) DO UPDATE SET
            preferences = excluded.preferences,
            updatedAt = excluded.updatedAt
        `)
        .run(cmdrId, JSON.stringify(sanitized), updatedAt)

      ctx.body = {
        success: true,
        preferences: sanitized,
        updatedAt
      }
    } catch (e) {
      if (isUnauthorizedError(e)) {
        ctx.status = 401
        ctx.body = { error: 'Unauthorized' }
        return
      }
      logger.error({ err: e }, 'Error saving user preferences')
      ctx.status = 500
      ctx.body = { error: 'Failed to save preferences' }
    }
  })
}
