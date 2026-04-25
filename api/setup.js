// api/setup.js
// Call this once to register Telegram webhook
// GET https://your-bot.vercel.app/api/setup?secret=YOUR_SETUP_SECRET

import { db } from '../lib/db.js';

export default async function handler(req, res) {
  const { secret } = req.query;

  if (secret !== process.env.SETUP_SECRET) {
    return res.status(401).json({ error: 'Bad secret' });
  }

  const BOT_TOKEN = process.env.BOT_TOKEN;
  const VERCEL_URL = process.env.VERCEL_URL || process.env.NEXT_PUBLIC_VERCEL_URL;

  try {
    // 1. Set webhook
    const webhookUrl = `https://${VERCEL_URL}/api/bot`;
    const webhookRes = await fetch(
      `https://api.telegram.org/bot${BOT_TOKEN}/setWebhook`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: webhookUrl }),
      }
    );
    const webhookData = await webhookRes.json();

    // 2. Init database tables
    const { INIT_SQL } = await import('../lib/db.js');
    // Execute each statement separately
    const statements = INIT_SQL
      .split(';')
      .map(s => s.trim())
      .filter(s => s.length > 0);

    for (const stmt of statements) {
      // Using neon directly for setup
      const { neon } = await import('@neondatabase/serverless');
      const sql = neon(process.env.DATABASE_URL);
      await sql(stmt);
    }

    res.status(200).json({
      webhook: webhookData,
      database: 'Tables created successfully',
      webhookUrl,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
