const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const { get, run, all, isPostgres } = require('../db');
const { authenticateToken, JWT_SECRET } = require('../middleware/auth');
const {
  saveRegistrationToNeon,
  saveLoginToNeon,
  getUserFromNeonByEmail,
  syncUserToNeon
} = require('../neon-helper');

const router = express.Router();

// Helper to extract IP
function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || '127.0.0.1';
}

// Student Registration
router.post('/register', async (req, res) => {
  try {
    const { name, student_id, email, password, department_id, year, phone } = req.body;

    if (!name || !student_id || !email || !password || !department_id || !year) {
      return res.status(400).json({ error: 'All required fields (name, student_id, email, password, department, year) must be provided.' });
    }

    const cleanName = name.trim();
    const cleanStudentId = student_id.trim();
    const cleanEmail = email.trim().toLowerCase();
    const cleanPassword = password.trim();

    // Email format validation
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanEmail)) {
      return res.status(400).json({ error: 'Invalid email format.' });
    }

    if (cleanPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }

    // Check duplicate student_id or email (case-insensitive)
    const existingStudentId = await get(`SELECT id FROM users WHERE LOWER(student_id) = LOWER(?)`, [cleanStudentId]);
    if (existingStudentId) {
      return res.status(400).json({ error: 'Student ID is already registered.' });
    }

    const existingEmail = await get(`SELECT id FROM users WHERE LOWER(email) = LOWER(?)`, [cleanEmail]);
    if (existingEmail) {
      return res.status(400).json({ error: 'Email is already registered.' });
    }

    const password_hash = await bcrypt.hash(cleanPassword, 10);

    const result = await run(
      `INSERT INTO users (name, student_id, email, password_hash, role, department_id, year, phone) 
       VALUES (?, ?, ?, ?, 'student', ?, ?, ?)`,
      [cleanName, cleanStudentId, cleanEmail, password_hash, department_id, year, phone ? phone.trim() : null]
    );

    const newUser = await get(
      `SELECT u.id, u.name, u.student_id, u.email, u.password_hash, u.role, u.department_id, d.name as department_name, u.year, u.phone,
              COALESCE(u.notif_email, 1) as notif_email, COALESCE(u.notif_status, 1) as notif_status
       FROM users u LEFT JOIN departments d ON u.department_id = d.id WHERE u.id = ?`,
      [result.lastID]
    );

    // Record Permanent Audit Log for new student registration in registration_logs
    const ip_address = getClientIp(req);
    const user_agent = req.headers['user-agent'] || 'Unknown';

    await run(
      `INSERT INTO registration_logs (user_id, user_name, student_id, email, role, department_name, year, phone, ip_address, user_agent)
       VALUES (?, ?, ?, ?, 'student', ?, ?, ?, ?, ?)`,
      [newUser.id, newUser.name, newUser.student_id, newUser.email, newUser.department_name || null, newUser.year || null, newUser.phone || null, ip_address, user_agent]
    );

    // Also record initial login audit entry
    await run(
      `INSERT INTO login_logs (user_id, user_name, email, role, ip_address, user_agent) VALUES (?, ?, ?, 'student', ?, ?)`,
      [newUser.id, newUser.name, newUser.email, ip_address, user_agent]
    );

    if (!isPostgres()) {
      try {
        await saveRegistrationToNeon(newUser, ip_address, user_agent);
      } catch (neonErr) {
        if (neonErr.code === 'USER_ALREADY_EXISTS') {
          await run(`DELETE FROM login_logs WHERE user_id = ?`, [newUser.id]);
          await run(`DELETE FROM registration_logs WHERE user_id = ?`, [newUser.id]);
          await run(`DELETE FROM users WHERE id = ?`, [newUser.id]);
          return res.status(409).json({ error: 'Email or Student ID is already registered.' });
        }

        console.error('Student registration was saved locally, but Neon sync failed:', neonErr.message);
      }
    }

    const token = jwt.sign(
      { id: newUser.id, name: newUser.name, email: newUser.email, role: newUser.role },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    const { password_hash: _removedHash, ...safeUser } = newUser;

    res.status(201).json({
      message: 'Student registered successfully',
      token,
      user: safeUser
    });
  } catch (err) {
    console.error('Registration error:', err);
    res.status(500).json({ error: 'Internal server error during registration.' });
  }
});

