const express = require('express');
const router = express.Router();
const bcrypt = require('bcrypt');
const pool = require('../config/connection');
const { authenticate, authorizeAdminOrAdminHead } = require('../middlewares/authMiddleware');

// Protect all admin routes for admin OR administration head
router.use(authenticate);
router.use(authorizeAdminOrAdminHead);

/**
 * Generates an 8-character random password containing numbers, lowercase, and uppercase letters.
 */
function generateRandomPassword(length = 8) {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let password = '';
  for (let i = 0; i < length; i++) {
    password += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return password;
}

/**
 * Audit Log Helper
 */
async function logAudit(action, performedBy, performedByName, details) {
  try {
    await pool.query(
      `INSERT INTO audit_logs (action, performed_by, performed_by_name, details)
       VALUES ($1, $2, $3, $4)`,
      [action, performedBy || null, performedByName || 'System', details || '']
    );
  } catch (err) {
    console.error('Audit log error:', err);
  }
}

// ---------------------------------------------------------
// USERS
// ---------------------------------------------------------

// GET all users with committee/startup membership details
router.get('/users', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        u.id, u.name, u.roll_number, u.email, u.role, u.is_active, u.created_at,
        c.id as committee_id, c.name as committee_name,
        s.id as startup_id, s.name as startup_name
      FROM users u
      LEFT JOIN committee_members cm ON cm.user_id = u.id
      LEFT JOIN committees c ON cm.committee_id = c.id
      LEFT JOIN startup_members sm ON sm.user_id = u.id
      LEFT JOIN startups s ON sm.startup_id = s.id
      ORDER BY u.created_at DESC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching users' });
  }
});

// PUT update user status (activate / deactivate)
router.put('/users/:id/status', async (req, res) => {
  const { id } = req.params;
  const { is_active } = req.body;
  try {
    const result = await pool.query(
      'UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2 RETURNING id, name, roll_number, is_active',
      [is_active, id]
    );
    await logAudit('TOGGLE_USER_STATUS', req.user.id, req.user.name, `Set user ${id} active status to ${is_active}`);
    res.json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error updating user status' });
  }
});

// PUT reassign user committee
router.put('/users/:id/reassign', async (req, res) => {
  const { id } = req.params;
  const { target_committee_id, role } = req.body;

  const validCommId = (target_committee_id && String(target_committee_id).trim() !== '') ? String(target_committee_id).trim() : null;

  try {
    // 1. Remove from current committee_members
    await pool.query('DELETE FROM committee_members WHERE user_id = $1', [id]);
    await pool.query('UPDATE committees SET head_id = NULL WHERE head_id = $1', [id]);

    // 2. Add to new committee if valid ID provided
    if (validCommId) {
      await pool.query(
        'INSERT INTO committee_members (committee_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [validCommId, id]
      );
    }

    // 3. Update user role if provided
    if (role) {
      await pool.query('UPDATE users SET role = $1 WHERE id = $2', [role, id]);
      if (role === 'committee_head' && validCommId) {
        await pool.query('UPDATE committees SET head_id = $1 WHERE id = $2', [id, validCommId]);
      }
    }

    await logAudit('REASSIGN_USER_COMMITTEE', req.user.id, req.user.name, `Reassigned user ${id} to committee ${validCommId || 'None'} with role ${role}`);
    res.json({ message: 'User reassigned successfully' });
  } catch (error) {
    console.error('Error reassigning user:', error);
    res.status(500).json({ error: error.message || 'Server error reassigning user' });
  }
});



