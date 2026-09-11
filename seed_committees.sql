-- Insert 16 requested committees into committees table if they do not already exist
INSERT INTO committees (name, description)
VALUES
  ('Technical', 'App development, web platform, and tech infrastructure'),
  ('Marketing', 'Brand outreach, social media, and marketing campaigns'),
  ('Legal', 'Legal compliance, contracts, and IP guidance'),
  ('Logistics', 'Venue, equipment, and event logistics setup'),
  ('Editing', 'Video editing and post-production content creation'),
  ('Photography', 'Event photo coverage and visual documentation'),
  ('Content Creation', 'Written content, copywriting, and media releases'),
  ('Event Coordination', 'Planning and seamless execution of E-Cell events'),
  ('Sponsorship', 'Corporate partnerships, fundraising, and sponsorships'),
  ('Alumni Relations', 'Alumni network engagement and mentorship programs'),
  ('Project and Partnership', 'Strategic projects and institutional collaborations'),
  ('Designing', 'UI/UX, graphics, poster design, and visual brand assets'),
  ('Membership', 'Student onboarding, member directory, and community growth'),
  ('Administration', 'Overall administrative operations and governance'),
  ('Cultural', 'Cultural events, student engagements, and celebrations'),
  ('Startup', 'Incubation management, startup tracking, and venture support')
ON CONFLICT DO NOTHING;