// Login (Student or Admin - accepts College Email ID)
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'College email ID and password are required.' });
    }

    const identifier = String(email).trim().toLowerCase();
    const cleanPassword = String(password).trim();

    // Query supports logging in via College Email ID only (case-insensitive)
    let user = await get(
      `SELECT * FROM users WHERE LOWER(email) = ?`,
      [identifier]
    );

    let isMatch = user && user.password_hash
      ? await bcrypt.compare(cleanPassword, user.password_hash)
      : false;

    // Fallback to Neon Cloud DB if running on SQLite and user is missing or password was updated in cloud
    if (!isPostgres() && (!user || !isMatch) && typeof getUserFromNeonByEmail === 'function') {
      const neonUser = await getUserFromNeonByEmail(identifier);
      if (neonUser && neonUser.password_hash) {
        const neonMatch = await bcrypt.compare(cleanPassword, neonUser.password_hash);
        if (neonMatch) {
          isMatch = true;
          if (!user) {
            try {
              const insertRes = await run(
                `INSERT INTO users (name, student_id, email, password_hash, role, department_id, year, phone, notif_email, notif_status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  neonUser.name,
                  neonUser.student_id || null,
                  neonUser.email,
                  neonUser.password_hash,
                  neonUser.role || 'student',
                  neonUser.department_id || null,
                  neonUser.year || null,
                  neonUser.phone || null,
                  neonUser.notif_email !== undefined ? neonUser.notif_email : 1,
                  neonUser.notif_status !== undefined ? neonUser.notif_status : 1
                ]
              );
              user = await get(`SELECT * FROM users WHERE id = ?`, [insertRes.lastID]);
            } catch (restoreErr) {
              user = neonUser;
            }
          } else {
            await run(
              `UPDATE users SET name = ?, password_hash = ?, phone = ?, department_id = ?, year = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
              [neonUser.name, neonUser.password_hash, neonUser.phone || user.phone, neonUser.department_id || user.department_id, neonUser.year || user.year, user.id]
            ).catch(() => {});
            user = (await get(`SELECT * FROM users WHERE id = ?`, [user.id])) || neonUser;
          }
        }
      }
    }

    if (!user || !isMatch) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }

    // Get department name if applicable
    let department_name = null;
    if (user.department_id) {
      const dept = await get(`SELECT name FROM departments WHERE id = ?`, [user.department_id]);
      if (dept) department_name = dept.name;
    }

    const userPayload = {
      id: user.id,
      name: user.name,
      student_id: user.student_id,
      email: user.email,
      role: user.role,
      department_id: user.department_id,
      department_name,
      year: user.year,
      phone: user.phone,
      notif_email: user.notif_email !== undefined && user.notif_email !== null ? user.notif_email : 1,
      notif_status: user.notif_status !== undefined && user.notif_status !== null ? user.notif_status : 1
    };

    const token = jwt.sign(
      { id: user.id, name: user.name, email: user.email, role: user.role },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    // Record Audit Log Entry
    const ip_address = getClientIp(req);
    const user_agent = req.headers['user-agent'] || 'Unknown';
    await run(
      `INSERT INTO login_logs (user_id, user_name, email, role, ip_address, user_agent) VALUES (?, ?, ?, ?, ?, ?)`,
      [user.id, user.name, user.email, user.role, ip_address, user_agent]
    );

    // Asynchronously save login audit log to Neon Cloud Database (NEON_DATABASE_URL)
    if (!isPostgres()) {
      saveLoginToNeon(user, ip_address, user_agent).catch(err => {
        console.error('Non-blocking Neon DB login log failed:', err.message);
      });
    }

    res.json({
      message: 'Login successful',
      token,
      user: userPayload
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Internal server error during login.' });
  }
});

// Current User Details
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const user = await get(
      `SELECT u.id, u.name, u.student_id, u.email, u.role, u.department_id, d.name as department_name, u.year, u.phone,
              COALESCE(u.notif_email, 1) as notif_email, COALESCE(u.notif_status, 1) as notif_status
       FROM users u LEFT JOIN departments d ON u.department_id = d.id WHERE u.id = ?`,
      [req.user.id]
    );

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.json({ user });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch user details' });
  }
});

// Current User Login History
router.get('/login-history', authenticateToken, async (req, res) => {
  try {
    const logs = await all(
      `SELECT * FROM login_logs WHERE user_id = ? ORDER BY created_at DESC`,
      [req.user.id]
    );

    const totalLogins = logs.length;
    const todayStr = new Date().toISOString().split('T')[0];
    const todayLogins = logs.filter(l => l.created_at && l.created_at.startsWith(todayStr)).length;

    res.json({
      logs,
      totalLogins,
      todayLogins
    });
  } catch (err) {
    console.error('Fetch student login history error:', err);
    res.status(500).json({ error: 'Failed to fetch login history.' });
  }
});

