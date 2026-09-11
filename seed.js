/**
 * Seed script for Supabase PostgreSQL.
 * Hashes passwords for all seed users and inserts them.
 * Default password for all users: their roll number (e.g., "ADMIN001", "A2024001")
 * 
 * Usage: node seed.js
 */

const bcrypt = require('bcrypt');
const pool = require('./config/connection');

const SALT_ROUNDS = 10;

const seedUsers = [
  { id: 'a0000000-0000-0000-0000-000000000001', name: 'Admin User', rollNumber: 'ADMIN001', email: 'admin@ecell.org', role: 'admin' },
  { id: 'c1000000-0000-0000-0000-000000000001', name: 'Aarav Mehta', rollNumber: 'A2024001', email: 'aarav@ecell.org', role: 'committee_head' },
  { id: 'c1000000-0000-0000-0000-000000000002', name: 'Diya Kapoor', rollNumber: 'A2024002', email: 'diya@ecell.org', role: 'committee_head' },
  { id: 'c1000000-0000-0000-0000-000000000003', name: 'Rohan Gupta', rollNumber: 'A2024003', email: 'rohan@ecell.org', role: 'committee_head' },
  { id: 'c2000000-0000-0000-0000-000000000001', name: 'Neha Singh', rollNumber: 'A2024010', email: 'neha@ecell.org', role: 'committee_member' },
  { id: 'c2000000-0000-0000-0000-000000000002', name: 'Karan Verma', rollNumber: 'A2024011', email: 'karan@ecell.org', role: 'committee_member' },
  { id: 'c2000000-0000-0000-0000-000000000003', name: 'Priya Joshi', rollNumber: 'A2024012', email: 'priya.j@ecell.org', role: 'committee_member' },
  { id: 'c2000000-0000-0000-0000-000000000004', name: 'Vikram Rao', rollNumber: 'A2024013', email: 'vikram@ecell.org', role: 'committee_member' },
  { id: 'c2000000-0000-0000-0000-000000000005', name: 'Ananya Desai', rollNumber: 'A2024014', email: 'ananya@ecell.org', role: 'committee_member' },
  { id: 'c2000000-0000-0000-0000-000000000006', name: 'Arjun Nair', rollNumber: 'A2024015', email: 'arjun@ecell.org', role: 'committee_member' },
  { id: 'a1000000-0000-0000-0000-000000000001', name: 'Ishaan Kumar', rollNumber: 'A2024020', email: 'ishaan@ecell.org', role: 'startup_leader' },
  { id: 'a1000000-0000-0000-0000-000000000002', name: 'Meera Patel', rollNumber: 'A2024021', email: 'meera@ecell.org', role: 'startup_leader' },
  { id: 'a2000000-0000-0000-0000-000000000001', name: 'Rahul Sharma', rollNumber: 'A2024030', email: 'rahul@ecell.org', role: 'startup_member' },
  { id: 'a2000000-0000-0000-0000-000000000002', name: 'Sneha Iyer', rollNumber: 'A2024031', email: 'sneha@ecell.org', role: 'startup_member' },
  { id: 'a2000000-0000-0000-0000-000000000003', name: 'Aditya Chopra', rollNumber: 'A2024032', email: 'aditya@ecell.org', role: 'startup_member' },
  { id: 'a2000000-0000-0000-0000-000000000004', name: 'Kavya Reddy', rollNumber: 'A2024033', email: 'kavya@ecell.org', role: 'startup_member' },
];

async function seed() {
  try {
    console.log('🔄 Updating seed user passwords with bcrypt hashes...');
    console.log('   Default password for each user = their roll number\n');

    for (const user of seedUsers) {
      // Default password = roll number
      const password = user.rollNumber;
      const hash = await bcrypt.hash(password, SALT_ROUNDS);

      // Upsert: update password if user exists, insert if not
      const result = await pool.query(
        `UPDATE users SET password_hash = $1 WHERE id = $2 RETURNING email, role`,
        [hash, user.id]
      );

      if (result.rows.length > 0) {
        console.log(`  ✅ ${result.rows[0].email} (${result.rows[0].role}) — password: ${password}`);
      } else {
        console.log(`  ⚠️  User ${user.email} not found in DB. Run schema.sql first.`);
      }
    }

    console.log('\n🎉 Seed passwords updated!');
    console.log('\n📋 Login credentials (email → password):');
    console.log('   admin@ecell.org → ADMIN001');
    console.log('   aarav@ecell.org → A2024001 (committee head)');
    console.log('   ishaan@ecell.org → A2024020 (startup leader)');
    process.exit(0);
  } catch (err) {
    console.error('❌ Seed error:', err);
    process.exit(1);
  }
}

seed();
