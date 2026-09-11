const jwt = require('jsonwebtoken');
const pool = require('../config/connection');
require('dotenv').config();

/**
 * Verify JWT token from Authorization header.
 * Attaches decoded user payload to req.user.
 */
const authenticate = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
};

/**
 * Role-based access control middleware.
 * Usage: authorize('admin', 'committee_head')
 */
const authorize = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
};

/**
 * Special middleware: Allows 'admin' OR the head of the 'Administration' committee.
 */
const authorizeAdminOrAdminHead = async (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Not authenticated' });
  }

  if (req.user.role === 'admin') {
    return next();
  }

  if (req.user.role === 'committee_head') {
    try {
      const checkRes = await pool.query(
        `SELECT c.id FROM committees c WHERE c.head_id = $1 AND LOWER(c.name) = 'administration'`,
        [req.user.id]
      );
      if (checkRes.rowCount > 0) {
        return next();
      }
    } catch (err) {
      console.error('Error checking administration head:', err);
    }
  }

  return res.status(403).json({ error: 'Insufficient permissions (Admin or Administration Head required)' });
};

module.exports = { authenticate, authorize, authorizeAdminOrAdminHead };