// Update Current User Profile (no re-registration needed!)
router.put('/profile', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const { name, email, phone, department_id, year, password, currentPassword, notif_email, notif_status } = req.body;

    const user = await get(`SELECT * FROM users WHERE id = ?`, [userId]);
    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    // Email duplicate check if email changed (case-insensitive)
    if (email && email.trim()) {
      const cleanEmail = email.trim().toLowerCase();
      if (cleanEmail !== user.email.toLowerCase()) {
        const existing = await get(`SELECT id FROM users WHERE LOWER(email) = ? AND id != ?`, [cleanEmail, userId]);
        if (existing) {
          return res.status(400).json({ error: 'Email address is already in use by another user.' });
        }
      }
    }

    let password_hash = user.password_hash;
    if (password && typeof password === 'string' && password.trim().length > 0) {
      const cleanNewPass = password.trim();
      if (cleanNewPass.length < 6) {
        return res.status(400).json({ error: 'New password must be at least 6 characters long.' });
      }
      if (!currentPassword) {
        return res.status(400).json({ error: 'Current password is required.' });
      }
      const isMatch = await bcrypt.compare(String(currentPassword).trim(), user.password_hash);
      if (!isMatch) {
        return res.status(400).json({ error: 'Current password is incorrect.' });
      }
      password_hash = await bcrypt.hash(cleanNewPass, 10);
    }

    const updatedName = name && name.trim() ? name.trim() : user.name;
    const updatedEmail = email && email.trim() ? email.trim().toLowerCase() : user.email;
    const updatedPhone = phone !== undefined ? (phone ? String(phone).trim() : null) : user.phone;
    const updatedDept = department_id !== undefined ? department_id : user.department_id;
    const updatedYear = year !== undefined ? year : user.year;
    const updatedNotifEmail = notif_email !== undefined ? (notif_email ? 1 : 0) : (user.notif_email !== undefined && user.notif_email !== null ? user.notif_email : 1);
    const updatedNotifStatus = notif_status !== undefined ? (notif_status ? 1 : 0) : (user.notif_status !== undefined && user.notif_status !== null ? user.notif_status : 1);

    await run(
      `UPDATE users SET name = ?, email = ?, phone = ?, department_id = ?, year = ?, password_hash = ?, notif_email = ?, notif_status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [updatedName, updatedEmail, updatedPhone, updatedDept, updatedYear, password_hash, updatedNotifEmail, updatedNotifStatus, userId]
    );

    // Record permanent profile change history
    const changes = [];
    if (user.name !== updatedName) changes.push(`Name: '${user.name}' -> '${updatedName}'`);
    if (user.email !== updatedEmail) changes.push(`Email: '${user.email}' -> '${updatedEmail}'`);
    if (user.phone !== updatedPhone) changes.push(`Phone: '${user.phone || ''}' -> '${updatedPhone || ''}'`);
    if (password && typeof password === 'string' && password.trim().length > 0) changes.push('Password updated');

    if (changes.length > 0) {
      await run(
        `INSERT INTO user_profile_history (user_id, old_name, new_name, old_email, new_email, old_phone, new_phone, change_summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, user.name, updatedName, user.email, updatedEmail, user.phone || null, updatedPhone || null, changes.join(', ')]
      );
    }

    const updatedUser = await get(
      `SELECT u.id, u.name, u.student_id, u.email, u.role, u.department_id, d.name as department_name, u.year, u.phone,
              COALESCE(u.notif_email, 1) as notif_email, COALESCE(u.notif_status, 1) as notif_status
       FROM users u LEFT JOIN departments d ON u.department_id = d.id WHERE u.id = ?`,
      [userId]
    );

    if (!isPostgres() && typeof syncUserToNeon === 'function') {
      syncUserToNeon({ ...updatedUser, password_hash }, user.email).catch((err) => {
        console.error('Non-blocking Neon profile sync failed:', err.message);
      });
    }

    const token = jwt.sign(
      { id: updatedUser.id, name: updatedUser.name, email: updatedUser.email, role: updatedUser.role },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      message: 'Profile updated successfully',
      token,
      user: updatedUser
    });
  } catch (err) {
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'Failed to update profile.' });
  }
});

// Logout
router.post('/logout', (req, res) => {
  res.json({ message: 'Logged out successfully' });
});

function hashResetToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function resolveFrontendUrl(req) {
  if (process.env.FRONTEND_URL && process.env.FRONTEND_URL.trim()) {
    return process.env.FRONTEND_URL.trim().replace(/\/$/, '');
  }
  if (req.headers.origin && /^https?:\/\//i.test(req.headers.origin)) {
    return req.headers.origin.replace(/\/$/, '');
  }
  const host = req.get('host');
  if (host) {
    return `${req.protocol || 'http'}://${host}`;
  }
  return 'http://localhost:3000';
}

