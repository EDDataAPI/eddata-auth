const crypto = require('node:crypto')
const { createJwt } = require('../lib/jwt')
const {
  generateCodeVerifierAndChallenge,
  generateUrlSafeBase64ByteString,
  secondsSinceEpoch
} = require('../lib/utils/auth')
const { saveTokens } = require('../lib/cmdr')
const { consumeLinkToken, upsertDiscordLink } = require('../lib/discord-links')
const logger = require('../lib/logger')

const {
  AUTH_CLIENT_ID,
  AUTH_CALLBACK_URL,
  AUTH_SIGNED_IN_URL,
  AUTH_SIGNED_OUT_URL,
  AUTH_ERROR_URL,
  COOKIE_DEFAULT_OPTIONS,
  JWT_COOKIE_OPTIONS,
  FRONTIER_API_BASE_URL
} = require('../lib/consts')

const OAUTH_STATE_COOKIE_OPTIONS = {
  ...COOKIE_DEFAULT_OPTIONS,
  maxAge: 10 * 60 * 1000 // 10 minutes
}
const OAUTH_FETCH_TIMEOUT_MS = 15000

function timingSafeEqualStrings (a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) {
    return false
  }
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

module.exports = (router) => {
  router.get('/auth/signin', async (ctx) => {
    const state = generateUrlSafeBase64ByteString()
    const { codeVerifier, codeChallenge } = generateCodeVerifierAndChallenge()

    // Re-generated on every sign-in attempt with short 10-minute TTL
    ctx.cookies.set('auth.state', state, OAUTH_STATE_COOKIE_OPTIONS)
    ctx.cookies.set('auth.codeVerifier', codeVerifier, OAUTH_STATE_COOKIE_OPTIONS)

    const params = new URLSearchParams({
      audience: 'frontier',
      scope: 'auth capi',
      response_type: 'code',
      client_id: AUTH_CLIENT_ID,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
      redirect_uri: AUTH_CALLBACK_URL
    })

    ctx.redirect(`https://auth.frontierstore.net/auth?${params.toString()}`)
  })

  // Support both /callback and /auth/callback for compatibility
  const handleCallback = async (ctx) => {
    const { code, state } = ctx.query
    const stateFromCookie = ctx.cookies.get('auth.state', { signed: true })
    const codeVerifier = ctx.cookies.get('auth.codeVerifier', { signed: true })

    try {
      if (!timingSafeEqualStrings(stateFromCookie, state)) {
        throw new Error('Callback state check failed')
      }
      if (typeof code !== 'string' || !code || typeof codeVerifier !== 'string' || !codeVerifier) {
        throw new Error('Missing OAuth authorization code or PKCE verifier')
      }

      // Request tokens from Frontier
      const response = await fetch('https://auth.frontierstore.net/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
        body: new URLSearchParams({
          client_id: AUTH_CLIENT_ID,
          redirect_uri: AUTH_CALLBACK_URL,
          grant_type: 'authorization_code',
          code,
          code_verifier: codeVerifier
        })
      })

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}))
        throw new Error(`Frontier token request failed: ${errorData.error || response.statusText}`)
      }

      const responsePayload = await response.json()

      if (!responsePayload.access_token) {
        throw new Error('No access token in Frontier response')
      }

      const accessToken = responsePayload.access_token
      const refreshToken = responsePayload.refresh_token
      const expiresAt = new Date((secondsSinceEpoch() + responsePayload.expires_in) * 1000).toISOString()

      // Use Access Token to get Cmdr ID (required to sign in)
      const frontierApiResponse = await fetch(
        `${FRONTIER_API_BASE_URL}/profile`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS)
        }
      )

      if (frontierApiResponse.status === 418) {
        ctx.redirect(`${AUTH_ERROR_URL}?code=maintenance`)
        return
      }

      if (!frontierApiResponse.ok) {
        throw new Error(`Frontier profile request failed: ${frontierApiResponse.statusText}`)
      }

      const profile = await frontierApiResponse.json().catch(() => {
        throw new Error('Invalid profile response: could not parse JSON')
      })

      if (!profile?.commander?.id || !profile?.commander?.name) {
        throw new Error('Invalid profile response: missing commander data')
      }

      const cmdrId = String(profile.commander.id)
      const cmdrName = profile.commander.name

      saveTokens(cmdrId, accessToken, refreshToken, expiresAt)

      const jwt = createJwt({ sub: cmdrId, name: cmdrName })
      ctx.cookies.set('auth.jwt', jwt, JWT_COOKIE_OPTIONS)

      // If this login was initiated via Discord /profile link, bind the Discord user
      const discordLinkToken = ctx.cookies.get('auth.discordLinkToken', { signed: true })
      if (discordLinkToken) {
        ctx.cookies.set('auth.discordLinkToken', '', { ...COOKIE_DEFAULT_OPTIONS, maxAge: 0 })
        const discordUserId = consumeLinkToken(discordLinkToken)
        if (discordUserId) {
          upsertDiscordLink(discordUserId, cmdrId, cmdrName)
          ctx.redirect(`${AUTH_SIGNED_IN_URL}?discord=linked`)
          return
        }
      }

      ctx.redirect(AUTH_SIGNED_IN_URL)
    } catch (e) {
      logger.error({ err: e }, 'OAuth callback error')
      ctx.redirect(`${AUTH_ERROR_URL}?error=auth_failed`)
    } finally {
      // Always clear one-time OAuth state & PKCE cookies to prevent replay
      ctx.cookies.set('auth.state', null, COOKIE_DEFAULT_OPTIONS)
      ctx.cookies.set('auth.codeVerifier', null, COOKIE_DEFAULT_OPTIONS)
    }
  }

  router.get('/callback', handleCallback)
  router.get('/auth/callback', handleCallback)

  router.get('/auth/csrftoken', async (ctx) => {
    let csrfToken = ctx.cookies.get('auth.csrfToken', { signed: true })
    if (!csrfToken) {
      csrfToken = generateUrlSafeBase64ByteString()
      ctx.cookies.set('auth.csrfToken', csrfToken, COOKIE_DEFAULT_OPTIONS)
    }
    ctx.body = { csrfToken }
  })

  router.post('/auth/signout', async (ctx) => {
    const csrfToken = ctx.request.body?.csrfToken
    try {
      const csrfTokenFromCookie = ctx.cookies.get('auth.csrfToken', { signed: true })
      if (!timingSafeEqualStrings(csrfToken, csrfTokenFromCookie)) {
        throw new Error('CSRF token validation failed')
      }
      ctx.cookies.set('auth.jwt', null, COOKIE_DEFAULT_OPTIONS)
      ctx.cookies.set('auth.state', null, COOKIE_DEFAULT_OPTIONS)
      ctx.cookies.set('auth.codeVerifier', null, COOKIE_DEFAULT_OPTIONS)
      ctx.cookies.set('auth.csrfToken', null, COOKIE_DEFAULT_OPTIONS)
      ctx.redirect(AUTH_SIGNED_OUT_URL)
    } catch (e) {
      logger.warn({ err: e }, 'Signout CSRF validation failed')
      ctx.redirect(`${AUTH_ERROR_URL}?error=signout_failed`)
    }
  })
}
