#!/usr/bin/env node

/**
 * Database Optimization Script
 * Optimizes the SQLite database for better performance
 */

const { authDb } = require('../lib/db')

;(async () => {
  console.time('Database optimization')
  console.log('Starting database optimization...')

  try {
    // Non-blocking WAL checkpoint + query planner optimization
    console.log('Running WAL checkpoint (TRUNCATE)...')
    authDb.pragma('wal_checkpoint(TRUNCATE)')

    console.log('Running PRAGMA optimize & ANALYZE...')
    authDb.pragma('optimize')
    authDb.pragma('analysis_limit = 1000')
    authDb.exec('ANALYZE')

    console.log('✓ Database optimization complete')
    console.timeEnd('Database optimization')
    process.exit(0)
  } catch (error) {
    console.error('✗ Optimization failed:', error.message)
    process.exit(1)
  }
})()