// POST create or update a user (upsert to handle re-adding deleted/removed users)
router.post('/users', async (req, res) => {
  const { name, roll_number, email, role, password } = req.body;
  if (!name || !roll_number || !email || !role) {
    return res.status(400).json({ error: 'Name, roll_number, email, and role are required' });
  }

  const validRoles = ['admin', 'committee_head', 'committee_member', 'startup_leader', 'startup_member'];
  if (!validRoles.includes(role)) {
    return res.status(400).json({ error: 'Invalid role' });
  }

  const rollNum = String(roll_number).trim();
  const userEmail = String(email).trim().toLowerCase();

  try {
    const plainPassword = password || generateRandomPassword(8);
    const passwordHash = await bcrypt.hash(plainPassword, 10);
    
    // Check if user with roll_number or email exists
    const existing = await pool.query(
      'SELECT id FROM users WHERE roll_number = $1 OR LOWER(email) = $2',
      [rollNum, userEmail]
    );

    let userObj;
    if (existing.rows.length > 0) {
      // User exists, update record
      const updateRes = await pool.query(
        `UPDATE users 
         SET name = $1, roll_number = $2, email = $3, role = $4, password_hash = $5, is_active = true, updated_at = NOW()
         WHERE id = $6 RETURNING id, name, roll_number, email, role`,
        [name, rollNum, userEmail, role, passwordHash, existing.rows[0].id]
      );
      userObj = updateRes.rows[0];
      await logAudit('UPDATE_USER', req.user.id, req.user.name, `Updated user ${name} (${rollNum})`);
    } else {
      // Create new user with fallback if conflict occurs
      try {
        const insertRes = await pool.query(
          `INSERT INTO users (name, roll_number, email, role, password_hash) 
           VALUES ($1, $2, $3, $4, $5) RETURNING id, name, roll_number, email, role`,
          [name, rollNum, userEmail, role, passwordHash]
        );
        userObj = insertRes.rows[0];
      } catch (insertErr) {
        const fallbackRes = await pool.query(
          `UPDATE users 
           SET name = $1, email = $2, role = $3, password_hash = $4, is_active = true, updated_at = NOW()
           WHERE roll_number = $5 OR LOWER(email) = $6 RETURNING id, name, roll_number, email, role`,
          [name, userEmail, role, passwordHash, rollNum, userEmail]
        );
        if (fallbackRes.rows.length > 0) {
          userObj = fallbackRes.rows[0];
        } else {
          throw insertErr;
        }
      }
      await logAudit('CREATE_USER', req.user.id, req.user.name, `Created user ${name} (${rollNum}) as ${role}`);
    }

    res.status(201).json({
      ...userObj,
      generatedPassword: plainPassword
    });
  } catch (error) {
    console.error('Error creating/updating user:', error);
    res.status(500).json({ error: error.message || 'Server error creating or updating user' });
  }
});

// PUT update user password
router.put('/users/:id/password', async (req, res) => {
  const { id } = req.params;
  const { password } = req.body;

  try {
    const plainPassword = password || generateRandomPassword(8);
    const passwordHash = await bcrypt.hash(plainPassword, 10);

    const result = await pool.query(
      'UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2 RETURNING id, name, roll_number, email',
      [passwordHash, id]
    );

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    await logAudit('RESET_PASSWORD', req.user.id, req.user.name, `Reset password for user ID ${id}`);

    res.json({
      message: 'Password updated successfully',
      password: plainPassword,
      user: result.rows[0]
    });
  } catch (error) {
    console.error('Error resetting password:', error);
    res.status(500).json({ error: 'Server error updating password' });
  }
});

// DELETE user completely
router.delete('/users/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM committee_members WHERE user_id = $1', [req.params.id]);
    await pool.query('DELETE FROM startup_members WHERE user_id = $1', [req.params.id]);
    await pool.query('UPDATE committees SET head_id = NULL WHERE head_id = $1', [req.params.id]);
    await pool.query('UPDATE startups SET leader_id = NULL WHERE leader_id = $1', [req.params.id]);

    await pool.query('DELETE FROM users WHERE id = $1', [req.params.id]);
    await logAudit('DELETE_USER', req.user.id, req.user.name, `Deleted user ID ${req.params.id}`);

    res.json({ message: 'User deleted successfully' });
  } catch (error) {
    console.error('Error deleting user:', error);
    res.status(500).json({ error: 'Server error deleting user' });
  }
});

// ---------------------------------------------------------
// COMMITTEES & MEMBERS
// ---------------------------------------------------------

router.get('/committees', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT c.*, u.name as head_name, u.email as head_email,
             (SELECT COUNT(*) FROM committee_members cm WHERE cm.committee_id = c.id) as member_count
      FROM committees c 
      LEFT JOIN users u ON c.head_id = u.id 
      ORDER BY c.name ASC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching committees' });
  }
});

router.post('/committees', async (req, res) => {
  const { name, description, head_id } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required' });

  try {
    const result = await pool.query(
      'INSERT INTO committees (name, description, head_id) VALUES ($1, $2, $3) RETURNING *',
      [name, description, head_id || null]
    );
    await logAudit('CREATE_COMMITTEE', req.user.id, req.user.name, `Created committee ${name}`);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error creating committee' });
  }
});

router.delete('/committees/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM committees WHERE id = $1', [req.params.id]);
    await logAudit('DELETE_COMMITTEE', req.user.id, req.user.name, `Deleted committee ID ${req.params.id}`);
    res.json({ message: 'Committee deleted successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error deleting committee' });
  }
});

