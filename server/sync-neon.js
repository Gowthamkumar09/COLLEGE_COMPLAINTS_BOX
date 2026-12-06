const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { all, run, get, initDB } = require('./db');
const { getNeonClient, initNeonTables } = require('./neon-helper');

async function ensureAuditSyncColumns(client, tableName) {
  await client.query(`ALTER TABLE ${tableName} ADD COLUMN IF NOT EXISTS sync_key VARCHAR(128);`).catch(() => {});
  await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${tableName}_sync_key ON ${tableName}(sync_key);`).catch(() => {});
}

async function syncToNeon() {
  await initDB();

  const users = await all('SELECT id, name, student_id, email, password_hash, role, department_id, year, phone, COALESCE(notif_email, 1) as notif_email, COALESCE(notif_status, 1) as notif_status, created_at, updated_at FROM users ORDER BY id ASC');
  const departments = await all('SELECT * FROM departments ORDER BY id ASC');
  const staffList = await all('SELECT * FROM staff ORDER BY id ASC');
  const regLogs = await all('SELECT id, user_id, user_name, student_id, email, role, department_name, year, phone, ip_address, user_agent, created_at FROM registration_logs ORDER BY id ASC');
  const loginLogs = await all('SELECT id, user_id, user_name, email, role, ip_address, user_agent, created_at FROM login_logs ORDER BY id ASC');
  const profileLogs = await all('SELECT id, user_id, old_name, new_name, old_email, new_email, old_phone, new_phone, change_summary, created_at FROM user_profile_history ORDER BY id ASC');
  const complaints = await all('SELECT * FROM complaints ORDER BY id ASC');
  const complaintAttachments = await all('SELECT * FROM complaint_attachments ORDER BY id ASC');
  const complaintUpdates = await all('SELECT * FROM complaint_updates ORDER BY id ASC');
  const resolutions = await all('SELECT * FROM resolutions ORDER BY id ASC');
  const feedbackList = await all('SELECT * FROM feedback ORDER BY id ASC');

  console.log(
    `Local SQLite totals: ${users.length} users, ${departments.length} departments, ${staffList.length} staff, ` +
    `${regLogs.length} registration logs, ${loginLogs.length} login logs, ${profileLogs.length} profile change logs, ` +
    `${complaints.length} complaints, ${complaintUpdates.length} issue updates/comments.`
  );

  const client = getNeonClient();
  if (!client) {
    console.error('❌ Cannot sync: NEON_DATABASE_URL (or DATABASE_URL) is missing in .env');
    return;
  }

  try {
    await client.connect();
    console.log('✅ Connected to Neon PostgreSQL Cloud Database');

    await initNeonTables(client);

    // Ensure deduplication sync_key columns exist on audit log tables
    await ensureAuditSyncColumns(client, 'registration_logs');
    await ensureAuditSyncColumns(client, 'login_logs');
    await ensureAuditSyncColumns(client, 'user_profile_history');

    // 1. Users (`users`) - bi-directional sync
    for (const u of users) {
      await client.query(
        `INSERT INTO users (name, student_id, email, password_hash, role, department_id, year, phone, notif_email, notif_status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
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
           updated_at = EXCLUDED.updated_at`,
        [
          u.name,
          u.student_id || null,
          u.email,
          u.password_hash || null,
          u.role,
          u.department_id || null,
          u.year || null,
          u.phone || null,
          u.notif_email !== undefined ? u.notif_email : 1,
          u.notif_status !== undefined ? u.notif_status : 1,
          u.created_at,
          u.updated_at
        ]
      );
    }

    // Restore any users from Neon DB into local SQLite if missing
    try {
      const cloudUsersRes = await client.query(`SELECT * FROM users;`);
      for (const cu of cloudUsersRes.rows) {
        if (!cu.email || !cu.password_hash) continue;
        const localUser = await get(`SELECT id FROM users WHERE LOWER(email) = LOWER(?)`, [cu.email]);
        if (!localUser) {
          await run(
            `INSERT INTO users (name, student_id, email, password_hash, role, department_id, year, phone, notif_email, notif_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              cu.name,
              cu.student_id || null,
              cu.email,
              cu.password_hash,
              cu.role || 'student',
              cu.department_id || null,
              cu.year || null,
              cu.phone || null,
              cu.notif_email !== undefined && cu.notif_email !== null ? cu.notif_email : 1,
              cu.notif_status !== undefined && cu.notif_status !== null ? cu.notif_status : 1
            ]
          ).catch(() => {});
        }
      }
    } catch (e) {
      console.warn('Notice: Could not restore cloud users to local cache:', e.message);
    }

    // 2. Departments (`departments`)
    await client.query(`
      CREATE TABLE IF NOT EXISTS departments (
        id INT PRIMARY KEY,
        name VARCHAR(255) UNIQUE NOT NULL,
        description TEXT,
        status VARCHAR(50) DEFAULT 'Active',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    for (const d of departments) {
      await client.query(
        `INSERT INTO departments (id, name, description, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (name) DO UPDATE SET
           description = EXCLUDED.description,
           status = EXCLUDED.status,
           updated_at = EXCLUDED.updated_at`,
        [d.id, d.name, d.description || '', d.status || 'Active', d.created_at, d.updated_at]
      );
    }

    // 3. Staff (`staff`)
    await client.query(`
      CREATE TABLE IF NOT EXISTS staff (
        id INT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        phone VARCHAR(50),
        department_id INT,
        role VARCHAR(255) NOT NULL,
        status VARCHAR(50) DEFAULT 'Active',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    for (const s of staffList) {
      await client.query(
        `INSERT INTO staff (id, name, email, phone, department_id, role, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (email) DO UPDATE SET
           name = EXCLUDED.name,
           phone = EXCLUDED.phone,
           department_id = EXCLUDED.department_id,
           role = EXCLUDED.role,
           status = EXCLUDED.status,
           updated_at = EXCLUDED.updated_at`,
        [s.id, s.name, s.email, s.phone || null, s.department_id || null, s.role, s.status || 'Active', s.created_at, s.updated_at]
      );
    }

    // 4. Registration Audit Logs (`registration_logs`) - deduplicated
    for (const r of regLogs) {
      const syncKey = `sqlite:reg:${r.id}`;
      const existing = await client.query(
        `SELECT 1 FROM registration_logs WHERE sync_key = $1 OR (LOWER(email) = LOWER($2) AND created_at = $3) LIMIT 1`,
        [syncKey, r.email || '', r.created_at]
      );
      if (existing.rowCount === 0) {
        await client.query(
          `INSERT INTO registration_logs (user_id, user_name, student_id, email, role, department_name, year, phone, ip_address, user_agent, created_at, sync_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (sync_key) DO NOTHING`,
          [
            r.user_id,
            r.user_name || '',
            r.student_id || null,
            r.email || '',
            r.role || 'student',
            r.department_name || null,
            r.year || null,
            r.phone || null,
            r.ip_address || '',
            r.user_agent || '',
            r.created_at,
            syncKey
          ]
        );
      }
    }

    // 5. Login Audit Logs (`login_logs`) - deduplicated
    for (const l of loginLogs) {
      const syncKey = `sqlite:login:${l.id}`;
      const existing = await client.query(
        `SELECT 1 FROM login_logs WHERE sync_key = $1 OR (user_id = $2 AND LOWER(email) = LOWER($3) AND created_at = $4) LIMIT 1`,
        [syncKey, l.user_id, l.email || '', l.created_at]
      );
      if (existing.rowCount === 0) {
        await client.query(
          `INSERT INTO login_logs (user_id, user_name, email, role, ip_address, user_agent, created_at, sync_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (sync_key) DO NOTHING`,
          [
            l.user_id,
            l.user_name || '',
            l.email || '',
            l.role || 'student',
            l.ip_address || '',
            l.user_agent || '',
            l.created_at,
            syncKey
          ]
        );
      }
    }

    // 6. User Profile Edit History (`user_profile_history`) - deduplicated
    for (const p of profileLogs) {
      const syncKey = `sqlite:profile:${p.id}`;
      const existing = await client.query(
        `SELECT 1 FROM user_profile_history WHERE sync_key = $1 OR (user_id = $2 AND change_summary = $3 AND created_at = $4) LIMIT 1`,
        [syncKey, p.user_id, p.change_summary || '', p.created_at]
      );
      if (existing.rowCount === 0) {
        await client.query(
          `INSERT INTO user_profile_history (user_id, old_name, new_name, old_email, new_email, old_phone, new_phone, change_summary, created_at, sync_key)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (sync_key) DO NOTHING`,
          [
            p.user_id,
            p.old_name || null,
            p.new_name || null,
            p.old_email || null,
            p.new_email || null,
            p.old_phone || null,
            p.new_phone || null,
            p.change_summary || '',
            p.created_at,
            syncKey
          ]
        );
      }
    }

    // 7. Complaints (`complaints`)
    await client.query(`
      CREATE TABLE IF NOT EXISTS complaints (
        id INT PRIMARY KEY,
        complaint_number VARCHAR(100) UNIQUE NOT NULL,
        student_id INT NOT NULL,
        title VARCHAR(255) NOT NULL,
        category VARCHAR(255) NOT NULL,
        description TEXT NOT NULL,
        location VARCHAR(255) NOT NULL,
        priority VARCHAR(50) DEFAULT 'Medium',
        status VARCHAR(50) DEFAULT 'Submitted',
        department_id INT,
        assigned_staff_id INT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        resolved_at TIMESTAMP,
        closed_at TIMESTAMP
      );
    `);

    for (const c of complaints) {
      await client.query(
        `INSERT INTO complaints (id, complaint_number, student_id, title, category, description, location, priority, status, department_id, assigned_staff_id, created_at, updated_at, resolved_at, closed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         ON CONFLICT (complaint_number) DO UPDATE SET
           student_id = EXCLUDED.student_id,
           title = EXCLUDED.title,
           category = EXCLUDED.category,
           description = EXCLUDED.description,
           location = EXCLUDED.location,
           priority = EXCLUDED.priority,
           status = EXCLUDED.status,
           department_id = EXCLUDED.department_id,
           assigned_staff_id = EXCLUDED.assigned_staff_id,
           updated_at = EXCLUDED.updated_at,
           resolved_at = EXCLUDED.resolved_at,
           closed_at = EXCLUDED.closed_at`,
        [
          c.id,
          c.complaint_number,
          c.student_id,
          c.title,
          c.category,
          c.description,
          c.location,
          c.priority || 'Medium',
          c.status || 'Submitted',
          c.department_id || null,
          c.assigned_staff_id || null,
          c.created_at,
          c.updated_at,
          c.resolved_at || null,
          c.closed_at || null
        ]
      );
    }

    // 8. Complaint Attachments (`complaint_attachments`)
    await client.query(`
      CREATE TABLE IF NOT EXISTS complaint_attachments (
        id INT PRIMARY KEY,
        complaint_id INT NOT NULL,
        file_name VARCHAR(255) NOT NULL,
        file_url TEXT NOT NULL,
        file_type VARCHAR(100),
        file_size INT,
        uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    for (const a of complaintAttachments) {
      await client.query(
        `INSERT INTO complaint_attachments (id, complaint_id, file_name, file_url, file_type, file_size, uploaded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO NOTHING`,
        [a.id, a.complaint_id, a.file_name, a.file_url, a.file_type || null, a.file_size || null, a.uploaded_at]
      );
    }

    // 9. Complaint Updates (`complaint_updates`)
    await client.query(`
      CREATE TABLE IF NOT EXISTS complaint_updates (
        id INT PRIMARY KEY,
        complaint_id INT NOT NULL,
        user_id INT,
        user_name VARCHAR(255),
        user_role VARCHAR(50),
        status VARCHAR(50),
        comment TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    for (const cu of complaintUpdates) {
      await client.query(
        `INSERT INTO complaint_updates (id, complaint_id, user_id, user_name, user_role, status, comment, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET
           comment = EXCLUDED.comment,
           status = EXCLUDED.status`,
        [
          cu.id,
          cu.complaint_id,
          cu.user_id || null,
          cu.user_name || '',
          cu.user_role || '',
          cu.status || '',
          cu.comment || '',
          cu.created_at
        ]
      );
    }

    // 10. Resolutions (`resolutions`)
    await client.query(`
      CREATE TABLE IF NOT EXISTS resolutions (
        id INT PRIMARY KEY,
        complaint_id INT UNIQUE NOT NULL,
        resolved_by VARCHAR(255) NOT NULL,
        description TEXT NOT NULL,
        attachment_url TEXT,
        resolved_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    for (const resRow of resolutions) {
      await client.query(
        `INSERT INTO resolutions (id, complaint_id, resolved_by, description, attachment_url, resolved_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (complaint_id) DO UPDATE SET
           resolved_by = EXCLUDED.resolved_by,
           description = EXCLUDED.description,
           attachment_url = EXCLUDED.attachment_url,
           resolved_at = EXCLUDED.resolved_at`,
        [resRow.id, resRow.complaint_id, resRow.resolved_by, resRow.description, resRow.attachment_url || null, resRow.resolved_at]
      );
    }

    // 11. Feedback (`feedback`)
    await client.query(`
      CREATE TABLE IF NOT EXISTS feedback (
        id INT PRIMARY KEY,
        complaint_id INT UNIQUE NOT NULL,
        student_id INT NOT NULL,
        rating INT NOT NULL,
        comment TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    for (const fb of feedbackList) {
      await client.query(
        `INSERT INTO feedback (id, complaint_id, student_id, rating, comment, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (complaint_id) DO UPDATE SET
           rating = EXCLUDED.rating,
           comment = EXCLUDED.comment`,
        [fb.id, fb.complaint_id, fb.student_id, fb.rating, fb.comment || '', fb.created_at]
      );
    }

    const userCountRes = await client.query('SELECT COUNT(*) FROM users;');
    const regCountRes = await client.query('SELECT COUNT(*) FROM registration_logs;');
    const logCountRes = await client.query('SELECT COUNT(*) FROM login_logs;');
    const profileCountRes = await client.query('SELECT COUNT(*) FROM user_profile_history;');
    const complaintCountRes = await client.query('SELECT COUNT(*) FROM complaints;');
    const updateCountRes = await client.query('SELECT COUNT(*) FROM complaint_updates;');

    console.log('✅ Successfully synced all tables to Neon.tech PostgreSQL Cloud DB!');
    console.log(`✅ Registered Members: ${userCountRes.rows[0].count}`);
    console.log(`✅ Registration History Logs: ${regCountRes.rows[0].count}`);
    console.log(`✅ Login Audit Logs: ${logCountRes.rows[0].count}`);
    console.log(`✅ Profile Change Logs: ${profileCountRes.rows[0].count}`);
    console.log(`✅ Complaints: ${complaintCountRes.rows[0].count}`);
    console.log(`✅ Issue Messages / Updates: ${updateCountRes.rows[0].count}`);
  } finally {
    await client.end().catch(() => {});
  }
}

module.exports = { syncToNeon };

if (require.main === module) {
  syncToNeon().catch(err => console.error('Sync failed:', err));
}
