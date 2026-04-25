// Anti-Procrastination Telegram Bot
// Vercel Serverless Function (webhook handler)

import { db } from '../lib/db.js';
import { ai } from '../lib/ai.js';

const BOT_TOKEN = process.env.BOT_TOKEN;
const API = `https://api.telegram.org/bot${BOT_TOKEN}`;

// ─── Telegram API helpers ─────────────────────────────────────────────────────

async function sendMessage(chatId, text, extra = {}) {
  await fetch(`${API}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', ...extra }),
  });
}

async function answerCallbackQuery(id, text = '') {
  await fetch(`${API}/answerCallbackQuery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callback_query_id: id, text }),
  });
}

// ─── Command handlers ──────────────────────────────────────────────────────────

async function handleStart(chatId, userId, firstName) {
  await db.ensureUser(userId, chatId, firstName);
  await sendMessage(chatId,
    `🔥 <b>Привет, ${firstName}!</b>\n\n` +
    `Я твой личный анти-прокрастинатор. Скажи мне, что надо сделать — я разобью на шаги и не дам отлынивать.\n\n` +
    `<b>Команды:</b>\n` +
    `/task [задача] — добавить задачу и разбить на шаги\n` +
    `/start_timer — запустить Pomodoro (25 мин)\n` +
    `/done — отметить текущий шаг как выполненный\n` +
    `/skip — пропустить шаг (добавит штраф ⚡)\n` +
    `/tasks — список активных задач\n` +
    `/stats — статистика продуктивности\n` +
    `/penalty — посмотреть штрафы\n\n` +
    `💡 Просто напиши что нужно сделать, например:\n<i>«надо сделать диплом»</i>`
  );
}

async function handleTask(chatId, userId, taskText) {
  if (!taskText.trim()) {
    await sendMessage(chatId, '✍️ Напиши задачу после команды. Например:\n/task написать курсовую по истории');
    return;
  }

  await sendMessage(chatId, '🤔 Анализирую задачу и разбиваю на шаги...');

  const steps = await ai.breakTaskIntoSteps(taskText);

  const taskId = await db.createTask(userId, taskText, steps);

  let stepsText = steps.map((s, i) => `  ${i + 1}. ${s}`).join('\n');

  await sendMessage(chatId,
    `✅ <b>Задача добавлена!</b>\n\n` +
    `📋 <b>${taskText}</b>\n\n` +
    `<b>Шаги:</b>\n${stepsText}\n\n` +
    `🍅 Готов начать? /start_timer — запустить Pomodoro (25 мин)\n` +
    `Или /tasks чтобы увидеть все задачи`,
    {
      reply_markup: JSON.stringify({
        inline_keyboard: [[
          { text: '🍅 Запустить Pomodoro', callback_data: `timer_start_${taskId}` },
          { text: '📋 Мои задачи', callback_data: 'show_tasks' }
        ]]
      })
    }
  );
}

async function handleStartTimer(chatId, userId, taskId = null) {
  const activeTask = taskId
    ? await db.getTask(taskId)
    : await db.getActiveTask(userId);

  if (!activeTask) {
    await sendMessage(chatId,
      '📭 Нет активных задач!\n\nДобавь задачу командой /task или просто напиши что нужно сделать.'
    );
    return;
  }

  const currentStep = activeTask.steps[activeTask.current_step] || 'Работай над задачей';

  await db.startPomodoro(userId, activeTask.id);

  await sendMessage(chatId,
    `🍅 <b>Pomodoro запущен!</b>\n\n` +
    `📋 Задача: <b>${activeTask.title}</b>\n` +
    `👉 Текущий шаг: <b>${currentStep}</b>\n\n` +
    `⏱ У тебя <b>25 минут</b>. ФОКУС!\n\n` +
    `❌ Закрой соцсети\n❌ Убери телефон (оставь только меня)\n✅ Делай только этот шаг\n\n` +
    `Через 25 минут я напомню. Удачи! 💪`,
    {
      reply_markup: JSON.stringify({
        inline_keyboard: [[
          { text: '✅ Шаг выполнен!', callback_data: `done_step_${activeTask.id}` },
          { text: '⚡ Пропустить', callback_data: `skip_step_${activeTask.id}` }
        ]]
      })
    }
  );

  // Schedule reminder after 25 minutes via Vercel cron (see cron.js)
  // We store the timer start time in DB and cron checks it
}