router.get('/committees/:id/members', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.name, u.roll_number, u.email, u.role, cm.joined_at
       FROM committee_members cm
       JOIN users u ON cm.user_id = u.id
       WHERE cm.committee_id = $1
       ORDER BY cm.joined_at DESC`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching committee members' });
  }
});

router.post('/committees/:id/members', async (req, res) => {
  const { id } = req.params;
  const { user_id } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });

  try {
    await pool.query(
      'INSERT INTO committee_members (committee_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [id, user_id]
    );

    const userRes = await pool.query('SELECT role FROM users WHERE id = $1', [user_id]);
    if (userRes.rows[0] && userRes.rows[0].role === 'committee_head') {
      await pool.query('UPDATE committees SET head_id = $1 WHERE id = $2', [user_id, id]);
    }

    res.status(201).json({ message: 'Member added to committee' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error adding member' });
  }
});

router.post('/committees/:id/bulk-members', async (req, res) => {
  const { id } = req.params;
  const { members } = req.body;

  if (!Array.isArray(members) || members.length === 0) {
    return res.status(400).json({ error: 'Valid members array is required' });
  }

  let addedCount = 0;
  let skippedCount = 0;

  for (const m of members) {
    if (!m.roll_number || !m.name) {
      skippedCount++;
      continue;
    }

    try {
      const rollNum = String(m.roll_number).trim();
      const name = String(m.name).trim();
      const email = m.email ? String(m.email).trim().toLowerCase() : `${rollNum.toLowerCase()}@ecell.org`;
      let userId;

      const existingUser = await pool.query(
        'SELECT id FROM users WHERE roll_number = $1 OR LOWER(email) = $2',
        [rollNum, email]
      );

      if (existingUser.rows.length > 0) {
        userId = existingUser.rows[0].id;
      } else {
        const passwordHash = await bcrypt.hash(rollNum, 10);
        const newUser = await pool.query(
          `INSERT INTO users (name, roll_number, email, role, password_hash)
           VALUES ($1, $2, $3, 'committee_member', $4) RETURNING id`,
          [name, rollNum, email, passwordHash]
        );
        userId = newUser.rows[0].id;
      }

      await pool.query(
        'INSERT INTO committee_members (committee_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [id, userId]
      );

      addedCount++;
    } catch (err) {
      console.error(`Error adding bulk member ${m.roll_number}:`, err);
      skippedCount++;
    }
  }

  await logAudit('BULK_IMPORT_MEMBERS', req.user.id, req.user.name, `Imported ${addedCount} members into committee ID ${id}`);

  res.json({ message: 'Bulk import complete', addedCount, skippedCount, totalProcessed: members.length });
});

router.delete('/committees/:id/members/:userId', async (req, res) => {
  try {
    await pool.query('DELETE FROM committee_members WHERE committee_id = $1 AND user_id = $2', [req.params.id, req.params.userId]);
    await pool.query('UPDATE committees SET head_id = NULL WHERE id = $1 AND head_id = $2', [req.params.id, req.params.userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [req.params.userId]);
    res.json({ message: 'Member removed from committee and database' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error removing member' });
  }
});

// ---------------------------------------------------------
// STARTUPS TRACK
// ---------------------------------------------------------

router.get('/startups', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT s.*, u.name as leader_name 
      FROM startups s 
      LEFT JOIN users u ON s.leader_id = u.id 
      ORDER BY s.created_at DESC
    `);
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching startups' });
  }
});

router.post('/startups', async (req, res) => {
  const { name, description, leader_id, selected_timeslot } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required' });

  try {
    const result = await pool.query(
      'INSERT INTO startups (name, description, leader_id, selected_timeslot) VALUES ($1, $2, $3, $4) RETURNING *',
      [name, description, leader_id || null, selected_timeslot || null]
    );
    await logAudit('CREATE_STARTUP', req.user.id, req.user.name, `Created startup ${name}`);
    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error creating startup' });
  }
});

router.delete('/startups/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM startups WHERE id = $1', [req.params.id]);
    await logAudit('DELETE_STARTUP', req.user.id, req.user.name, `Deleted startup ID ${req.params.id}`);
    res.json({ message: 'Startup deleted successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error deleting startup' });
  }
});

router.post('/startups/:id/members', async (req, res) => {
  const { id } = req.params;
  const { user_id } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });

  try {
    await pool.query(
      'INSERT INTO startup_members (startup_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
      [id, user_id]
    );

    const userRes = await pool.query('SELECT role FROM users WHERE id = $1', [user_id]);
    if (userRes.rows[0] && userRes.rows[0].role === 'startup_leader') {
      await pool.query('UPDATE startups SET leader_id = $1 WHERE id = $2', [user_id, id]);
    }

    res.status(201).json({ message: 'Member added to startup' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error adding member' });
  }
});

