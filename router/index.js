const KoaRouter = require('@koa/router')

const routes = {
  auth: require('./auth'),
  cmdr: require('./cmdr'),
  discord: require('./discord')
}

const router = new KoaRouter()
routes.auth(router)
routes.cmdr(router)
routes.discord(router)

module.exports = router
