-- Migration 211: onboarding checklist per user
-- Tracks when a user dismissed/completed the onboarding checklist in the dashboard.
-- NULL = not yet dismissed; timestamp = dismissed at that point.

ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS onboarding_completed_at timestamptz DEFAULT NULL;
