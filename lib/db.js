// lib/db.js
// Uses Neon PostgreSQL (FREE tier, serverless-compatible)
// Sign up: https://neon.tech — free 512MB database

import { neon } from '@neondatabase/serverless';

const sql = neon(process.env.DATABASE_URL);

// ─── Database initialization ──────────────────────────────────────────────────
// Run this once to create tables (see setup instructions)
export const INIT_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id BIGINT PRIMARY KEY,
  chat_id BIGINT NOT NULL,
  first_name TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tasks (
  id SERIAL PRIMARY KEY,
  user_id BIGINT REFERENCES users(id),
  title TEXT NOT NULL,
  steps JSONB NOT NULL DEFAULT '[]',
  current_step INT DEFAULT 0,
  completed BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS pomodoros (
  id SERIAL PRIMARY KEY,
  user_id BIGINT REFERENCES users(id),
  task_id INT REFERENCES tasks(id),
  started_at TIMESTAMPTZ DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  completed BOOLEAN DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS stats (
  user_id BIGINT PRIMARY KEY REFERENCES users(id),
  completed_tasks INT DEFAULT 0,
  completed_steps INT DEFAULT 0,
  skipped_steps INT DEFAULT 0,
  pomodoros_completed INT DEFAULT 0
);

CREATE TABLE IF NOT EXISTS penalties (
  id SERIAL PRIMARY KEY,
  user_id BIGINT REFERENCES users(id),
  task TEXT NOT NULL,
  done BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS active_pomodoros (
  user_id BIGINT PRIMARY KEY REFERENCES users(id),
  task_id INT REFERENCES tasks(id),
  started_at TIMESTAMPTZ DEFAULT NOW(),
  notified_15 BOOLEAN DEFAULT FALSE,
  notified_end BOOLEAN DEFAULT FALSE
);
`;

// ─── DB operations ────────────────────────────────────────────────────────────

export const db = {
  // Ensure user exists in DB
  async ensureUser(userId, chatId, firstName) {
    await sql`
      INSERT INTO users (id, chat_id, first_name)
      VALUES (${userId}, ${chatId}, ${firstName})
      ON CONFLICT (id) DO UPDATE SET first_name = ${firstName}
    `;
    await sql`
      INSERT INTO stats (user_id)
      VALUES (${userId})
      ON CONFLICT (user_id) DO NOTHING
    `;
  },

  // Create a new task with steps
  async createTask(userId, title, steps) {
    const result = await sql`
      INSERT INTO tasks (user_id, title, steps)
      VALUES (${userId}, ${title}, ${JSON.stringify(steps)})
      RETURNING id
    `;
    return result[0].id;
  },

  // Get task by ID
  async getTask(taskId) {
    const result = await sql`
      SELECT * FROM tasks WHERE id = ${taskId}
    `;
    if (!result[0]) return null;
    const t = result[0];
    return { ...t, steps: Array.isArray(t.steps) ? t.steps : JSON.parse(t.steps) };
  },

  // Get active (non-completed) task for user
  async getActiveTask(userId) {
    const result = await sql`
      SELECT * FROM tasks
      WHERE user_id = ${userId} AND completed = FALSE
      ORDER BY created_at DESC
      LIMIT 1
    `;
    if (!result[0]) return null;
    const t = result[0];
    return { ...t, steps: Array.isArray(t.steps) ? t.steps : JSON.parse(t.steps) };
  },

  // Get all tasks for user
  async getUserTasks(userId) {
    const result = await sql`
      SELECT * FROM tasks
      WHERE user_id = ${userId}
      ORDER BY completed ASC, created_at DESC
      LIMIT 10
    `;
    return result.map(t => ({
      ...t,
      steps: Array.isArray(t.steps) ? t.steps : JSON.parse(t.steps)
    }));
  },

  // Mark current step as done, advance to next
  async completeStep(userId, taskId) {
    const task = await this.getTask(taskId);
    if (!task) return { taskCompleted: false };

    const nextStep = task.current_step + 1;
    const taskCompleted = nextStep >= task.steps.length;

    if (taskCompleted) {
      await sql`
        UPDATE tasks
        SET completed = TRUE, completed_at = NOW()
        WHERE id = ${taskId}
      `;
      await sql`
        UPDATE stats SET completed_tasks = completed_tasks + 1
        WHERE user_id = ${userId}
      `;
    } else {
      await sql`
        UPDATE tasks SET current_step = ${nextStep}
        WHERE id = ${taskId}
      `;
    }

    await sql`
      UPDATE stats SET completed_steps = completed_steps + 1
      WHERE user_id = ${userId}
    `;

    return { taskCompleted, nextStepIndex: nextStep };
  },

  // Skip current step (advances but logs skip)
  async skipStep(userId, taskId) {
    const task = await this.getTask(taskId);
    if (!task) return;

    const nextStep = Math.min(task.current_step + 1, task.steps.length - 1);
    await sql`
      UPDATE tasks SET current_step = ${nextStep}
      WHERE id = ${taskId}
    `;
    await sql`
      UPDATE stats SET skipped_steps = skipped_steps + 1
      WHERE user_id = ${userId}
    `;
  },

  // Start Pomodoro timer
  async startPomodoro(userId, taskId) {
    // Remove old active pomodoro if exists
    await sql`DELETE FROM active_pomodoros WHERE user_id = ${userId}`;
    // Insert new
    await sql`
      INSERT INTO active_pomodoros (user_id, task_id, started_at)
      VALUES (${userId}, ${taskId}, NOW())
    `;
  },

  // Get all active pomodoros (for cron job)
  async getActivePomodoros() {
    return await sql`
      SELECT ap.*, u.chat_id, t.title, t.steps, t.current_step
      FROM active_pomodoros ap
      JOIN users u ON ap.user_id = u.id
      JOIN tasks t ON ap.task_id = t.id
    `;
  },

  // Mark pomodoro notification as sent
  async markPomodoroNotified(userId, type) {
    if (type === '15') {
      await sql`UPDATE active_pomodoros SET notified_15 = TRUE WHERE user_id = ${userId}`;
    } else {
      await sql`UPDATE active_pomodoros SET notified_end = TRUE WHERE user_id = ${userId}`;
      // Complete the pomodoro
      await sql`
        UPDATE stats SET pomodoros_completed = pomodoros_completed + 1
        WHERE user_id = ${userId}
      `;
      await sql`DELETE FROM active_pomodoros WHERE user_id = ${userId}`;
    }
  },

  // Add a penalty task
  async addPenalty(userId, task) {
    await sql`
      INSERT INTO penalties (user_id, task)
      VALUES (${userId}, ${task})
    `;
  },

  // Get user penalties
  async getPenalties(userId) {
    return await sql`
      SELECT * FROM penalties
      WHERE user_id = ${userId}
      ORDER BY done ASC, created_at DESC
      LIMIT 10
    `;
  },

  // Add to stats
  async addStats(userId, field, amount) {
    const allowedFields = ['completed_tasks', 'completed_steps', 'skipped_steps', 'pomodoros_completed'];
    if (!allowedFields.includes(field)) return;
    // Dynamic field update — using tagged template with a map
    const fieldMap = {
      completed_tasks: sql`completed_tasks = completed_tasks + ${amount}`,
      completed_steps: sql`completed_steps = completed_steps + ${amount}`,
      skipped_steps: sql`skipped_steps = skipped_steps + ${amount}`,
      pomodoros_completed: sql`pomodoros_completed = pomodoros_completed + ${amount}`,
    };
    await sql`UPDATE stats SET ${fieldMap[field]} WHERE user_id = ${userId}`;
  },

  // Get user stats
  async getUserStats(userId) {
    const result = await sql`SELECT * FROM stats WHERE user_id = ${userId}`;
    return result[0] || {
      completed_tasks: 0,
      completed_steps: 0,
      skipped_steps: 0,
      pomodoros_completed: 0,
    };
  },
};
