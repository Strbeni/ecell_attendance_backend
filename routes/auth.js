const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const pool = require('../config/connection');
const { authenticate } = require('../middlewares/authMiddleware');
require('dotenv').config();

const router = express.Router();

/**
 * POST /api/auth/login
 * Body: { email, password }
 * Returns: { token, user }
 */
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const result = await pool.query(
      'SELECT * FROM users WHERE LOWER(email) = $1 AND is_active = true',
      [email.toLowerCase().trim()]
    );

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const user = result.rows[0];

    if (!user.password_hash) {
      return res.status(401).json({ error: 'Account not set up. Contact admin.' });
    }

    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    // Fetch related entity info (committee or startup)
    let entityInfo = null;

    if (user.role === 'committee_head') {
      const commResult = await pool.query(
        'SELECT id, name FROM committees WHERE head_id = $1 AND is_active = true',
        [user.id]
      );
      if (commResult.rows.length > 0) {
        entityInfo = { type: 'committee', id: commResult.rows[0].id, name: commResult.rows[0].name };
      }
    } else if (user.role === 'committee_member') {
      const commResult = await pool.query(
        `SELECT c.id, c.name FROM committees c
         JOIN committee_members cm ON cm.committee_id = c.id
         WHERE cm.user_id = $1 AND c.is_active = true`,
        [user.id]
      );
      if (commResult.rows.length > 0) {
        entityInfo = { type: 'committee', id: commResult.rows[0].id, name: commResult.rows[0].name };
      }
    } else if (user.role === 'startup_leader') {
      const startupResult = await pool.query(
        'SELECT id, name FROM startups WHERE leader_id = $1 AND is_active = true',
        [user.id]
      );
      if (startupResult.rows.length > 0) {
        entityInfo = { type: 'startup', id: startupResult.rows[0].id, name: startupResult.rows[0].name };
      }
    } else if (user.role === 'startup_member') {
      const startupResult = await pool.query(
        `SELECT s.id, s.name FROM startups s
         JOIN startup_members sm ON sm.startup_id = s.id
         WHERE sm.user_id = $1 AND s.is_active = true`,
        [user.id]
      );
      if (startupResult.rows.length > 0) {
        entityInfo = { type: 'startup', id: startupResult.rows[0].id, name: startupResult.rows[0].name };
      }
    }

    // Determine the portal type: committee heads (including Administration Head) go to committee portal
    let portal;
    if (user.role === 'admin') {
      portal = 'admin';
    } else if (user.role === 'committee_head' || user.role === 'committee_member') {
      portal = 'committee';
    } else if (user.role === 'startup_leader' || user.role === 'startup_member') {
      portal = 'startup';
    }

    const tokenPayload = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      rollNumber: user.roll_number,
      portal,
    };

    const token = jwt.sign(tokenPayload, process.env.JWT_SECRET, { expiresIn: '24h' });

    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        rollNumber: user.roll_number,
        portal,
        entity: entityInfo,
      },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/auth/me
 * Returns current user's info from token.
 */
router.get('/me', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, name, email, role, roll_number FROM users WHERE id = $1 AND is_active = true',
      [req.user.id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'User not found' });
    }

    const user = result.rows[0];

    let entityInfo = null;
    if (user.role === 'committee_head') {
      const r = await pool.query('SELECT id, name FROM committees WHERE head_id = $1 AND is_active = true', [user.id]);
      if (r.rows.length > 0) entityInfo = { type: 'committee', id: r.rows[0].id, name: r.rows[0].name };
    } else if (user.role === 'committee_member') {
      const r = await pool.query(
        `SELECT c.id, c.name FROM committees c JOIN committee_members cm ON cm.committee_id = c.id WHERE cm.user_id = $1 AND c.is_active = true`,
        [user.id]
      );
      if (r.rows.length > 0) entityInfo = { type: 'committee', id: r.rows[0].id, name: r.rows[0].name };
    } else if (user.role === 'startup_leader') {
      const r = await pool.query('SELECT id, name FROM startups WHERE leader_id = $1 AND is_active = true', [user.id]);
      if (r.rows.length > 0) entityInfo = { type: 'startup', id: r.rows[0].id, name: r.rows[0].name };
    } else if (user.role === 'startup_member') {
      const r = await pool.query(
        `SELECT s.id, s.name FROM startups s JOIN startup_members sm ON sm.startup_id = s.id WHERE sm.user_id = $1 AND s.is_active = true`,
        [user.id]
      );
      if (r.rows.length > 0) entityInfo = { type: 'startup', id: r.rows[0].id, name: r.rows[0].name };
    }

    let portal;
    if (user.role === 'admin') {
      portal = 'admin';
    } else if (['committee_head', 'committee_member'].includes(user.role)) {
      portal = 'committee';
    } else if (['startup_leader', 'startup_member'].includes(user.role)) {
      portal = 'startup';
    }

    res.json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        rollNumber: user.roll_number,
        portal,
        entity: entityInfo,
      },
    });
  } catch (err) {
    console.error('Auth/me error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
