const path = require('path')
const SqlLiteDatabase = require('better-sqlite3')
const { EDDATA_AUTH_DB } = require('../consts')

let database = null

function getDatabase (options = {}) {
  if (!database) database = new SqlLiteDatabase(EDDATA_AUTH_DB, options)
  return database
}

function getDatabaseName () {
  return path.basename(EDDATA_AUTH_DB)
}

function ensureTables () {
  // The 'session' table maps Commander ID's which are returned by Frontier.
  // It stores a single Access Token and Refresh Token per player and
  // handles both updating / replace them when a user signs in from a
  // new device and rotating Access Tokens before they expire.
  getDatabase().exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      cmdrId TEXT PRIMARY KEY,
      accessToken TEXT,
      refreshToken TEXT,
      expiresAt TEXT,
      createdAt TEXT,
      updatedAt TEXT
    )
  `)

  // The capi table caches responses from the Companion API so that we can
  // store and access the last known valid copies of that data
  getDatabase().exec(`
    CREATE TABLE IF NOT EXISTS cache (
      cmdrId,
      key TEXT,
      value TEXT,
      updatedAt TEXT,
      PRIMARY KEY(cmdrId, key)
    )
  `)

  // Discord <-> Frontier Commander account links (tokens remain exclusively in sessions)
  getDatabase().exec(`
    CREATE TABLE IF NOT EXISTS discord_links (
      discordUserId TEXT PRIMARY KEY,
      cmdrId TEXT NOT NULL,
      cmdrName TEXT,
      linkedAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `)

  // Short-lived single-use tokens for binding a Discord user during Frontier OAuth2 login
  getDatabase().exec(`
    CREATE TABLE IF NOT EXISTS discord_link_tokens (
      token TEXT PRIMARY KEY,
      discordUserId TEXT NOT NULL,
      expiresAt TEXT NOT NULL
    )
  `)

  // Per-commander synced UI & search preferences
  getDatabase().exec(`
    CREATE TABLE IF NOT EXISTS user_preferences (
      cmdrId TEXT PRIMARY KEY,
      preferences TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `)
}

function ensureIndexes () {
  // Only the cmdrId needs to be indexed in each table and it's already the primary key
}

module.exports = {
  getDatabase,
  getDatabaseName,
  ensureTables,
  ensureIndexes
}
