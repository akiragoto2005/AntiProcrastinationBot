// api/cron.js
// Vercel Cron Job — runs every minute to check Pomodoro timers
// This sends reminders at 15 min mark and end of 25-min Pomodoro

import { db } from '../lib/db.js';
import { ai } from '../lib/ai.js';

const BOT_TOKEN = process.env.BOT_TOKEN;
const API = `https://api.telegram.org/bot${BOT_TOKEN}`;

async function sendMessage(chatId, text, extra = {}) {
  await fetch(`${API}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', ...extra }),
  });
}

export default async function handler(req, res) {
  // Verify this is called by Vercel Cron (or our secret)
  const authHeader = req.headers.authorization;
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const now = new Date();
    const activePomodoros = await db.getActivePomodoros();

    for (const pomodoro of activePomodoros) {
      const startedAt = new Date(pomodoro.started_at);
      const elapsedMinutes = (now - startedAt) / 1000 / 60;
      const steps = Array.isArray(pomodoro.steps) ? pomodoro.steps : JSON.parse(pomodoro.steps);
      const currentStep = steps[pomodoro.current_step] || 'текущий шаг';

      // 15-minute check-in reminder
      if (elapsedMinutes >= 15 && !pomodoro.notified_15) {
        const reminder = await ai.generatePomodoroReminder(
          pomodoro.title,
          currentStep,
          Math.round(25 - elapsedMinutes)
        );

        await sendMessage(pomodoro.chat_id,
          `⏰ <b>15 минут прошло!</b>\n\n` +
          `${reminder}\n\n` +
          `Ещё 10 минут — держись! 💪`,
          {
            reply_markup: JSON.stringify({
              inline_keyboard: [[
                { text: '✅ Уже сделал!', callback_data: `done_step_${pomodoro.task_id}` },
                { text: '😅 Отвлёкся', callback_data: `skip_step_${pomodoro.task_id}` }
              ]]
            })
          }
        );

        await db.markPomodoroNotified(pomodoro.user_id, '15');
      }

      // End of Pomodoro (25 minutes) — big notification
      else if (elapsedMinutes >= 25 && !pomodoro.notified_end) {
        await sendMessage(pomodoro.chat_id,
          `🍅 <b>POMODORO ЗАВЕРШЁН!</b>\n\n` +
          `25 минут работы над: <b>${currentStep}</b>\n\n` +
          `Что делаем дальше?`,
          {
            reply_markup: JSON.stringify({
              inline_keyboard: [
                [
                  { text: '✅ Шаг готов!', callback_data: `done_step_${pomodoro.task_id}` },
                  { text: '⏭ Пропустить', callback_data: `skip_step_${pomodoro.task_id}` }
                ],
                [
                  { text: '☕ Перерыв 5 мин, потом снова', callback_data: `timer_start_${pomodoro.task_id}` }
                ]
              ]
            })
          }
        );

        await db.markPomodoroNotified(pomodoro.user_id, 'end');
      }

      // No response after 30 minutes — punishment ping
      else if (elapsedMinutes >= 35 && pomodoro.notified_end && !pomodoro.punishment_sent) {
        await sendMessage(pomodoro.chat_id,
          `😤 <b>ЭЙ! Уже 35 минут прошло!</b>\n\n` +
          `Ты не ответил что сделал с шагом: <b>${currentStep}</b>\n\n` +
          `Либо отвечай, либо получишь штраф!\n` +
          `За каждые 10 минут молчания — +1 штрафная задача ⚡`
        );
      }
    }

  } catch (err) {
    console.error('Cron error:', err);
  }

  res.status(200).json({ ok: true });
}
