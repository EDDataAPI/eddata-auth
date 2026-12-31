const KoaRouter = require('@koa/router')

const routes = {
  auth: require('./auth'),
  cmdr: require('./cmdr'),
  discord: require('./discord'),
  preferences: require('./preferences')
}

const router = new KoaRouter()
routes.auth(router)
routes.cmdr(router)
routes.discord(router)
routes.preferences(router)

module.exports = router
