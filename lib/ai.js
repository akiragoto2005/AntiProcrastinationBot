// lib/ai.js
// Uses Groq API (FREE, fast, llama-3.3-70b model)
// Sign up: https://console.groq.com — get free API key

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_API = 'https://api.groq.com/openai/v1/chat/completions';

// ─── System prompt for the AI assistant ──────────────────────────────────────
const SYSTEM_PROMPT = `Ты — строгий, но справедливый коуч-продуктивности в Telegram боте «Анти-прокрастинация».

Твои принципы:
- Ты помогаешь людям не прокрастинировать и реально делать дела
- Ты разбиваешь задачи на конкретные, выполнимые шаги (не абстрактные)
- Ты мотивируешь, но не сюсюкаешь — говоришь прямо
- Ты краток: ответы должны быть короткими и по делу
- Ты понимаешь русский язык и отвечаешь на нём

Правила разбивки задач:
- 3-7 конкретных шагов
- Каждый шаг выполним за 25-45 минут (один Pomodoro)
- Шаги должны быть действиями, не целями (не "изучить тему", а "прочитать главу 3 и выписать ключевые термины")
- Начинай с самого простого шага — чтобы человек начал двигаться`;

// ─── Groq API call ────────────────────────────────────────────────────────────
async function callGroq(messages, maxTokens = 500) {
  const response = await fetch(GROQ_API, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${GROQ_API_KEY}`,
    },
    body: JSON.stringify({
      model: 'llama-3.3-70b-versatile', // Free model on Groq
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        ...messages
      ],
      max_tokens: maxTokens,
      temperature: 0.7,
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    console.error('Groq API error:', err);
    throw new Error('AI unavailable');
  }

  const data = await response.json();
  return data.choices[0].message.content.trim();
}

// ─── AI functions ─────────────────────────────────────────────────────────────

export const ai = {
  // Break a task into concrete steps, returns array of strings
  async breakTaskIntoSteps(taskText) {
    try {
      const prompt = `Разбей эту задачу на конкретные шаги для Pomodoro-сессий. 
Задача: "${taskText}"

Верни ТОЛЬКО JSON массив строк без какого-либо другого текста. Пример:
["Открыть документ и прочитать задание", "Написать план из 5 пунктов", "Написать введение"]

Дай 3-6 шагов. Только JSON, ничего лишнего.`;

      const result = await callGroq([{ role: 'user', content: prompt }], 300);
      
      // Parse JSON from response
      const jsonMatch = result.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        const steps = JSON.parse(jsonMatch[0]);
        if (Array.isArray(steps) && steps.length > 0) {
          return steps.map(s => String(s));
        }
      }
    } catch (err) {
      console.error('AI step breakdown failed:', err);
    }

    // Fallback if AI fails
    return [
      'Изучить задачу и понять что нужно сделать',
      'Собрать нужные материалы и ресурсы',
      'Начать работу над основной частью',
      'Проверить и доработать результат',
    ];
  },

  // Detect if a free-form message is a task description
  async isTaskDescription(text) {
    try {
      const prompt = `Это сообщение описывает задачу/дело которое нужно сделать? 
Текст: "${text}"
Ответь ТОЛЬКО словом: да или нет`;

      const result = await callGroq([{ role: 'user', content: prompt }], 10);
      return result.toLowerCase().includes('да');
    } catch {
      // If AI fails, use simple heuristics
      const taskKeywords = ['надо', 'нужно', 'должен', 'сделать', 'написать', 'выучить', 'подготовить', 'закончить', 'починить'];
      return taskKeywords.some(k => text.toLowerCase().includes(k));
    }
  },

  // Generate a penalty task for skipping a step
  async generatePenaltyTask(skippedStep) {
    try {
      const prompt = `Пользователь пропустил шаг: "${skippedStep}".
Придумай небольшое штрафное упражнение (легкое, но немного неприятное) которое научит его не пропускать шаги.
Например: "Выпить стакан воды и сделать 10 приседаний" или "Написать 3 причины почему важно завершать начатое".
Ответь ТОЛЬКО описанием штрафа, одно предложение.`;

      return await callGroq([{ role: 'user', content: prompt }], 100);
    } catch {
      const fallbacks = [
        'Написать 5 раз: "Я буду доделывать начатое"',
        'Сделать 20 приседаний прямо сейчас',
        'Написать почему этот шаг важен (минимум 3 предложения)',
        'Встать, выпить воды, потянуться и вернуться к работе',
      ];
      return fallbacks[Math.floor(Math.random() * fallbacks.length)];
    }
  },

  // Generate motivational response for non-task messages
  async motivationalResponse(text) {
    try {
      const prompt = `Пользователь написал в анти-прокрастинационный бот: "${text}"
Это не задача, а что-то другое. Ответь коротко и по делу — возможно подбодри, возможно напомни про задачи.
Максимум 2-3 предложения. Можешь предложить добавить задачу командой /task.`;

      return await callGroq([{ role: 'user', content: prompt }], 150);
    } catch {
      return `Привет! Готов помочь тебе не прокрастинировать 💪\nДобавь задачу командой /task или просто напиши что нужно сделать.`;
    }
  },

  // Generate reminder message for Pomodoro check-in
  async generatePomodoroReminder(taskTitle, stepName, minutesLeft) {
    try {
      const prompt = `Напиши короткое напоминание-пинок для человека который делает: "${stepName}" (задача: "${taskTitle}").
Осталось ${minutesLeft} минут до конца Pomodoro. Будь прямым и мотивирующим. Максимум 2 предложения.`;

      return await callGroq([{ role: 'user', content: prompt }], 100);
    } catch {
      return `⏰ Проверка! Ты работаешь над: <b>${stepName}</b>?\nОсталось ${minutesLeft} минут — держись!`;
    }
  },
};