async function handleDone(chatId, userId) {
  const activeTask = await db.getActiveTask(userId);
  if (!activeTask) {
    await sendMessage(chatId, '📭 Нет активной задачи. Добавь командой /task');
    return;
  }

  const result = await db.completeStep(userId, activeTask.id);

  if (result.taskCompleted) {
    await db.addStats(userId, 'completed_tasks', 1);
    await sendMessage(chatId,
      `🎉 <b>ЗАДАЧА ВЫПОЛНЕНА!</b>\n\n` +
      `✅ <b>${activeTask.title}</b>\n\n` +
      `Ты молодец! Задача полностью закрыта.\n\n` +
      `📊 /stats — посмотреть статистику\n` +
      `/task — добавить новую задачу`
    );
  } else {
    const nextStep = activeTask.steps[result.nextStepIndex];
    await db.addStats(userId, 'completed_steps', 1);
    await sendMessage(chatId,
      `✅ <b>Шаг выполнен!</b> (${result.nextStepIndex}/${activeTask.steps.length})\n\n` +
      `👉 Следующий шаг: <b>${nextStep}</b>\n\n` +
      `🍅 /start_timer — новый Pomodoro на следующий шаг`,
      {
        reply_markup: JSON.stringify({
          inline_keyboard: [[
            { text: '🍅 Следующий Pomodoro', callback_data: `timer_start_${activeTask.id}` }
          ]]
        })
      }
    );
  }
}

async function handleSkip(chatId, userId) {
  const activeTask = await db.getActiveTask(userId);
  if (!activeTask) {
    await sendMessage(chatId, '📭 Нет активной задачи.');
    return;
  }

  // Add penalty task
  const penaltyTask = await ai.generatePenaltyTask(activeTask.steps[activeTask.current_step]);
  await db.addPenalty(userId, penaltyTask);
  await db.skipStep(userId, activeTask.id);
  await db.addStats(userId, 'skipped_steps', 1);

  await sendMessage(chatId,
    `⚡ <b>Шаг пропущен. Штраф назначен!</b>\n\n` +
    `🔴 Штраф-задача: <b>${penaltyTask}</b>\n\n` +
    `Это дополнится к твоему списку. Не злоупотребляй пропусками!\n\n` +
    `/penalty — посмотреть все штрафы`
  );
}

async function handleTasks(chatId, userId) {
  const tasks = await db.getUserTasks(userId);

  if (!tasks.length) {
    await sendMessage(chatId,
      '📭 Задач пока нет!\n\nДобавь: /task [описание задачи]'
    );
    return;
  }

  let text = '📋 <b>Твои задачи:</b>\n\n';
  tasks.forEach((t, i) => {
    const progress = `${t.current_step}/${t.steps.length}`;
    const status = t.completed ? '✅' : t.current_step > 0 ? '🔄' : '⏳';
    text += `${status} <b>${t.title}</b> [${progress}]\n`;
    if (!t.completed && t.steps[t.current_step]) {
      text += `   👉 ${t.steps[t.current_step]}\n`;
    }
    text += '\n';
  });

  await sendMessage(chatId, text, {
    reply_markup: JSON.stringify({
      inline_keyboard: [[
        { text: '🍅 Запустить таймер', callback_data: 'start_timer_menu' },
        { text: '📊 Статистика', callback_data: 'show_stats' }
      ]]
    })
  });
}

async function handleStats(chatId, userId) {
  const stats = await db.getUserStats(userId);
  const penalties = await db.getPenalties(userId);

  const completionRate = stats.completed_steps + stats.skipped_steps > 0
    ? Math.round((stats.completed_steps / (stats.completed_steps + stats.skipped_steps)) * 100)
    : 0;

  const pomodoroHours = Math.floor((stats.pomodoros_completed * 25) / 60);
  const pomodoroMins = (stats.pomodoros_completed * 25) % 60;

  await sendMessage(chatId,
    `📊 <b>Твоя статистика:</b>\n\n` +
    `✅ Задач выполнено: <b>${stats.completed_tasks}</b>\n` +
    `📝 Шагов выполнено: <b>${stats.completed_steps}</b>\n` +
    `⏭ Шагов пропущено: <b>${stats.skipped_steps}</b>\n` +
    `🎯 Процент выполнения: <b>${completionRate}%</b>\n` +
    `🍅 Pomodoro пройдено: <b>${stats.pomodoros_completed}</b>\n` +
    `⏱ Время в фокусе: <b>${pomodoroHours}ч ${pomodoroMins}м</b>\n` +
    `⚡ Штрафов получено: <b>${penalties.length}</b>\n\n` +
    (completionRate >= 80 ? '🔥 Отличный результат! Ты продуктивный человек!\n' :
     completionRate >= 50 ? '💪 Неплохо! Но можно лучше.\n' :
     '😅 Надо поработать над дисциплиной. Меньше пропусков!\n')
  );
}

