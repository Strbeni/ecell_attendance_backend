const express = require('express');
const router = express.Router();
const pool = require('../config/connection');
const { authenticate, authorize } = require('../middlewares/authMiddleware');

// Protect all startup routes
router.use(authenticate);
router.use(authorize('startup_leader'));

// Helper to get the logged-in leader's startup
async function getMyStartup(leaderId) {
  const res = await pool.query('SELECT id, selected_timeslot FROM startups WHERE leader_id = $1', [leaderId]);
  return res.rows[0];
}

// ---------------------------------------------------------
// STARTUP MEMBERS
// ---------------------------------------------------------

// GET startup members
router.get('/members', async (req, res) => {
  try {
    const startup = await getMyStartup(req.user.id);
    if (!startup) return res.status(404).json({ error: 'You are not assigned as leader of any startup' });

    const result = await pool.query(`
      SELECT u.id, u.name, u.roll_number, u.email, u.role
      FROM startup_members sm
      JOIN users u ON sm.user_id = u.id
      WHERE sm.startup_id = $1
    `, [startup.id]);
    
    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching members' });
  }
});

// ---------------------------------------------------------
// STARTUP ATTENDANCE
// ---------------------------------------------------------

// GET today's attendance
router.get('/attendance', async (req, res) => {
  const date = req.query.date || new Date().toISOString().split('T')[0];

  try {
    const startup = await getMyStartup(req.user.id);
    if (!startup) return res.status(404).json({ error: 'No startup assigned' });

    const result = await pool.query(`
      SELECT sa.id, sa.user_id, u.name, u.roll_number, sa.date, sa.timeslot, sa.status, sa.location_status, sa.photo_url
      FROM startup_attendance sa
      JOIN users u ON sa.user_id = u.id
      WHERE sa.startup_id = $1 AND sa.date = $2
    `, [startup.id, date]);

    res.json(result.rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error fetching attendance' });
  }
});

// POST mark attendance
router.post('/attendance', async (req, res) => {
  const { user_id, date, status, timeslot, latitude, longitude, photo_url } = req.body;
  
  if (!user_id || !date) return res.status(400).json({ error: 'user_id and date are required' });

  try {
    const startup = await getMyStartup(req.user.id);
    if (!startup) return res.status(404).json({ error: 'No startup assigned' });

    // Validate if the user is actually in this startup
    const memberCheck = await pool.query(
      'SELECT 1 FROM startup_members WHERE startup_id = $1 AND user_id = $2',
      [startup.id, user_id]
    );
    if (memberCheck.rowCount === 0) {
      return res.status(403).json({ error: 'User is not a member of your startup' });
    }

    // Use provided timeslot or fallback to startup's selected timeslot
    const finalTimeslot = timeslot || startup.selected_timeslot;
    if (!finalTimeslot) {
      return res.status(400).json({ error: 'Timeslot is required (none selected for startup)' });
    }

    const result = await pool.query(
      `INSERT INTO startup_attendance (startup_id, user_id, date, timeslot, status, latitude, longitude, photo_url, marked_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (startup_id, user_id, date) 
       DO UPDATE SET 
         status = EXCLUDED.status,
         timeslot = EXCLUDED.timeslot,
         latitude = COALESCE(EXCLUDED.latitude, startup_attendance.latitude),
         longitude = COALESCE(EXCLUDED.longitude, startup_attendance.longitude),
         photo_url = COALESCE(EXCLUDED.photo_url, startup_attendance.photo_url),
         marked_by = EXCLUDED.marked_by,
         updated_at = NOW()
       RETURNING *`,
      [startup.id, user_id, date, finalTimeslot, status || 'present', latitude || null, longitude || null, photo_url || null, req.user.id]
    );

    // Call the postgres function to validate location if lat/lng are provided
    if (latitude && longitude) {
        await pool.query('SELECT validate_startup_location($1)', [result.rows[0].id]);
    }

    res.status(200).json(result.rows[0]);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Server error marking attendance' });
  }
});

module.exports = router;
