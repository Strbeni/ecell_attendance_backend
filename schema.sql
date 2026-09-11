-- ============================================================
-- E-CELL ATTENDANCE MANAGEMENT SYSTEM — PostgreSQL Schema
-- ============================================================
-- Two portals: Committee Heads & Startup Teams
-- Anti-proxy: Camera + GPS verification for startups
-- Work-period based attendance for committees
-- ============================================================

-- ── CLEANUP (for dev resets) ──
DROP TABLE IF EXISTS startup_attendance CASCADE;
DROP TABLE IF EXISTS committee_attendance_lectures CASCADE;
DROP TABLE IF EXISTS committee_attendance CASCADE;
DROP TABLE IF EXISTS startup_members CASCADE;
DROP TABLE IF EXISTS committee_members CASCADE;
DROP TABLE IF EXISTS startups CASCADE;
DROP TABLE IF EXISTS committees CASCADE;
DROP TABLE IF EXISTS lecture_periods CASCADE;
DROP TABLE IF EXISTS system_config CASCADE;
DROP TABLE IF EXISTS users CASCADE;

DROP TYPE IF EXISTS user_role CASCADE;
DROP TYPE IF EXISTS attendance_status CASCADE;
DROP TYPE IF EXISTS timeslot_enum CASCADE;
DROP TYPE IF EXISTS location_status CASCADE;


-- ════════════════════════════════════════════════════════════
-- 1. ENUM TYPES
-- ════════════════════════════════════════════════════════════

CREATE TYPE user_role AS ENUM (
  'admin',              -- E-Cell faculty / overall lead
  'committee_head',     -- Head of a committee (marks attendance for team)
  'committee_member',   -- Regular committee team member
  'startup_leader',     -- Leader of an incubated startup
  'startup_member'      -- Startup team member
);

CREATE TYPE attendance_status AS ENUM (
  'present',
  'absent',
  'pending'
);

CREATE TYPE timeslot_enum AS ENUM (
  'slot_1',   -- 9:30 AM – 12:50 PM
  'slot_2'    -- 1:35 PM – 4:35 PM
);

CREATE TYPE location_status AS ENUM (
  'valid',    -- GPS confirmed inside college radius
  'invalid',  -- GPS outside college radius (proxy attempt)
  'pending'   -- Not yet verified
);


-- ════════════════════════════════════════════════════════════
-- 2. USERS
-- ════════════════════════════════════════════════════════════
-- Central user table for everyone: admins, committee members,
-- startup members. A user has one primary role.

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          VARCHAR(120)  NOT NULL,
  roll_number   VARCHAR(30)   UNIQUE,          -- college roll number
  email         VARCHAR(150)  UNIQUE,
  phone         VARCHAR(15),
  password_hash VARCHAR(255),                  -- bcrypt hash
  role          user_role     NOT NULL DEFAULT 'committee_member',
  is_active     BOOLEAN       NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_users_role       ON users(role);
CREATE INDEX idx_users_roll       ON users(roll_number);
CREATE INDEX idx_users_active     ON users(is_active);


-- ════════════════════════════════════════════════════════════
-- 3. COMMITTEES
-- ════════════════════════════════════════════════════════════
-- E-Cell student team committees (Technical, Events, Marketing, etc.)
-- Each has exactly one head who can mark attendance.

