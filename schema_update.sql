-- 1. Create Ad-Hoc Attendance Table
CREATE TABLE IF NOT EXISTS ad_hoc_attendance (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  roll_number   VARCHAR(30) NOT NULL,
  name          VARCHAR(120),
  user_id       UUID REFERENCES users(id) ON DELETE SET NULL, -- Optional, if the user exists
  date          DATE NOT NULL,
  timeslot      timeslot_enum NOT NULL,
  status        attendance_status NOT NULL DEFAULT 'present',
  marked_by     UUID REFERENCES users(id) ON DELETE SET NULL,
  notes         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Note: No unique constraint on (roll_number, date) because an admin might mark
-- multiple times for different reasons, or we can add one if desired.
-- Let's add one on (roll_number, date, timeslot) to prevent duplicates per slot.
DO $$ 
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_ad_hoc_att') THEN
    ALTER TABLE ad_hoc_attendance ADD CONSTRAINT uq_ad_hoc_att UNIQUE (roll_number, date, timeslot);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_aha_roll ON ad_hoc_attendance(roll_number);
CREATE INDEX IF NOT EXISTS idx_aha_date ON ad_hoc_attendance(date);

-- Trigger for updated_at
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_aha_updated') THEN
    CREATE TRIGGER trg_aha_updated 
    BEFORE UPDATE ON ad_hoc_attendance 
    FOR EACH ROW EXECUTE FUNCTION trigger_set_updated_at();
  END IF;
END $$;