router.delete('/startups/:id/members/:userId', async (req, res) => {
  try {
    await pool.query('DELETE FROM startup_members WHERE startup_id = $1 AND user_id = $2', [req.params.id, req.params.userId]);
    await pool.query('UPDATE startups SET leader_id = NULL WHERE id = $1 AND leader_id = $2', [req.params.id, req.params.userId]);
    await pool.query('DELETE FROM users WHERE id = $1', [req.params.userId]);
    res.json({ message: 'Member removed from startup and database' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error removing member' });
  }
});

// ---------------------------------------------------------
// AD-HOC ATTENDANCE
// ---------------------------------------------------------

router.get('/attendance/ad-hoc', async (req, res) => {
  const { date } = req.query;
  try {
    let query = 'SELECT * FROM ad_hoc_attendance ORDER BY created_at DESC';
    const params = [];
    if (date) {
      query = 'SELECT * FROM ad_hoc_attendance WHERE date = $1 ORDER BY created_at DESC';
      params.push(date);
    }
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching ad-hoc attendance' });
  }
});

router.post('/attendance/ad-hoc', async (req, res) => {
  const { roll_number, roll_numbers, name, timeslot, check_in, check_out, date, status } = req.body;
  
  const targetRolls = Array.isArray(roll_numbers) && roll_numbers.length > 0 
    ? roll_numbers.map(r => String(r).trim()).filter(Boolean)
    : (roll_number ? [String(roll_number).trim()] : []);

  if (targetRolls.length === 0 || !date) {
    return res.status(400).json({ error: 'At least one roll number and date are required' });
  }

  const finalTimeslot = timeslot || (check_in && check_out ? `${check_in} - ${check_out}` : check_in ? `${check_in} - End` : '09:30 - 16:35');

  try {
    const inserted = [];
    for (const roll of targetRolls) {
      const userRes = await pool.query('SELECT id, name FROM users WHERE roll_number = $1', [roll]);
      const user = userRes.rows[0];
      const user_id = user ? user.id : null;
      const finalName = name || (user ? user.name : null);

      const result = await pool.query(
        `INSERT INTO ad_hoc_attendance (roll_number, name, user_id, date, timeslot, status, marked_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (roll_number, date, timeslot) DO UPDATE SET status = EXCLUDED.status, updated_at = NOW()
         RETURNING *`,
        [roll, finalName, user_id, date, finalTimeslot, status || 'present', req.user.id]
      );
      inserted.push(result.rows[0]);
    }

    await logAudit('MARK_ADHOC_ATTENDANCE', req.user.id, req.user.name, `Marked ad-hoc attendance for ${targetRolls.length} roll numbers (${targetRolls.join(', ')}) for ${finalTimeslot}`);

    res.status(201).json({ message: `Successfully marked ad-hoc attendance for ${inserted.length} students!`, count: inserted.length, records: inserted });
  } catch (error) {
    console.error('Ad-hoc attendance error:', error);
    res.status(500).json({ error: error.message || 'Server error marking attendance' });
  }
});


// ---------------------------------------------------------
// NEW TRD ENDPOINTS: BYPASS SHEET, PERIOD GRID, AUDIT LOG
// ---------------------------------------------------------

// GET Daily Bypass Sheet (combines committees, startups, and ad-hoc attendance)
router.get('/bypass-sheet', async (req, res) => {
  const { date } = req.query;
  const params = [];
  let whereClause = '';

  if (date && date !== 'all') {
    whereClause = 'WHERE ca.date = $1';
    params.push(date);
  }

  try {
    const committeeRes = await pool.query(`
      SELECT 
        'Committee Track' as track_type,
        c.name as group_name,
        u.name as member_name,
        u.roll_number,
        ca.check_in::text,
        ca.check_out::text,
        NULL as timeslot,
        ca.status,
        marker.name as marked_by_name,
        ca.date::text as date
      FROM committee_attendance ca
      JOIN committees c ON ca.committee_id = c.id
      JOIN users u ON ca.user_id = u.id
      LEFT JOIN users marker ON ca.marked_by = marker.id
      ${whereClause}
      ORDER BY ca.created_at DESC
    `, params);

    let startupWhere = '';
    if (date && date !== 'all') startupWhere = 'WHERE sa.date = $1';
    const startupRes = await pool.query(`
      SELECT 
        'Startup Track' as track_type,
        s.name as group_name,
        u.name as member_name,
        u.roll_number,
        NULL as check_in,
        NULL as check_out,
        sa.timeslot::text,
        sa.status,
        marker.name as marked_by_name,
        sa.date::text as date
      FROM startup_attendance sa
      JOIN startups s ON sa.startup_id = s.id
      JOIN users u ON sa.user_id = u.id
      LEFT JOIN users marker ON sa.marked_by = marker.id
      ${startupWhere}
      ORDER BY sa.created_at DESC
    `, params);

    let adHocWhere = '';
    if (date && date !== 'all') adHocWhere = 'WHERE ah.date = $1';
    const adHocRes = await pool.query(`
      SELECT 
        'Ad-Hoc / Non-Member' as track_type,
        'Administration Global' as group_name,
        COALESCE(ah.name, u.name, 'Ad-Hoc Student') as member_name,
        ah.roll_number,
        NULL as check_in,
        NULL as check_out,
        ah.timeslot::text,
        ah.status,
        marker.name as marked_by_name,
        ah.date::text as date
      FROM ad_hoc_attendance ah
      LEFT JOIN users u ON ah.user_id = u.id
      LEFT JOIN users marker ON ah.marked_by = marker.id
      ${adHocWhere}
      ORDER BY ah.created_at DESC
    `, params);

    const combined = [...committeeRes.rows, ...startupRes.rows, ...adHocRes.rows];
    res.json(combined);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error generating bypass sheet' });
  }
});


// GET System Audit Log
router.get('/audit-log', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100');
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching audit log' });
  }
});

