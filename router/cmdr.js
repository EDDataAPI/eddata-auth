const { getAccessToken, getCache, setCache, deleteCache } = require('../lib/cmdr')
const { verifyJwt } = require('../lib/jwt')
const { FRONTIER_API_BASE_URL } = require('../lib/consts')
const logger = require('../lib/logger')

const CAPI_ENDPOINTS = [
  'profile',
  'market',
  'shipyard',
  'communitygoals',
  'journal',
  'fleetcarrier',
  'visitedstars'
]

const CAPI_TIMEOUT_MS = 15000

function isUnauthorizedError (e) {
  return Boolean(
    e && (
      e.name === 'JsonWebTokenError' ||
      e.name === 'TokenExpiredError' ||
      (e.message && (e.message.includes('JWT') || e.message.includes('signed in')))
    )
  )
}

function handleRouteError (ctx, routeLabel, e) {
  if (isUnauthorizedError(e)) {
    logger.debug({ route: routeLabel, reason: e.message }, 'Unauthenticated request')
    ctx.status = 401
    ctx.body = { error: 'Unauthorized', message: e.message }
    return
  }
  logger.error({ err: e, route: routeLabel }, `Error in ${routeLabel}`)
  ctx.status = 500
  ctx.body = {
    error: 'Frontier API request failed',
    message: e?.toString(),
    stack: process.env.NODE_ENV === 'development' ? e?.stack : undefined
  }
}

module.exports = (router) => {
  // The root endpoint lists all the other endpoints supported by Frontier's API
  router.get('/auth/cmdr', async (ctx) => {
    try {
      const jwtPayload = await verifyJwt(ctx)
      const accessToken = await getAccessToken(jwtPayload.sub)
      if (!accessToken) {
        ctx.status = 401
        ctx.body = { error: 'No valid access token found' }
        return
      }
      const response = await fetch(FRONTIER_API_BASE_URL, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(CAPI_TIMEOUT_MS)
      })
      if (!response.ok) {
        ctx.status = response.status
        ctx.body = { error: 'Frontier API request failed', status: response.status }
        return
      }
      const text = await response.text()
      ctx.body = text.trim() ? JSON.parse(text) : {}
    } catch (e) {
      handleRouteError(ctx, '/auth/cmdr', e)
    }
  })

  router.post('/auth/cmdr/delete', async (ctx) => {
    try {
      const jwtPayload = await verifyJwt(ctx)
      const cmdrId = jwtPayload.sub
      deleteCache(cmdrId)
      ctx.body = { success: true }
    } catch (e) {
      handleRouteError(ctx, '/auth/cmdr/delete', e)
    }
  })

  router.get('/auth/cmdr/:endpoint', async (ctx) => {
    try {
      const { endpoint } = ctx.params

      if (!CAPI_ENDPOINTS.includes(endpoint)) {
        ctx.status = 404
        ctx.body = {
          error: 'Unsupported CAPI endpoint'
        }
        return
      }

      const jwtPayload = await verifyJwt(ctx)
      const cmdrId = jwtPayload.sub

      let responseData

      // Check cache to limit frequency of requests to the Frontier API
      const cachedResponse = getCache(cmdrId, endpoint)
      if (cachedResponse !== undefined) {
        responseData = cachedResponse
      } else {
        const accessToken = await getAccessToken(cmdrId)
        if (!accessToken) {
          ctx.status = 401
          ctx.body = { error: 'No valid access token found' }
          return
        }
        const response = await fetch(`${FRONTIER_API_BASE_URL}/${endpoint}`, {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(CAPI_TIMEOUT_MS)
        })
        if (response.status === 204) {
          ctx.status = 404
          ctx.body = { error: 'No data available from Frontier API' }
          return
        }
        if (!response.ok) {
          ctx.status = response.status
          ctx.body = { error: 'Frontier API request failed', status: response.status }
          return
        }
        if (endpoint === 'journal') {
          responseData = await response.text()
        } else if (endpoint === 'visitedstars') {
          // visitedstars returns a gzip compressed file
          const buffer = await response.arrayBuffer()
          responseData = Buffer.from(buffer)
          ctx.set('Content-Type', 'application/gzip')
        } else {
          const text = await response.text()
          if (!text.trim()) {
            ctx.status = 404
            ctx.body = { error: 'No data available from Frontier API' }
            return
          }
          responseData = JSON.parse(text)
        }
        // Add response to CAPI cache (don't cache visitedstars due to size)
        if (endpoint !== 'visitedstars') {
          setCache(cmdrId, endpoint, responseData)
        }
      }

      ctx.body = responseData
    } catch (e) {
      handleRouteError(ctx, `/auth/cmdr/${ctx.params.endpoint}`, e)
    }
  })

  router.get('/auth/cmdr/journal/:year/:month/:day', async (ctx) => {
    try {
      const jwtPayload = await verifyJwt(ctx)
      const accessToken = await getAccessToken(jwtPayload.sub)
      if (!accessToken) {
        ctx.status = 401
        ctx.body = { error: 'No valid access token found' }
        return
      }
      const { year, month, day } = ctx.params
      const m = Number(month)
      const d = Number(day)
      if (!/^\d{4}$/.test(year) || !/^\d{1,2}$/.test(month) || !/^\d{1,2}$/.test(day) || m < 1 || m > 12 || d < 1 || d > 31) {
        ctx.status = 400
        ctx.body = { error: 'Invalid journal date parameters' }
        return
      }
      const response = await fetch(`${FRONTIER_API_BASE_URL}/journal/${year}/${month}/${day}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(CAPI_TIMEOUT_MS)
      })
      if (!response.ok) {
        ctx.status = response.status
        ctx.body = { error: 'Frontier API request failed', status: response.status }
        return
      }
      ctx.body = await response.text()
    } catch (e) {
      handleRouteError(ctx, '/auth/cmdr/journal', e)
    }
  })
}
