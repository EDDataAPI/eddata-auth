const { Registry, Counter, Histogram, collectDefaultMetrics } = require('@prometheus-io/client')

const register = new Registry()
collectDefaultMetrics({
  register,
  prefix: 'eddata_auth_'
})

const httpRequestsTotal = new Counter({
  name: 'eddata_auth_http_requests_total',
  help: 'Total HTTP requests handled by EDData Auth',
  labelNames: ['method', 'route', 'status'],
  registers: [register]
})

const httpRequestDurationSeconds = new Histogram({
  name: 'eddata_auth_http_request_duration_seconds',
  help: 'HTTP request latency in seconds',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register]
})

const rateLimitedTotal = new Counter({
  name: 'eddata_auth_rate_limited_total',
  help: 'Total requests rejected with HTTP 429',
  registers: [register]
})

const errorsTotal = new Counter({
  name: 'eddata_auth_errors_total',
  help: 'Total unhandled Auth errors',
  registers: [register]
})

function isPrivateIpAddress (ip) {
  if (!ip || typeof ip !== 'string') return false
  const normalized = ip.replace(/^::ffff:/, '')
  if (normalized === '127.0.0.1' || normalized === '::1') return true
  if (normalized.startsWith('10.') || normalized.startsWith('192.168.')) return true
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(normalized)) return true
  if (normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe80:')) return true
  return false
}

function isInternalMetricsRequest (ctx) {
  if (ctx.headers['x-forwarded-for'] || ctx.headers['x-real-ip']) return false
  return isPrivateIpAddress(ctx.socket?.remoteAddress)
}

function normalizeRoute (ctx) {
  if (ctx._matchedRoute) return String(ctx._matchedRoute)
  return 'unmatched'
}

module.exports = {
  register,
  httpRequestsTotal,
  httpRequestDurationSeconds,
  rateLimitedTotal,
  errorsTotal,
  isInternalMetricsRequest,
  normalizeRoute
}
