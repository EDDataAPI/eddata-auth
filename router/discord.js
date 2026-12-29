const { getAccessToken, rotateTokens, getCache, setCache } = require('../lib/cmdr')
const {
  createLinkToken,
  isLinkTokenValid,
  getDiscordLink,
  deleteDiscordLink,
  isAuthorizedInternalRequest
} = require('../lib/discord-links')
const {
  EDDATA_AUTH_BASE_URL,
  AUTH_ERROR_URL,
  COOKIE_DEFAULT_OPTIONS,
  FRONTIER_API_BASE_URL
} = require('../lib/consts')
const logger = require('../lib/logger')

const CAPI_TIMEOUT_MS = 15000

async function fetchCapiForCmdr (cmdrId, endpoint) {
  const cached = getCache(cmdrId, endpoint)
  if (cached !== undefined) return { status: 200, data: cached }

  let accessToken = getAccessToken(cmdrId)
  if (!accessToken) return { status: 401, data: null }

  const doFetch = (token) => fetch(`${FRONTIER_API_BASE_URL}/${endpoint}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(CAPI_TIMEOUT_MS)
  })

  let response = await doFetch(accessToken)
  if (response.status === 401) {
    // Attempt a live token rotation once before failing
    try {
      await rotateTokens(cmdrId)
      accessToken = getAccessToken(cmdrId)
      if (accessToken) response = await doFetch(accessToken)
    } catch (err) {
      logger.warn({ err: err.message, cmdrId }, 'Failed to rotate Frontier token during Discord CAPI fetch')
      return { status: 401, data: null }
    }
  }

  if (response.status === 204) return { status: 204, data: null }
  if (!response.ok) return { status: response.status, data: null }

  const text = await response.text()
  if (!text.trim()) return { status: 204, data: null }

  const parsed = JSON.parse(text)
  setCache(cmdrId, endpoint, parsed)
  return { status: 200, data: parsed }
}

function decodeHexName (hexStr) {
  if (!hexStr || typeof hexStr !== 'string') return null
  if (!/^[0-9a-fA-F]+$/.test(hexStr) || hexStr.length % 2 !== 0) return hexStr
  try {
    return Buffer.from(hexStr, 'hex').toString('utf8')
  } catch {
    return hexStr
  }
}

module.exports = (router) => {
  // Public browser entry point opened from the ephemeral Discord button
  router.get('/auth/discord/link', async (ctx) => {
    const token = String(ctx.query.token || '').trim()
    if (!isLinkTokenValid(token)) {
      ctx.redirect(`${AUTH_ERROR_URL}?error=${encodeURIComponent('Discord link token expired or invalid. Please run /profile link again in Discord.')}`)
      return
    }

    ctx.cookies.set('auth.discordLinkToken', token, {
      ...COOKIE_DEFAULT_OPTIONS,
      maxAge: 10 * 60 * 1000
    })

    ctx.redirect('/auth/signin')
  })

  // Internal: mint a 1-time link URL for a verified Discord user
  router.post('/internal/discord/link-token', async (ctx) => {
    if (!isAuthorizedInternalRequest(ctx)) {
      ctx.status = 403
      ctx.body = { error: 'Forbidden' }
      return
    }

    const discordUserId = String(ctx.request.body?.discordUserId || '').trim()
    if (!/^\d{15,22}$/.test(discordUserId)) {
      ctx.status = 400
      ctx.body = { error: 'Invalid discordUserId' }
      return
    }

    const { token, expiresAt, expiresInSeconds } = createLinkToken(discordUserId)
    ctx.body = {
      url: `${EDDATA_AUTH_BASE_URL}/auth/discord/link?token=${encodeURIComponent(token)}`,
      expiresAt,
      expiresInSeconds
    }
  })

  // Internal: fetch live Frontier CAPI profile for a linked Discord user
  router.get('/internal/discord/:discordUserId/profile', async (ctx) => {
    if (!isAuthorizedInternalRequest(ctx)) {
      ctx.status = 403
      ctx.body = { error: 'Forbidden' }
      return
    }

    const link = getDiscordLink(ctx.params.discordUserId)
    if (!link) {
      ctx.status = 404
      ctx.body = { linked: false }
      return
    }

    try {
      const capi = await fetchCapiForCmdr(link.cmdrId, 'profile')
      if (capi.status === 401) {
        ctx.status = 200
        ctx.body = {
          linked: true,
          tokenExpired: true,
          cmdrId: link.cmdrId,
          cmdrName: link.cmdrName,
          linkedAt: link.linkedAt
        }
        return
      }
      if (capi.status !== 200 || !capi.data) {
        ctx.status = 200
        ctx.body = {
          linked: true,
          capiUnavailable: true,
          cmdrId: link.cmdrId,
          cmdrName: link.cmdrName,
          linkedAt: link.linkedAt
        }
        return
      }

      const p = capi.data
      let squadronDetails = null
      if (p.squadron?.name) {
        const sq = await fetchCapiForCmdr(link.cmdrId, 'squadron').catch(() => null)
        squadronDetails = {
          name: sq?.data?.name || p.squadron.name,
          tag: sq?.data?.tag || p.squadron.tag || null,
          rank: p.squadron.rank || null,
          powerName: sq?.data?.powerName || null,
          memberCount: sq?.data?.memberCount ?? null,
          homeSystem: sq?.data?.factionHomeSystemName || null
        }
      }

      ctx.body = {
        linked: true,
        cmdrId: link.cmdrId,
        cmdrName: p.commander?.name || link.cmdrName,
        credits: p.commander?.credits ?? null,
        docked: Boolean(p.commander?.docked),
        currentSystem: p.lastSystem?.name || null,
        currentStation: p.lastStarport?.name || null,
        ship: p.ship?.name || null,
        shipName: p.ship?.shipName || null,
        shipIdent: p.ship?.shipID || null,
        squadron: squadronDetails,
        linkedAt: link.linkedAt
      }
    } catch (err) {
      logger.error({ err, discordUserId: ctx.params.discordUserId }, 'Error fetching Discord Frontier profile')
      ctx.status = 500
      ctx.body = { error: 'Failed to fetch Frontier profile' }
    }
  })

  // Internal: fetch live Frontier CAPI Fleet Carrier for a linked Discord user
  router.get('/internal/discord/:discordUserId/fleetcarrier', async (ctx) => {
    if (!isAuthorizedInternalRequest(ctx)) {
      ctx.status = 403
      ctx.body = { error: 'Forbidden' }
      return
    }

    const link = getDiscordLink(ctx.params.discordUserId)
    if (!link) {
      ctx.status = 404
      ctx.body = { linked: false }
      return
    }

    try {
      const capi = await fetchCapiForCmdr(link.cmdrId, 'fleetcarrier')
      if (capi.status === 401) {
        ctx.body = { linked: true, tokenExpired: true, hasCarrier: false }
        return
      }
      if (capi.status === 204 || capi.status === 404 || !capi.data) {
        ctx.body = { linked: true, hasCarrier: false }
        return
      }
      if (capi.status !== 200) {
        ctx.body = { linked: true, capiUnavailable: true, hasCarrier: false }
        return
      }

      const fc = capi.data
      ctx.body = {
        linked: true,
        hasCarrier: true,
        carrier: {
          callsign: fc.name?.callsign || null,
          name: decodeHexName(fc.name?.vanityName) || fc.name?.callsign || 'Fleet Carrier',
          currentStarSystem: fc.currentStarSystem || null,
          fuel: fc.fuel ?? null,
          balance: fc.balance ?? null,
          dockingAccess: fc.dockingAccess || null,
          cargoCount: Array.isArray(fc.cargo) ? fc.cargo.reduce((sum, item) => sum + (item.qty || 0), 0) : 0,
          state: fc.state || null
        }
      }
    } catch (err) {
      logger.error({ err, discordUserId: ctx.params.discordUserId }, 'Error fetching Discord Fleet Carrier')
      ctx.status = 500
      ctx.body = { error: 'Failed to fetch Fleet Carrier' }
    }
  })

  // Internal: unlink Discord account from Frontier
  router.delete('/internal/discord/:discordUserId', async (ctx) => {
    if (!isAuthorizedInternalRequest(ctx)) {
      ctx.status = 403
      ctx.body = { error: 'Forbidden' }
      return
    }

    const removed = deleteDiscordLink(ctx.params.discordUserId)
    ctx.body = { unlinked: true, existed: removed }
  })
}
