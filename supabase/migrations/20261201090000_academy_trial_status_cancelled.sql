-- Academy operations, step 1: a cancelled trial is its own outcome.
-- Enum values cannot be used in the transaction that adds them, so this file
-- runs on its own before 20261201100000_academy_sessions_core.sql.
alter type public.trial_status add value if not exists 'cancelled';