// Forgot Password - always returns a generic response to prevent account enumeration
router.post('/forgot-password', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const genericMessage = 'If an account exists for that email, a password reset link has been sent.';

    if (!email) {
      return res.status(400).json({ error: 'Please enter your college email address.' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    let user = await get(`SELECT * FROM users WHERE LOWER(email) = ?`, [email]);

    // If running on local SQLite and user was registered in Neon, restore locally first
    if (!user && !isPostgres() && typeof getUserFromNeonByEmail === 'function') {
      const neonUser = await getUserFromNeonByEmail(email);
      if (neonUser) {
        try {
          const insertRes = await run(
            `INSERT INTO users (name, student_id, email, password_hash, role, department_id, year, phone, notif_email, notif_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              neonUser.name,
              neonUser.student_id || null,
              neonUser.email,
              neonUser.password_hash || '',
              neonUser.role || 'student',
              neonUser.department_id || null,
              neonUser.year || null,
              neonUser.phone || null,
              neonUser.notif_email !== undefined ? neonUser.notif_email : 1,
              neonUser.notif_status !== undefined ? neonUser.notif_status : 1
            ]
          );
          user = await get(`SELECT * FROM users WHERE id = ?`, [insertRes.lastID]);
        } catch {
          user = null;
        }
      }
    }

    if (!user) {
      return res.json({ message: genericMessage });
    }

    await run(
      `UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP WHERE user_id = ? AND used_at IS NULL`,
      [user.id]
    );

    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashResetToken(token);
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    await run(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)`,
      [user.id, tokenHash, expiresAt]
    );

    const resetUrl = `${resolveFrontendUrl(req)}/reset-password/${token}`;

    const brevoApiKey = (process.env.BREVO_API_KEY || '').trim();
    const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
    const smtpHost = (process.env.SMTP_HOST || '').trim();
    const smtpUser = (process.env.SMTP_USER || '').trim();
    const smtpPass = (process.env.SMTP_PASSWORD || '').replace(/\s+/g, '');
    const smtpFrom = (process.env.SMTP_FROM || smtpUser || '').trim();
    const hasRealSmtp =
      Boolean(smtpHost && smtpUser && smtpPass) &&
      !smtpUser.includes('your-email@') &&
      !smtpPass.includes('your-app-password');

    const isLocalDev = process.env.NODE_ENV !== 'production' && process.env.RENDER !== 'true';

    if (!brevoApiKey && !resendApiKey && !hasRealSmtp) {
      if (isLocalDev) {
        console.log(`ℹ️ [Local Dev] Email provider not configured. Reset link for ${user.email}: ${resetUrl}`);
        return res.json({
          message: 'Email provider is not configured locally. Use the development reset link below.',
          devResetUrl: resetUrl
        });
      }
      console.error('Password reset email failed: Configure BREVO_API_KEY, RESEND_API_KEY, or SMTP environment variables.');
      return res.status(503).json({
        error: 'Password reset email service is not configured yet. Please contact the administrator.'
      });
    }

    const emailSubject = 'Reset your College Complaint Box password';
    const emailText = `Hello ${user.name},\n\nWe received a request to reset your password for the College Complaint Management System.\n\nOpen this link to set a new password (valid for 1 hour):\n${resetUrl}\n\nIf you did not request this, you can safely ignore this email.`;
    const emailHtml = `
        <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; background: #ffffff;">
          <h2 style="color: #1e3a8a; margin-top: 0;">College Complaint Box</h2>
          <p style="color: #334155;">Hello <strong>${user.name}</strong>,</p>
          <p style="color: #334155; line-height: 1.6;">We received a request to reset your account password. Click the button below to choose a new password:</p>
          <p style="margin: 24px 0;">
            <a href="${resetUrl}" style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; padding: 12px 24px; border-radius: 8px; font-weight: bold;">Reset Password</a>
          </p>
          <p style="color: #64748b; font-size: 13px;">This link expires in 1 hour. If you didn't request a password reset, you can safely ignore this email.</p>
        </div>
      `;

    try {
      if (brevoApiKey) {
        const senderEmail = (process.env.BREVO_SENDER_EMAIL || smtpUser || '').trim();
        const senderName = (process.env.BREVO_SENDER_NAME || 'College Complaint Box').trim();
        if (!senderEmail) {
          throw new Error('BREVO_SENDER_EMAIL or SMTP_USER is required when using BREVO_API_KEY.');
        }
        const brevoRes = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: {
            'api-key': brevoApiKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            sender: { name: senderName, email: senderEmail },
            to: [{ email: user.email, name: user.name }],
            subject: emailSubject,
            textContent: emailText,
            htmlContent: emailHtml
          })
        });
        if (!brevoRes.ok) {
          const errBody = await brevoRes.text();
          throw new Error(`Brevo API error (${brevoRes.status}): ${errBody}`);
        }
      } else if (resendApiKey) {
        const resendRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${resendApiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            from: process.env.RESEND_FROM || smtpFrom || 'College Complaint Box <onboarding@resend.dev>',
            to: [user.email],
            subject: emailSubject,
            text: emailText,
            html: emailHtml
          })
        });
        if (!resendRes.ok) {
          const errBody = await resendRes.text();
          throw new Error(`Resend API error (${resendRes.status}): ${errBody}`);
        }
      } else {
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: Number(process.env.SMTP_PORT || 587),
          secure: String(process.env.SMTP_SECURE || 'false').trim() === 'true',
          connectionTimeout: 10000,
          greetingTimeout: 10000,
          socketTimeout: 15000,
          auth: {
            user: smtpUser,
            pass: smtpPass
          }
        });

        await transporter.sendMail({
          from: smtpFrom,
          to: user.email,
          subject: emailSubject,
          text: emailText,
          html: emailHtml
        });
      }
    } catch (mailErr) {
      console.error('Password reset email delivery error:', mailErr.code || '', mailErr.message);
      if (isLocalDev) {
        return res.json({
          message: `Email delivery failed (${mailErr.message}). Use the local development reset link below to continue testing.`,
          devResetUrl: resetUrl
        });
      }
      if (mailErr.code === 'EAUTH') {
        return res.status(500).json({
          error: 'Email authentication failed. Verify SMTP_USER and your 16-character Gmail App Password.'
        });
      }
      if (['ETIMEDOUT', 'ESOCKET', 'ECONNREFUSED', 'ENETUNREACH'].includes(mailErr.code)) {
        return res.status(503).json({
          error: 'Mail server connection blocked or timed out (Render free tier blocks SMTP ports; configure RESEND_API_KEY for HTTPS email delivery).'
        });
      }
      return res.status(500).json({ error: 'Failed to send password reset email.' });
    }

    res.json({ message: genericMessage });
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Failed to process password reset request.' });
  }
});