async function handlePenalty(chatId, userId) {
  const penalties = await db.getPenalties(userId);

  if (!penalties.length) {
    await sendMessage(chatId, '🎉 Штрафов нет! Ты молодец — не пропускаешь шаги.');
    return;
  }

  let text = '⚡ <b>Твои штрафы:</b>\n\n';
  penalties.forEach((p, i) => {
    const status = p.done ? '✅' : '🔴';
    text += `${status} ${p.task}\n`;
  });
  text += '\n/done_penalty [номер] — отметить штраф как выполненный';

  await sendMessage(chatId, text);
}

// ─── Free-form message (AI task detection) ────────────────────────────────────

async function handleFreeText(chatId, userId, text, firstName) {
  await db.ensureUser(userId, chatId, firstName);

  // Detect if user is describing a task
  const isTask = await ai.isTaskDescription(text);

  if (isTask) {
    await handleTask(chatId, userId, text);
  } else {
    // Generic motivational response
    const reply = await ai.motivationalResponse(text);
    await sendMessage(chatId, reply);
  }
}

// ─── Callback query handler ────────────────────────────────────────────────────

async function handleCallback(chatId, userId, data, queryId, firstName) {
  await answerCallbackQuery(queryId);

  if (data.startsWith('timer_start_')) {
    const taskId = data.replace('timer_start_', '');
    await handleStartTimer(chatId, userId, taskId);
  } else if (data === 'show_tasks') {
    await handleTasks(chatId, userId);
  } else if (data === 'show_stats') {
    await handleStats(chatId, userId);
  } else if (data === 'start_timer_menu') {
    await handleStartTimer(chatId, userId);
  } else if (data.startsWith('done_step_')) {
    await handleDone(chatId, userId);
  } else if (data.startsWith('skip_step_')) {
    await handleSkip(chatId, userId);
  }
}

// ─── Main webhook handler ─────────────────────────────────────────────────────

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(200).json({ ok: true });
  }

  try {
    const update = req.body;

    // Handle callback queries (button presses)
    if (update.callback_query) {
      const { id, from, message, data } = update.callback_query;
      await handleCallback(
        message.chat.id,
        from.id,
        data,
        id,
        from.first_name
      );
      return res.status(200).json({ ok: true });
    }

    // Handle messages
    if (!update.message?.text) {
      return res.status(200).json({ ok: true });
    }

    const { text, chat, from } = update.message;
    const chatId = chat.id;
    const userId = from.id;
    const firstName = from.first_name || 'друг';

    // Parse commands
    if (text.startsWith('/start')) {
      await handleStart(chatId, userId, firstName);
    } else if (text.startsWith('/task ') || text.startsWith('/task')) {
      const taskText = text.replace('/task', '').trim();
      await handleTask(chatId, userId, taskText);
    } else if (text.startsWith('/start_timer')) {
      await handleStartTimer(chatId, userId);
    } else if (text.startsWith('/done')) {
      await handleDone(chatId, userId);
    } else if (text.startsWith('/skip')) {
      await handleSkip(chatId, userId);
    } else if (text.startsWith('/tasks')) {
      await handleTasks(chatId, userId);
    } else if (text.startsWith('/stats')) {
      await handleStats(chatId, userId);
    } else if (text.startsWith('/penalty')) {
      await handlePenalty(chatId, userId);
    } else {
      await handleFreeText(chatId, userId, text, firstName);
    }

  } catch (err) {
    console.error('Bot error:', err);
  }

  res.status(200).json({ ok: true });
}
