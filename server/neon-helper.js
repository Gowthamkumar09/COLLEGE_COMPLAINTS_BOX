const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { Client } = require('pg');

function normalizeNeonUrl(url) {
  if (!url) return url;
  // Automatically strip '-pooler' from hostname to prevent DNS pooler lookup failures
  return url.replace('-pooler.c-6', '.c-6');
}

function getNeonClient() {
  const rawUrl = process.env.NEON_DATABASE_URL || process.env.DATABASE_URL;
  if (!rawUrl) return null;
  const url = normalizeNeonUrl(rawUrl);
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
      notif_email INT DEFAULT 1,
      notif_status INT DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Ensure id sequence exists for legacy INT PRIMARY KEY tables
  await client.query(`CREATE SEQUENCE IF NOT EXISTS users_id_seq;`).catch(() => {});
  await client.query(`ALTER TABLE users ALTER COLUMN id SET DEFAULT nextval('users_id_seq');`).catch(() => {});

  // Ensure columns exist in legacy tables
  await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;`).catch(() => {});
  await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS notif_email INT DEFAULT 1;`).catch(() => {});
  await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS notif_status INT DEFAULT 1;`).catch(() => {});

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
      `INSERT INTO users (name, student_id, email, password_hash, role, department_id, year, phone, notif_email, notif_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        newUser.name,
        newUser.student_id || null,
        newUser.email,
        newUser.password_hash || null,
        newUser.role || 'student',
        newUser.department_id || null,
        newUser.year || null,
        newUser.phone || null,
        newUser.notif_email !== undefined ? newUser.notif_email : 1,
        newUser.notif_status !== undefined ? newUser.notif_status : 1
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
 * Real-time helper: Save login record directly to Neon DB (upserting user if missing in Neon)
 */
async function saveLoginToNeon(user, ipAddress = '', userAgent = '') {
  const client = getNeonClient();
  if (!client) return;

  try {
    await client.connect();
    await initNeonTables(client);

    let cloudUser = await client.query(
      `SELECT id FROM users WHERE LOWER(email) = LOWER($1)`,
      [user.email]
    );

    if (!cloudUser.rowCount) {
      cloudUser = await client.query(
        `INSERT INTO users (name, student_id, email, password_hash, role, department_id, year, phone)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (email) DO UPDATE SET
           name = EXCLUDED.name,
           password_hash = COALESCE(EXCLUDED.password_hash, users.password_hash)
         RETURNING id`,
        [
          user.name,
          user.student_id || null,
          user.email,
          user.password_hash || null,
          user.role || 'student',
          user.department_id || null,
          user.year || null,
          user.phone || null
        ]
      );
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

/**
 * Fetch a single user by email from Neon DB (used as fallback if local SQLite DB was reset)
 */
async function getUserFromNeonByEmail(email) {
  const client = getNeonClient();
  if (!client) return null;

  try {
    await client.connect();
    await initNeonTables(client);
    const res = await client.query(
      `SELECT id, name, student_id, email, password_hash, role, department_id, year, phone,
              COALESCE(notif_email, 1) as notif_email, COALESCE(notif_status, 1) as notif_status,
              created_at, updated_at
       FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
      [String(email).trim()]
    );
    return res.rows[0] || null;
  } catch (err) {
    console.error('⚠️ [Neon Cloud DB] Failed to fetch user by email:', err.message);
    return null;
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Sync an updated user profile/password to Neon DB
 */
async function syncUserToNeon(user, previousEmail = null) {
  const client = getNeonClient();
  if (!client) return;

  try {
    await client.connect();
    await initNeonTables(client);

    if (previousEmail && previousEmail.toLowerCase() !== user.email.toLowerCase()) {
      await client.query(
        `UPDATE users
         SET name = $1, email = $2, phone = $3, department_id = $4, year = $5,
             password_hash = COALESCE($6, password_hash),
             notif_email = $7, notif_status = $8, updated_at = CURRENT_TIMESTAMP
         WHERE LOWER(email) = LOWER($9)`,
        [
          user.name,
          user.email,
          user.phone || null,
          user.department_id || null,
          user.year || null,
          user.password_hash || null,
          user.notif_email !== undefined ? user.notif_email : 1,
          user.notif_status !== undefined ? user.notif_status : 1,
          previousEmail
        ]
      );
    }

    await client.query(
      `INSERT INTO users (name, student_id, email, password_hash, role, department_id, year, phone, notif_email, notif_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (email) DO UPDATE SET
         name = EXCLUDED.name,
         student_id = COALESCE(EXCLUDED.student_id, users.student_id),
         password_hash = COALESCE(EXCLUDED.password_hash, users.password_hash),
         role = EXCLUDED.role,
         department_id = EXCLUDED.department_id,
         year = EXCLUDED.year,
         phone = EXCLUDED.phone,
         notif_email = EXCLUDED.notif_email,
         notif_status = EXCLUDED.notif_status,
         updated_at = CURRENT_TIMESTAMP`,
      [
        user.name,
        user.student_id || null,
        user.email,
        user.password_hash || null,
        user.role || 'student',
        user.department_id || null,
        user.year || null,
        user.phone || null,
        user.notif_email !== undefined ? user.notif_email : 1,
        user.notif_status !== undefined ? user.notif_status : 1
      ]
    );
  } catch (err) {
    console.error('⚠️ [Neon Cloud DB] Failed to sync user update:', err.message);
  } finally {
    await client.end().catch(() => {});
  }
}

module.exports = {
  normalizeNeonUrl,
  getNeonClient,
  initNeonTables,
  saveRegistrationToNeon,
  saveLoginToNeon,
  getUserFromNeonByEmail,
  syncUserToNeon
};
