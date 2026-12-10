const db = require('../config/db');

// @desc    Move a guest's browser-only tasks and journal into their account
// @route   POST /api/import
// One statement, so a batch lands completely or not at all.
const importGuestData = async (req, res) => {
  const { todos, journal } = req.body;

  const todoRows = todos.map((t) => ({
    task: t.task,
    completed: t.completed,
    date: t.date ?? null,
    priority: t.priority,
    tags: t.tags,
    position: t.position,
    notes: t.notes ?? null,
    due_time: t.dueTime ?? null,
    completed_at: t.completed ? t.completedAt ?? new Date().toISOString() : null,
    created_at: t.createdAt ?? null,
  }));
  const journalRows = journal.map((j) => ({
    title: j.title,
    content: j.content,
    created_at: j.createdAt ?? null,
    updated_at: j.updatedAt ?? null,
  }));

  try {
    const result = await db.query(
      `WITH t AS (
         INSERT INTO todos (user_id, task, completed, date, priority, tags, position,
                            notes, due_time, completed_at, created_at)
         SELECT $1, r.task, r.completed, r.date, r.priority, r.tags,
                -- Land after whatever the account already has on that day.
                r.position + COALESCE((SELECT MAX(position) FROM todos
                                       WHERE user_id = $1 AND date IS NOT DISTINCT FROM r.date), 0) + 1,
                r.notes, r.due_time,
                -- LEAST skips NULLs, so guard it or open tasks get a completion time.
                CASE WHEN r.completed_at IS NULL THEN NULL ELSE LEAST(r.completed_at, NOW()) END,
                LEAST(COALESCE(r.created_at, NOW()), NOW())
         FROM jsonb_to_recordset($2::jsonb) AS r(
           task text, completed boolean, date date, priority smallint, tags text[],
           position int, notes text, due_time time, completed_at timestamptz, created_at timestamptz)
         RETURNING 1
       ), j AS (
         INSERT INTO journal_entries (user_id, title, content, created_at, updated_at)
         SELECT $1, r.title, r.content,
                LEAST(COALESCE(r.created_at, NOW()), NOW()),
                LEAST(COALESCE(r.updated_at, r.created_at, NOW()), NOW())
         FROM jsonb_to_recordset($3::jsonb) AS r(
           title text, content text, created_at timestamptz, updated_at timestamptz)
         RETURNING 1
       )
       SELECT (SELECT COUNT(*) FROM t)::int AS todos, (SELECT COUNT(*) FROM j)::int AS journal`,
      [req.user.id, JSON.stringify(todoRows), JSON.stringify(journalRows)]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ message: 'Server error' });
  }
};

module.exports = { importGuestData };
