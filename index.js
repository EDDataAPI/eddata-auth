const Package = require('./package.json')
const logger = require('./lib/logger')

logger.info(`EDData Authentication v${Package.version} starting`)

// Initialize default value for env vars before other imports
logger.info('Configuring environment …')
const {
  EDDATA_DOMAIN,
  EDDATA_ALLOWED_ORIGINS,
  EDDATA_AUTH_LOCAL_PORT,
  EDDATA_DATA_DIR,
  SESSION_SECRET
} = require('./lib/consts')

logger.info('Loading dependencies …')
const process = require('process')
const fs = require('fs')
const Koa = require('koa')
const koaBodyParser = require('koa-bodyparser')
const helmet = require('koa-helmet')
const { RateLimiterMemory } = require('rate-limiter-flexible')
const KeyGrip = require('keygrip')
const cron = require('node-cron')

const rateLimiter = new RateLimiterMemory({
  points: 60,
  duration: 60
})

// Node.js 24 Performance API
const startTime = performance.now()

// Helper functions for Node.js 24 performance tracking
function performanceMark (name) {
  try {
    performance.mark(name)
  } catch (e) {
    // Silently fail if performance API not available
  }
}

function getMemoryInfo () {
  const usage = process.memoryUsage()
  return {
    heapUsed: Math.round(usage.heapUsed / 1024 / 1024),
    heapTotal: Math.round(usage.heapTotal / 1024 / 1024),
    rss: Math.round(usage.rss / 1024 / 1024)
  }
}

performanceMark('app-start')

logger.info('Ensuring required directories exist …')
if (!fs.existsSync(EDDATA_DATA_DIR)) {
  try {
    fs.mkdirSync(EDDATA_DATA_DIR, { recursive: true })
    logger.info(`Created directory: ${EDDATA_DATA_DIR}`)
  } catch (error) {
    logger.error({ err: error }, `Failed to create directory ${EDDATA_DATA_DIR}`)
  }
}

logger.info('Loading libraries …')
const router = require('./router')
const cronTasks = require('./lib/cron-tasks')
const { closeAllDatabaseConnections } = require('./lib/db')
const metrics = require('./lib/metrics')

let server = null
let tokenCronTask = null
let shuttingDown = false

function shutdown (signal) {
  if (shuttingDown) return
  shuttingDown = true
  logger.info({ signal }, 'Shutting down EDData Authentication service …')
  if (tokenCronTask) tokenCronTask.stop()
  const finalize = () => {
    try {
      closeAllDatabaseConnections()
    } catch (err) {
      logger.error({ err }, 'Error closing auth database')
    }
    process.exit(0)
  }
  if (server) {
    server.close(finalize)
    setTimeout(finalize, 5000).unref()
  } else {
    finalize()
  }
}

;(async () => {
  // Start web service
  logger.info('Starting EDData Authentication service')
  const app = new Koa()
  app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: false,
    referrerPolicy: { policy: 'no-referrer' }
  }))
  app.use(koaBodyParser({ formLimit: '16kb', jsonLimit: '16kb', textLimit: '16kb' }))
  app.keys = new KeyGrip([SESSION_SECRET], 'sha256') // Used to sign cookies
  app.proxy = true // Proxy headers should be passed through

  // Rate limiting per client IP (skips /health and internal /metrics)
  app.use(async (ctx, next) => {
    if (ctx.path !== '/health' && ctx.path !== '/metrics') {
      try {
        await rateLimiter.consume(ctx.ip || 'unknown')
      } catch {
        metrics.rateLimitedTotal.inc()
        ctx.status = 429
        ctx.body = { error: 'Too many requests' }
        return
      }
    }
    await next()
  })

  // Prometheus HTTP request counter & latency histogram
  app.use(async (ctx, next) => {
    if (ctx.path === '/metrics') return next()
    const endTimer = metrics.httpRequestDurationSeconds.startTimer()
    try {
      await next()
    } catch (err) {
      metrics.errorsTotal.inc()
      throw err
    } finally {
      const labels = {
        method: ctx.method,
        route: metrics.normalizeRoute(ctx),
        status: String(ctx.status || 500)
      }
      metrics.httpRequestsTotal.inc(labels)
      endTimer(labels)
    }
  })

  // Strict CORS allowlist (never reflect arbitrary origins with credentials!)
  const escapedDomain = EDDATA_DOMAIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const subdomainPattern = new RegExp(`^https:\\/\\/[a-z0-9-]+\\.${escapedDomain}$`)

  // Set default headers
  app.use(async (ctx, next) => {
    ctx.set('EDData-Auth-Version', `${Package.version}`)
    ctx.set('Cache-Control', 'private, no-store')

    const origin = ctx.request.header.origin
    const isAllowedOrigin = origin && (
      EDDATA_ALLOWED_ORIGINS.includes(origin) ||
      subdomainPattern.test(origin) ||
      (process.env.NODE_ENV !== 'production' && /^http:\/\/localhost:\d+$/.test(origin))
    )

    if (isAllowedOrigin) {
      ctx.set('Access-Control-Allow-Origin', origin)
      ctx.set('Vary', 'Origin')
      ctx.set('Access-Control-Allow-Credentials', 'true')
      ctx.set('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization')
      ctx.set('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS')
    }

    // Handle OPTIONS preflight requests
    if (ctx.method === 'OPTIONS') {
      ctx.status = 204
      return
    }

    if (process.env.NODE_ENV !== 'development') {
      ctx.cookies.secure = true
    }
    await next()
  })

  // Add route handlers
  router.get('/', (ctx) => {
    const uptime = Math.round((performance.now() - startTime) / 1000)
    const memoryInfo = getMemoryInfo()
    ctx.body = `EDData Authentication v${Package.version}\n` +
      `Uptime: ${uptime}s\n` +
      `Memory: ${memoryInfo.heapUsed}MB / ${memoryInfo.heapTotal}MB\n` +
      `Node.js: ${process.version}`
  })

  // Health check endpoint for load balancers (Node.js 24 optimized)
  router.get('/health', (ctx) => {
    ctx.body = {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      version: Package.version,
      uptime: Math.round((performance.now() - startTime) / 1000),
      memory: getMemoryInfo()
    }
  })

  // Internal-only Prometheus metrics endpoint
  router.get('/metrics', async (ctx) => {
    if (!metrics.isInternalMetricsRequest(ctx)) {
      ctx.status = 403
      ctx.body = { error: 'Forbidden' }
      return
    }
    ctx.set('Cache-Control', 'no-store')
    ctx.type = metrics.register.contentType
    ctx.body = await metrics.register.metrics()
  })

  app.use(router.routes()).use(router.allowedMethods())

  // Every 15 minutes check for any tokens that expire "soon" and preemptively refresh them
  // (and also at startup, in case there has been any downtime).
  cronTasks.rotateAccessTokens()
  tokenCronTask = cron.schedule('0 */15 * * * *', () => {
    cronTasks.rotateAccessTokens()
  })

  server = app.listen(EDDATA_AUTH_LOCAL_PORT)

  performanceMark('app-ready')
  logger.info('EDData Authentication service started!')
  logger.info(`Listening on port ${EDDATA_AUTH_LOCAL_PORT}`)
  logger.info(`Startup time: ${Math.round(performance.now() - startTime)}ms`)
})()

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('exit', () => logger.info('Shutting down'))

process.on('uncaughtException', (e) => {
  logger.error({ err: e }, 'Uncaught exception')
  process.exit(1)
})

process.on('unhandledRejection', (reason, promise) => {
  logger.error({ reason, promise }, 'Unhandled Rejection')
  process.exit(1)
})