CREATE TABLE committees (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name          VARCHAR(120)  NOT NULL,
  description   TEXT,
  head_id       UUID          REFERENCES users(id) ON DELETE SET NULL,
  is_active     BOOLEAN       NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_committees_head  ON committees(head_id);


-- ════════════════════════════════════════════════════════════
-- 4. COMMITTEE_MEMBERS (junction)
-- ════════════════════════════════════════════════════════════
-- A user can belong to multiple committees.
-- The head is also listed here as a member.

CREATE TABLE committee_members (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  committee_id  UUID NOT NULL REFERENCES committees(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id)      ON DELETE CASCADE,
  joined_at     TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

  CONSTRAINT uq_committee_user UNIQUE (committee_id, user_id)
);

CREATE INDEX idx_cm_committee ON committee_members(committee_id);
CREATE INDEX idx_cm_user      ON committee_members(user_id);


-- ════════════════════════════════════════════════════════════
-- 5. STARTUPS
-- ════════════════════════════════════════════════════════════
-- Incubated startup teams. Each has a leader and a locked timeslot.
-- selected_timeslot applies to the ENTIRE team.

CREATE TABLE startups (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name               VARCHAR(120)  NOT NULL,
  description        TEXT,
  leader_id          UUID          REFERENCES users(id) ON DELETE SET NULL,
  selected_timeslot  timeslot_enum,            -- NULL until first attendance
  is_active          BOOLEAN       NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ   NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_startups_leader ON startups(leader_id);


-- ════════════════════════════════════════════════════════════
-- 6. STARTUP_MEMBERS (junction)
-- ════════════════════════════════════════════════════════════
-- A user belongs to exactly one startup.
-- The leader is also listed here as a member.

CREATE TABLE startup_members (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  startup_id  UUID NOT NULL REFERENCES startups(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  joined_at   TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

  CONSTRAINT uq_startup_user UNIQUE (startup_id, user_id)
);

CREATE INDEX idx_sm_startup ON startup_members(startup_id);
CREATE INDEX idx_sm_user    ON startup_members(user_id);


-- ════════════════════════════════════════════════════════════
-- 7. LECTURE_PERIODS (reference / lookup)
-- ════════════════════════════════════════════════════════════
-- Defines each lecture period in a day.
-- Used to auto-compute which lectures are covered by a work period.

CREATE TABLE lecture_periods (
  id            SERIAL PRIMARY KEY,
  code          VARCHAR(10)   NOT NULL UNIQUE,   -- 'L1', 'L2', ...
  label         VARCHAR(60)   NOT NULL,          -- 'Lecture 1 (9:30–10:20)'
  start_time    TIME          NOT NULL,
  end_time      TIME          NOT NULL,
  timeslot      timeslot_enum NOT NULL,          -- which timeslot this belongs to
  display_order INT           NOT NULL,

  CONSTRAINT chk_time_order CHECK (end_time > start_time)
);


-- ════════════════════════════════════════════════════════════
-- 8. COMMITTEE_ATTENDANCE
-- ════════════════════════════════════════════════════════════
-- One row per member per committee per day.
-- Committee head enters check-in/check-out times.
-- Lectures covered are computed from the time range.

CREATE TABLE committee_attendance (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  committee_id  UUID NOT NULL REFERENCES committees(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES users(id)      ON DELETE CASCADE,
  date          DATE NOT NULL,

  -- Work period
  check_in      TIME,                            -- e.g. 09:30
  check_out     TIME,                            -- e.g. 12:50

  status        attendance_status NOT NULL DEFAULT 'pending',

  -- Who marked this attendance (must be committee head)
  marked_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  notes         TEXT,

  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT uq_committee_att UNIQUE (committee_id, user_id, date),
  CONSTRAINT chk_checkin_out  CHECK (check_out IS NULL OR check_in IS NULL OR check_out > check_in)
);

CREATE INDEX idx_ca_committee  ON committee_attendance(committee_id);
CREATE INDEX idx_ca_user       ON committee_attendance(user_id);
CREATE INDEX idx_ca_date       ON committee_attendance(date);
CREATE INDEX idx_ca_status     ON committee_attendance(status);
CREATE INDEX idx_ca_date_range ON committee_attendance(date, committee_id);


-- ════════════════════════════════════════════════════════════
-- 9. COMMITTEE_ATTENDANCE_LECTURES (junction)
-- ════════════════════════════════════════════════════════════
-- Maps each attendance record to the lectures it covers.
-- Auto-populated: any lecture_period whose time range overlaps
-- with [check_in, check_out] is included.

CREATE TABLE committee_attendance_lectures (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  attendance_id UUID NOT NULL REFERENCES committee_attendance(id) ON DELETE CASCADE,
  lecture_id    INT  NOT NULL REFERENCES lecture_periods(id)      ON DELETE CASCADE,

  CONSTRAINT uq_att_lecture UNIQUE (attendance_id, lecture_id)
);

CREATE INDEX idx_cal_attendance ON committee_attendance_lectures(attendance_id);
CREATE INDEX idx_cal_lecture    ON committee_attendance_lectures(lecture_id);


-- ════════════════════════════════════════════════════════════
-- 10. STARTUP_ATTENDANCE
-- ════════════════════════════════════════════════════════════
-- One row per member per startup per day.
-- Requires photo capture + GPS verification.
-- Timeslot is inherited from the startup's selected_timeslot.

CREATE TABLE startup_attendance (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  startup_id              UUID NOT NULL REFERENCES startups(id) ON DELETE CASCADE,
  user_id                 UUID NOT NULL REFERENCES users(id)    ON DELETE CASCADE,
  date                    DATE NOT NULL,

  -- Timeslot (must match startup.selected_timeslot)
  timeslot                timeslot_enum NOT NULL,

  status                  attendance_status NOT NULL DEFAULT 'pending',

  -- Anti-proxy: Photo evidence
  photo_url               TEXT,              -- S3/cloud URL or base64 reference
  photo_captured_at       TIMESTAMPTZ,       -- when the photo was taken

  -- Anti-proxy: GPS verification
  latitude                DECIMAL(10, 8),    -- captured GPS lat
  longitude               DECIMAL(11, 8),    -- captured GPS lng
  location_status         location_status    NOT NULL DEFAULT 'pending',
  location_distance_m     DECIMAL(10, 2),    -- distance from college in meters

  -- Who marked (leader or substitute if leader absent)
  marked_by               UUID REFERENCES users(id) ON DELETE SET NULL,
  notes                   TEXT,

  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT uq_startup_att UNIQUE (startup_id, user_id, date)
);

CREATE INDEX idx_sa_startup    ON startup_attendance(startup_id);
CREATE INDEX idx_sa_user       ON startup_attendance(user_id);
CREATE INDEX idx_sa_date       ON startup_attendance(date);
CREATE INDEX idx_sa_status     ON startup_attendance(status);
CREATE INDEX idx_sa_location   ON startup_attendance(location_status);
CREATE INDEX idx_sa_date_range ON startup_attendance(date, startup_id);


-- ════════════════════════════════════════════════════════════
-- 11. SYSTEM_CONFIG (key-value settings)
-- ════════════════════════════════════════════════════════════
-- Stores college coordinates, radius, and other config.

CREATE TABLE system_config (
  key           VARCHAR(60) PRIMARY KEY,
  value         TEXT        NOT NULL,
  description   TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- ════════════════════════════════════════════════════════════
-- 12. SEED DATA
-- ════════════════════════════════════════════════════════════

-- ── System Config ──
INSERT INTO system_config (key, value, description) VALUES
  ('college_latitude',       '30.655900',  'College campus center latitude'),
  ('college_longitude',      '76.644500',  'College campus center longitude'),
  ('college_radius_meters',  '500',        'Acceptable GPS radius from campus center (meters)'),
  ('college_name',           'CGC University Mohali', 'College name for display'),
  ('admin_password_hash',    '',           'Bcrypt hash for admin portal access');

-- ── Lecture Periods (placeholder — update with your actual schedule) ──
INSERT INTO lecture_periods (code, label, start_time, end_time, timeslot, display_order) VALUES
  ('L1', 'Lecture 1 (9:30–10:20)',   '09:30', '10:20', 'slot_1', 1),
  ('L2', 'Lecture 2 (10:20–11:10)',  '10:20', '11:10', 'slot_1', 2),
  ('L3', 'Lecture 3 (11:10–12:00)',  '11:10', '12:00', 'slot_1', 3),
  ('L4', 'Lecture 4 (12:00–12:50)',  '12:00', '12:50', 'slot_1', 4),
  ('L5', 'Lecture 5 (1:35–2:25)',    '13:35', '14:25', 'slot_2', 5),
  ('L6', 'Lecture 6 (2:25–3:15)',    '14:25', '15:15', 'slot_2', 6),
  ('L7', 'Lecture 7 (3:15–4:05)',    '15:15', '16:05', 'slot_2', 7),
  ('L8', 'Lecture 8 (4:05–4:35)',    '16:05', '16:35', 'slot_2', 8);


-- ════════════════════════════════════════════════════════════
-- 13. HELPER FUNCTIONS
-- ════════════════════════════════════════════════════════════

-- ── Haversine distance function (meters) ──
-- Used by backend to verify startup GPS against college location.
CREATE OR REPLACE FUNCTION haversine_distance(
  lat1 DECIMAL, lon1 DECIMAL,
  lat2 DECIMAL, lon2 DECIMAL
) RETURNS DECIMAL AS $$
DECLARE
  R CONSTANT DECIMAL := 6371000;  -- Earth radius in meters
  d_lat DECIMAL;
  d_lon DECIMAL;
  a DECIMAL;
  c DECIMAL;
BEGIN
  d_lat := RADIANS(lat2 - lat1);
  d_lon := RADIANS(lon2 - lon1);
  a := SIN(d_lat / 2) * SIN(d_lat / 2) +
       COS(RADIANS(lat1)) * COS(RADIANS(lat2)) *
       SIN(d_lon / 2) * SIN(d_lon / 2);
  c := 2 * ATAN2(SQRT(a), SQRT(1 - a));
  RETURN R * c;
END;
$$ LANGUAGE plpgsql IMMUTABLE;


-- ── Auto-compute covered lectures for a committee attendance record ──
-- Call after inserting/updating committee_attendance with check_in/check_out.
CREATE OR REPLACE FUNCTION compute_covered_lectures(p_attendance_id UUID)
RETURNS VOID AS $$
BEGIN
  -- Remove old mappings
  DELETE FROM committee_attendance_lectures WHERE attendance_id = p_attendance_id;

  -- Insert lectures that overlap with the work period
  INSERT INTO committee_attendance_lectures (attendance_id, lecture_id)
  SELECT p_attendance_id, lp.id
  FROM committee_attendance ca
  JOIN lecture_periods lp
    ON lp.start_time < ca.check_out
   AND lp.end_time   > ca.check_in
  WHERE ca.id = p_attendance_id
    AND ca.check_in  IS NOT NULL
    AND ca.check_out IS NOT NULL;
END;
$$ LANGUAGE plpgsql;


-- ── Validate startup attendance location ──
-- Call after inserting startup_attendance with lat/lng.
-- Updates location_status and location_distance_m.
CREATE OR REPLACE FUNCTION validate_startup_location(p_attendance_id UUID)
RETURNS location_status AS $$
DECLARE
  v_lat        DECIMAL;
  v_lng        DECIMAL;
  v_college_lat DECIMAL;
  v_college_lng DECIMAL;
  v_radius     DECIMAL;
  v_distance   DECIMAL;
  v_status     location_status;
BEGIN
  -- Get attendance coords
  SELECT latitude, longitude INTO v_lat, v_lng
  FROM startup_attendance WHERE id = p_attendance_id;

  IF v_lat IS NULL OR v_lng IS NULL THEN
    RETURN 'pending';
  END IF;

  -- Get college coords from config
  SELECT value::DECIMAL INTO v_college_lat FROM system_config WHERE key = 'college_latitude';
  SELECT value::DECIMAL INTO v_college_lng FROM system_config WHERE key = 'college_longitude';
  SELECT value::DECIMAL INTO v_radius     FROM system_config WHERE key = 'college_radius_meters';

  -- Calculate distance
  v_distance := haversine_distance(v_lat, v_lng, v_college_lat, v_college_lng);

  -- Determine status
  IF v_distance <= v_radius THEN
    v_status := 'valid';
  ELSE
    v_status := 'invalid';
  END IF;

  -- Update the record
  UPDATE startup_attendance
  SET location_status     = v_status,
      location_distance_m = v_distance,
      updated_at          = NOW()
  WHERE id = p_attendance_id;

  RETURN v_status;
END;
$$ LANGUAGE plpgsql;


-- ── auto-update updated_at trigger ──
CREATE OR REPLACE FUNCTION trigger_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_users_updated      BEFORE UPDATE ON users                FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();
CREATE TRIGGER trg_committees_updated  BEFORE UPDATE ON committees           FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();
CREATE TRIGGER trg_startups_updated    BEFORE UPDATE ON startups             FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();
CREATE TRIGGER trg_ca_updated          BEFORE UPDATE ON committee_attendance  FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();
CREATE TRIGGER trg_sa_updated          BEFORE UPDATE ON startup_attendance    FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();


-- ════════════════════════════════════════════════════════════
-- 14. USEFUL VIEWS
-- ════════════════════════════════════════════════════════════

-- ── Committee attendance with lectures covered ──
CREATE OR REPLACE VIEW v_committee_attendance_detail AS
SELECT
  ca.id,
  ca.date,
  c.name          AS committee_name,
  u.name          AS member_name,
  u.roll_number,
  ca.check_in,
  ca.check_out,
  ca.status,
  ARRAY_AGG(lp.code ORDER BY lp.display_order)
    FILTER (WHERE lp.code IS NOT NULL)   AS lectures_covered,
  COUNT(lp.id)                           AS lecture_count,
  marker.name     AS marked_by_name
FROM committee_attendance ca
JOIN committees c    ON c.id  = ca.committee_id
JOIN users u         ON u.id  = ca.user_id
LEFT JOIN users marker ON marker.id = ca.marked_by
LEFT JOIN committee_attendance_lectures cal ON cal.attendance_id = ca.id
LEFT JOIN lecture_periods lp               ON lp.id = cal.lecture_id
GROUP BY ca.id, ca.date, c.name, u.name, u.roll_number,
         ca.check_in, ca.check_out, ca.status, marker.name;


-- ── Startup attendance with location verification ──
CREATE OR REPLACE VIEW v_startup_attendance_detail AS
SELECT
  sa.id,
  sa.date,
  s.name              AS startup_name,
  u.name              AS member_name,
  u.roll_number,
  sa.timeslot,
  sa.status,
  sa.location_status,
  sa.location_distance_m,
  sa.photo_url        IS NOT NULL AS has_photo,
  sa.photo_captured_at,
  marker.name         AS marked_by_name
FROM startup_attendance sa
JOIN startups s    ON s.id  = sa.startup_id
JOIN users u       ON u.id  = sa.user_id
LEFT JOIN users marker ON marker.id = sa.marked_by;


-- ── Daily attendance summary (for admin dashboard) ──
CREATE OR REPLACE VIEW v_daily_summary AS
SELECT
  date,
  'committee'        AS group_type,
  c.name             AS group_name,
  COUNT(*)           AS total_members,
  COUNT(*) FILTER (WHERE ca.status = 'present') AS present_count,
  COUNT(*) FILTER (WHERE ca.status = 'absent')  AS absent_count,
  COUNT(*) FILTER (WHERE ca.status = 'pending') AS pending_count
FROM committee_attendance ca
JOIN committees c ON c.id = ca.committee_id
GROUP BY date, c.name

UNION ALL

SELECT
  date,
  'startup'          AS group_type,
  s.name             AS group_name,
  COUNT(*)           AS total_members,
  COUNT(*) FILTER (WHERE sa.status = 'present')  AS present_count,
  COUNT(*) FILTER (WHERE sa.status = 'absent')   AS absent_count,
  COUNT(*) FILTER (WHERE sa.status = 'pending')  AS pending_count
FROM startup_attendance sa
JOIN startups s ON s.id = sa.startup_id
GROUP BY date, s.name;


-- ════════════════════════════════════════════════════════════
-- 15. SAMPLE SEED DATA (dev only)
-- ════════════════════════════════════════════════════════════

-- ── Admin User ──
INSERT INTO users (id, name, roll_number, email, role) VALUES
  ('a0000000-0000-0000-0000-000000000001', 'Admin User', 'ADMIN001', 'admin@ecell.org', 'admin');

-- ── Committee Heads ──
INSERT INTO users (id, name, roll_number, email, role) VALUES
  ('c1000000-0000-0000-0000-000000000001', 'Aarav Mehta',    'A2024001', 'aarav@ecell.org',    'committee_head'),
  ('c1000000-0000-0000-0000-000000000002', 'Diya Kapoor',    'A2024002', 'diya@ecell.org',     'committee_head'),
  ('c1000000-0000-0000-0000-000000000003', 'Rohan Gupta',    'A2024003', 'rohan@ecell.org',    'committee_head');

-- ── Committee Members ──
INSERT INTO users (id, name, roll_number, email, role) VALUES
  ('c2000000-0000-0000-0000-000000000001', 'Neha Singh',     'A2024010', 'neha@ecell.org',     'committee_member'),
  ('c2000000-0000-0000-0000-000000000002', 'Karan Verma',    'A2024011', 'karan@ecell.org',    'committee_member'),
  ('c2000000-0000-0000-0000-000000000003', 'Priya Joshi',    'A2024012', 'priya.j@ecell.org',  'committee_member'),
  ('c2000000-0000-0000-0000-000000000004', 'Vikram Rao',     'A2024013', 'vikram@ecell.org',   'committee_member'),
  ('c2000000-0000-0000-0000-000000000005', 'Ananya Desai',   'A2024014', 'ananya@ecell.org',   'committee_member'),
  ('c2000000-0000-0000-0000-000000000006', 'Arjun Nair',     'A2024015', 'arjun@ecell.org',    'committee_member');

-- ── Startup Leaders ──
INSERT INTO users (id, name, roll_number, email, role) VALUES
  ('s1000000-0000-0000-0000-000000000001', 'Ishaan Kumar',   'A2024020', 'ishaan@ecell.org',   'startup_leader'),
  ('s1000000-0000-0000-0000-000000000002', 'Meera Patel',    'A2024021', 'meera@ecell.org',    'startup_leader');

-- ── Startup Members ──
INSERT INTO users (id, name, roll_number, email, role) VALUES
  ('s2000000-0000-0000-0000-000000000001', 'Rahul Sharma',   'A2024030', 'rahul@ecell.org',    'startup_member'),
  ('s2000000-0000-0000-0000-000000000002', 'Sneha Iyer',     'A2024031', 'sneha@ecell.org',    'startup_member'),
  ('s2000000-0000-0000-0000-000000000003', 'Aditya Chopra',  'A2024032', 'aditya@ecell.org',   'startup_member'),
  ('s2000000-0000-0000-0000-000000000004', 'Kavya Reddy',    'A2024033', 'kavya@ecell.org',    'startup_member');

-- ── Committees ──
INSERT INTO committees (id, name, description, head_id) VALUES
  ('com00000-0000-0000-0000-000000000001', 'Technical Committee',   'App development and tech infrastructure',  'c1000000-0000-0000-0000-000000000001'),
  ('com00000-0000-0000-0000-000000000002', 'Events Committee',      'All E-Cell events and workshops',          'c1000000-0000-0000-0000-000000000002'),
  ('com00000-0000-0000-0000-000000000003', 'Marketing Committee',   'Brand management and outreach',            'c1000000-0000-0000-0000-000000000003');

-- ── Committee Members ──
INSERT INTO committee_members (committee_id, user_id) VALUES
  -- Technical: head + members
  ('com00000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001'),
  ('com00000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000001'),
  ('com00000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000002'),
  -- Events: head + members
  ('com00000-0000-0000-0000-000000000002', 'c1000000-0000-0000-0000-000000000002'),
  ('com00000-0000-0000-0000-000000000002', 'c2000000-0000-0000-0000-000000000003'),
  ('com00000-0000-0000-0000-000000000002', 'c2000000-0000-0000-0000-000000000004'),
  -- Marketing: head + members
  ('com00000-0000-0000-0000-000000000003', 'c1000000-0000-0000-0000-000000000003'),
  ('com00000-0000-0000-0000-000000000003', 'c2000000-0000-0000-0000-000000000005'),
  ('com00000-0000-0000-0000-000000000003', 'c2000000-0000-0000-0000-000000000006');

-- ── Startups ──
INSERT INTO startups (id, name, description, leader_id, selected_timeslot) VALUES
  ('str00000-0000-0000-0000-000000000001', 'EcoTrack',    'Sustainability tracking platform',  's1000000-0000-0000-0000-000000000001', 'slot_1'),
  ('str00000-0000-0000-0000-000000000002', 'FinPulse',    'Student fintech micro-lending app',  's1000000-0000-0000-0000-000000000002', NULL);

-- ── Startup Members ──
INSERT INTO startup_members (startup_id, user_id) VALUES
  -- EcoTrack: leader + members
  ('str00000-0000-0000-0000-000000000001', 's1000000-0000-0000-0000-000000000001'),
  ('str00000-0000-0000-0000-000000000001', 's2000000-0000-0000-0000-000000000001'),
  ('str00000-0000-0000-0000-000000000001', 's2000000-0000-0000-0000-000000000002'),
  -- FinPulse: leader + members
  ('str00000-0000-0000-0000-000000000002', 's1000000-0000-0000-0000-000000000002'),
  ('str00000-0000-0000-0000-000000000002', 's2000000-0000-0000-0000-000000000003'),
  ('str00000-0000-0000-0000-000000000002', 's2000000-0000-0000-0000-000000000004');


-- ════════════════════════════════════════════════════════════
-- END OF SCHEMA
-- ════════════════════════════════════════════════════════════
