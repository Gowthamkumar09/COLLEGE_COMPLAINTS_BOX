const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { Client } = require('pg');

function getNeonClient() {
  let url = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) return null;
  // Automatically strip '-pooler' from hostname to prevent DNS pooler lookup failures
  url = url.replace('-pooler.c-6', '.c-6');
  return new Client({
    connectionString: url,
    ssl: { rejectUnauthorized: false },
    connectionTimeoutMillis: 10000,
    query_timeout: 10000
  });
}

/**
 * Ensures tables exist in Neon PostgreSQL database
 */
async function initNeonTables(client) {
  // 1. users table
  await client.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      student_id VARCHAR(100),
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash TEXT,
      role VARCHAR(50) NOT NULL,
      department_id INT,
      year INT,
      phone VARCHAR(50),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Ensure id sequence exists for legacy INT PRIMARY KEY tables
  await client.query(`CREATE SEQUENCE IF NOT EXISTS users_id_seq;`).catch(() => {});
  await client.query(`ALTER TABLE users ALTER COLUMN id SET DEFAULT nextval('users_id_seq');`).catch(() => {});

  // Ensure password_hash column exists in legacy tables
  await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;`).catch(() => {});

  // 2. registration_logs table
  await client.query(`
    CREATE TABLE IF NOT EXISTS registration_logs (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL,
      user_name VARCHAR(255) NOT NULL,
      student_id VARCHAR(100),
      email VARCHAR(255) NOT NULL,
      role VARCHAR(50) NOT NULL,
      department_name VARCHAR(255),
      year INT,
      phone VARCHAR(50),
      ip_address VARCHAR(100),
      user_agent TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // 3. login_logs table
  await client.query(`
    CREATE TABLE IF NOT EXISTS login_logs (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL,
      user_name VARCHAR(255) NOT NULL,
      email VARCHAR(255) NOT NULL,
      role VARCHAR(50) NOT NULL,
      ip_address VARCHAR(100),
      user_agent TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // 4. user_profile_history table
  await client.query(`
    CREATE TABLE IF NOT EXISTS user_profile_history (
      id SERIAL PRIMARY KEY,
      user_id INT NOT NULL,
      old_name VARCHAR(255),
      new_name VARCHAR(255),
      old_email VARCHAR(255),
      new_email VARCHAR(255),
      old_phone VARCHAR(50),
      new_phone VARCHAR(50),
      change_summary TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

/**
 * Real-time helper: Save new registration record directly to Neon DB
 */
async function saveRegistrationToNeon(newUser, ipAddress = '', userAgent = '') {
  const client = getNeonClient();
  if (!client) {
    throw new Error('NEON_DATABASE_URL (or DATABASE_URL) is not configured.');
  }

  let connected = false;
  try {
    await client.connect();
    connected = true;
    await initNeonTables(client);
    await client.query('BEGIN');

    const existing = await client.query(
      `SELECT id FROM users
       WHERE LOWER(email) = LOWER($1)
          OR ($2 IS NOT NULL AND LOWER(student_id) = LOWER($2))
       LIMIT 1`,
      [newUser.email, newUser.student_id || null]
    );
    if (existing.rowCount) {
      const error = new Error('Email or student ID is already registered in Neon.');
      error.code = 'USER_ALREADY_EXISTS';
      throw error;
    }

    const insertedUser = await client.query(
      `INSERT INTO users (name, student_id, email, password_hash, role, department_id, year, phone)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        newUser.name,
        newUser.student_id || null,
        newUser.email,
        newUser.password_hash || null,
        newUser.role || 'student',
        newUser.department_id || null,
        newUser.year || null,
        newUser.phone || null
      ]
    );

    // Insert registration log
    await client.query(
      `INSERT INTO registration_logs (user_id, user_name, student_id, email, role, department_name, year, phone, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        insertedUser.rows[0].id,
        newUser.name,
        newUser.student_id || null,
        newUser.email,
        newUser.role || 'student',
        newUser.department_name || null,
        newUser.year || null,
        newUser.phone || null,
        ipAddress,
        userAgent
      ]
    );

    await client.query('COMMIT');
    console.log(`⚡ [Neon Cloud DB] Successfully recorded registration for ${newUser.email}`);
    return insertedUser.rows[0].id;
  } catch (err) {
    if (connected) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Real-time helper: Save login record directly to Neon DB
 */
async function saveLoginToNeon(user, ipAddress = '', userAgent = '') {
  const url = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL;
  if (!url) return;

  const client = getNeonClient();
  if (!client) return;

  try {
    await client.connect();
    await initNeonTables(client);

    const cloudUser = await client.query(
      `SELECT id FROM users WHERE LOWER(email) = LOWER($1)`,
      [user.email]
    );
    if (!cloudUser.rowCount) {
      throw new Error('Registered user is missing from Neon.');
    }

    await client.query(
      `INSERT INTO login_logs (user_id, user_name, email, role, ip_address, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        cloudUser.rows[0].id,
        user.name,
        user.email,
        user.role || 'student',
        ipAddress,
        userAgent
      ]
    );

    console.log(`⚡ [Neon Cloud DB] Successfully recorded login audit for ${user.email}`);
  } catch (err) {
    console.error('⚠️ [Neon Cloud DB] Failed to save real-time login audit:', err.message);
  } finally {
    await client.end().catch(() => {});
  }
}

module.exports = {
  getNeonClient,
  initNeonTables,
  saveRegistrationToNeon,
  saveLoginToNeon
};