// Validate Reset Password Token
router.get('/reset-password/:token', async (req, res) => {
  try {
    const tokenHash = hashResetToken(req.params.token);
    const reset = await get(
      `SELECT id, expires_at, used_at FROM password_reset_tokens WHERE token_hash = ?`,
      [tokenHash]
    );

    if (!reset || reset.used_at || new Date(reset.expires_at).getTime() <= Date.now()) {
      return res.status(400).json({ error: 'This password reset link is invalid or has expired.' });
    }

    res.json({ valid: true });
  } catch (err) {
    console.error('Validate reset token error:', err);
    res.status(500).json({ error: 'Failed to validate password reset link.' });
  }
});

// Reset Password with Token
router.post('/reset-password/:token', async (req, res) => {
  try {
    const password = String(req.body.password || '').trim();
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters long.' });
    }

    const tokenHash = hashResetToken(req.params.token);
    const reset = await get(
      `SELECT * FROM password_reset_tokens WHERE token_hash = ?`,
      [tokenHash]
    );

    if (!reset || reset.used_at || new Date(reset.expires_at).getTime() <= Date.now()) {
      return res.status(400).json({ error: 'This password reset link is invalid or has expired.' });
    }

    const user = await get(`SELECT * FROM users WHERE id = ?`, [reset.user_id]);
    if (!user) {
      return res.status(404).json({ error: 'Account not found.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    await run(
      `UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [passwordHash, reset.user_id]
    );
    await run(
      `UPDATE password_reset_tokens SET used_at = CURRENT_TIMESTAMP WHERE user_id = ? OR id = ?`,
      [reset.user_id, reset.id]
    );
    await run(
      `INSERT INTO user_profile_history (user_id, old_name, new_name, old_email, new_email, old_phone, new_phone, change_summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [user.id, user.name, user.name, user.email, user.email, user.phone || null, user.phone || null, 'Password reset via email link']
    );

    if (!isPostgres() && typeof syncUserToNeon === 'function') {
      syncUserToNeon({ ...user, password_hash: passwordHash }, user.email).catch((err) => {
        console.error('Non-blocking Neon password reset sync failed:', err.message);
      });
    }

    res.json({ message: 'Password reset successfully. You can now sign in with your new password.' });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Failed to reset password.' });
  }
});

module.exports = router;