// GET Lecture Periods (Daily Period Grid)
router.get('/periods', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM lecture_periods ORDER BY display_order ASC');
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching lecture periods' });
  }
});

// PUT Update Lecture Period
router.put('/periods/:id', async (req, res) => {
  const { id } = req.params;
  const { start_time, end_time, label } = req.body;
  try {
    const result = await pool.query(
      `UPDATE lecture_periods SET start_time = $1, end_time = $2, label = COALESCE($3, label) WHERE id = $4 RETURNING *`,
      [start_time, end_time, label || null, id]
    );
    await logAudit('UPDATE_LECTURE_PERIOD', req.user.id, req.user.name, `Updated lecture period ${result.rows[0]?.code}`);
    res.json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error updating lecture period' });
  }
});

// EXPORT COMMITTEE DATA
router.get('/export/committee/:id', async (req, res) => {
  const { id } = req.params;
  try {
    let query = `
      SELECT 
        c.name as committee_name,
        u.name as member_name,
        u.roll_number,
        u.email,
        u.role,
        ca.date,
        ca.check_in,
        ca.check_out,
        ca.status
      FROM committee_members cm
      JOIN committees c ON cm.committee_id = c.id
      JOIN users u ON cm.user_id = u.id
      LEFT JOIN committee_attendance ca ON ca.committee_id = c.id AND ca.user_id = u.id
    `;
    const params = [];
    if (id !== 'all') {
      query += ` WHERE c.id = $1`;
      params.push(id);
    }
    query += ` ORDER BY c.name, u.name, ca.date DESC NULLS LAST`;

    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error generating export data' });
  }
});

// EXPORT BATCH TRACKING (TRD Core Entity)
router.get('/export-batches', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM export_batches ORDER BY created_at DESC LIMIT 50');
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching export batches' });
  }
});

router.post('/export-batches', async (req, res) => {
  const { date, notes } = req.body;
  const targetDate = date || new Date().toISOString().split('T')[0];

  try {
    const result = await pool.query(
      `INSERT INTO export_batches (date, generated_by, generated_by_name, status, notes)
       VALUES ($1, $2, $3, 'generated', $4) RETURNING *`,
      [targetDate, req.user.id, req.user.name, notes || 'Generated daily bypass sheet']
    );

    await logAudit('GENERATE_EXPORT_BATCH', req.user.id, req.user.name, `Generated export batch for date ${targetDate}`);

    res.status(201).json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error creating export batch' });
  }
});

router.put('/export-batches/:id/status', async (req, res) => {
  const { id } = req.params;
  const { status } = req.body; // 'draft', 'generated', 'imported'

  try {
    const result = await pool.query(
      `UPDATE export_batches SET status = $1 WHERE id = $2 RETURNING *`,
      [status, id]
    );

    await logAudit('UPDATE_EXPORT_BATCH_STATUS', req.user.id, req.user.name, `Updated export batch ${id} status to ${status}`);

    res.json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error updating batch status' });
  }
});

module.exports = router;

