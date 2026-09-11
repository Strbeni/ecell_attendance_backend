const express = require('express');
const router = express.Router();
const pool = require('../config/connection');
const { authenticate, authorize } = require('../middlewares/authMiddleware');

// Protect all committee routes
router.use(authenticate);
router.use(authorize('committee_head'));

// Helper to get the logged-in head's committee ID
async function getMyCommittee(headId) {
  const res = await pool.query('SELECT id, name FROM committees WHERE head_id = $1', [headId]);
  return res.rows[0];
}

// ---------------------------------------------------------
// COMMITTEE MEMBERS
// ---------------------------------------------------------

// GET committee members (Administration Head can view all committee members)
router.get('/members', async (req, res) => {
  try {
    const committee = await getMyCommittee(req.user.id);
    const isAdminOrAdminHead = req.user.role === 'admin' || (committee && committee.name.toLowerCase() === 'administration');

    if (isAdminOrAdminHead) {
      const targetCommId = req.query.committee_id;
      let query = `
        SELECT DISTINCT u.id, u.name, u.roll_number, u.email, u.role, c.name as committee_name, c.id as committee_id
        FROM committee_members cm
        JOIN users u ON cm.user_id = u.id
        JOIN committees c ON cm.committee_id = c.id
      `;
      const params = [];
      if (targetCommId) {
        query += ` WHERE cm.committee_id = $1`;
        params.push(targetCommId);
      }
      query += ` ORDER BY u.name ASC`;
      const result = await pool.query(query, params);
      return res.json(result.rows);
    }

    if (!committee) return res.status(404).json({ error: 'You are not assigned as head of any committee' });

    const result = await pool.query(`
      SELECT u.id, u.name, u.roll_number, u.email, u.role, c.name as committee_name
      FROM committee_members cm
      JOIN users u ON cm.user_id = u.id
      JOIN committees c ON cm.committee_id = c.id
      WHERE cm.committee_id = $1
      ORDER BY u.name ASC
    `, [committee.id]);
    
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching members' });
  }
});


// ---------------------------------------------------------
// COMMITTEE ATTENDANCE
// ---------------------------------------------------------

// GET today's attendance
router.get('/attendance', async (req, res) => {
  const date = req.query.date || new Date().toISOString().split('T')[0];

  try {
    const committee = await getMyCommittee(req.user.id);
    if (!committee) return res.status(404).json({ error: 'No committee assigned' });

    const result = await pool.query(`
      SELECT ca.id, ca.user_id, u.name, u.roll_number, ca.date, ca.check_in, ca.check_out, ca.status, ca.task_note
      FROM committee_attendance ca
      JOIN users u ON ca.user_id = u.id
      WHERE ca.committee_id = $1 AND ca.date = $2
      ORDER BY ca.created_at DESC
    `, [committee.id, date]);

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching attendance' });
  }
});

// POST mark attendance (supports multiple shifts and task notes)
router.post('/attendance', async (req, res) => {
  const { user_id, date, check_in, check_out, status, task_note } = req.body;
  if (!user_id || !date) return res.status(400).json({ error: 'user_id and date are required' });

  try {
    const committee = await getMyCommittee(req.user.id);
    if (!committee) return res.status(404).json({ error: 'No committee assigned' });

    const memberCheck = await pool.query(
      'SELECT 1 FROM committee_members WHERE committee_id = $1 AND user_id = $2',
      [committee.id, user_id]
    );
    if (memberCheck.rowCount === 0) {
      return res.status(403).json({ error: 'User is not a member of your committee' });
    }

    const result = await pool.query(
      `INSERT INTO committee_attendance (committee_id, user_id, date, check_in, check_out, status, task_note, marked_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [committee.id, user_id, date, check_in || null, check_out || null, status || 'present', task_note || null, req.user.id]
    );

    try {
      await pool.query('SELECT compute_covered_lectures($1)', [result.rows[0].id]);
    } catch (computeErr) {
      // Ignore if function doesn't exist
    }

    res.status(200).json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error marking attendance' });
  }
});

// GET committee export data for head
router.get('/export', async (req, res) => {
  try {
    const committee = await getMyCommittee(req.user.id);
    if (!committee) return res.status(404).json({ error: 'No committee assigned' });

    const result = await pool.query(`
      SELECT 
        c.name as committee_name,
        u.name as member_name,
        u.roll_number,
        u.email,
        u.role,
        ca.date,
        ca.check_in,
        ca.check_out,
        ca.status,
        ca.task_note
      FROM committee_members cm
      JOIN committees c ON cm.committee_id = c.id
      JOIN users u ON cm.user_id = u.id
      LEFT JOIN committee_attendance ca ON ca.committee_id = c.id AND ca.user_id = u.id
      WHERE c.id = $1
      ORDER BY u.name, ca.date DESC NULLS LAST
    `, [committee.id]);

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error exporting committee data' });
  }
});

module.exports = router;
