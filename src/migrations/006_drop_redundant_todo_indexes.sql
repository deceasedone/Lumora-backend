-- idx_todos_user_position (user_id, date, position) from 005 already serves
-- lookups by user_id and by (user_id, date); these two only cost writes.
DROP INDEX IF EXISTS idx_todos_user_id;
DROP INDEX IF EXISTS idx_todos_user_date;
