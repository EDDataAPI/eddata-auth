const jsonWebToken = require('jsonwebtoken')

const {
  AUTH_JWT_SECRET,
  MAX_JWT_AGE_SECONDS,
  JWT_COOKIE_OPTIONS
} = require('./consts')

const JWT_REFRESH_THRESHOLD_SECONDS = 60 * 60 * 24 // Refresh cookie at most once per 24h

function createJwt (payload) {
  return jsonWebToken.sign(payload, AUTH_JWT_SECRET, {
    algorithm: 'HS256',
    expiresIn: MAX_JWT_AGE_SECONDS
  })
}

async function verifyJwt (ctx) {
  const jwt = ctx.cookies.get('auth.jwt', { signed: true })
  if (!jwt) throw new Error('No JWT found. Not signed in.')
  const payload = jsonWebToken.verify(jwt, AUTH_JWT_SECRET, {
    algorithms: ['HS256']
  })

  // Refresh JWT cookie only if older than 24h (avoids re-signing on every GET)
  const nowSec = Math.floor(Date.now() / 1000)
  if (payload.iat && (nowSec - payload.iat) >= JWT_REFRESH_THRESHOLD_SECONDS) {
    const newPayload = { ...payload }
    delete newPayload.iat
    delete newPayload.exp
    const newJwt = createJwt(newPayload)
    ctx.cookies.set('auth.jwt', newJwt, JWT_COOKIE_OPTIONS)
  }

  return payload
}

module.exports = {
  createJwt,
  verifyJwt
}
