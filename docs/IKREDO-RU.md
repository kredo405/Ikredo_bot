# IKredo — персональный Telegram ИИ-агент

## Основной сценарий

Пользователь пишет боту обычным сообщением, например «завтра в 10 позвонить маме», «покажи задачи на неделю», «перенеси тренировку на субботу», «я закончил отчёт» или «запомни, что я лучше работаю утром». Модель OpenRouter определяет намерение, а сервер выполняет разрешённое действие и сохраняет данные в Supabase. Удаление задачи требует отдельного подтверждения в течение 15 минут.

Сейчас агент умеет создавать одну или несколько задач, показывать и искать задачи, отмечать выполненные, переносить и редактировать, сохранять заметки во входящие, запоминать и забывать факты, менять личные настройки и отправлять полный экспорт JSON. Удаление задачи и всех данных требует отдельного подтверждения в течение 15 минут. Команды `/today`, `/plan`, `/add`, `/inbox` и `/reflect` сохранены.

## Локальный запуск

1. Создай бота через [@BotFather](https://t.me/BotFather) командой `/newbot` и скопируй токен.
2. Скопируй `.env.example` в `.env` и заполни `BOT_TOKEN`, `OPENROUTER_API_KEY`, а для настоящего хранения — `SUPABASE_URL` и `SUPABASE_SERVICE_ROLE_KEY`.
3. Создай ключ на [OpenRouter](https://openrouter.ai/keys). Настройки по умолчанию: `OPENROUTER_BASE_URL=https://openrouter.ai/api/v1`, `OPENROUTER_MODEL=openai/gpt-4o-mini`. Список моделей и их доступность меняются; можно указать любой подходящий идентификатор OpenRouter в `.env`.
4. В Supabase открой SQL Editor и выполни `supabase/schema.sql`.
5. В PowerShell из папки проекта выполни `npm.cmd run dev:local`, затем открой бота в Telegram и отправь `/start`.

`MINI_APP_URL` пока необязателен. Он нужен только для кнопки Mini App; бот с обычным текстовым чатом работает без неё. Для Mini App в Telegram нужен публичный HTTPS URL.

## Публикация Mini App в Vercel

Проект настроен так, чтобы Vercel раздавал `local/public` как статику, Mini App API и Telegram webhook `/api/telegram` обслуживает Node.js Function из `api/[...path].js`. Framework preset зафиксирован как `Other`, чтобы Vercel не пытался запускать Express builder.

1. Выполни `npm.cmd exec --yes --package=vercel -- vercel login` и заверши вход в аккаунт Vercel.
2. Добавь в Vercel Project → Settings → Environment Variables для Production: `BOT_TOKEN`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `OPENROUTER_BASE_URL`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `MINI_APP_URL` (сам Vercel URL), `WEBHOOK_PATH=/api/telegram`. Если задаёшь `TELEGRAM_WEBHOOK_SECRET`, укажи одинаковое значение в Vercel и локальном `.env`.
3. Из папки проекта выполни `npm.cmd exec --yes --package=vercel -- vercel --prod`.
4. Установи Telegram webhook командой `npm.cmd run set:webhook -- https://твой-проект.vercel.app` (локальный `.env` должен содержать `BOT_TOKEN` и, если используется, `TELEGRAM_WEBHOOK_SECRET`).
5. В BotFather настрой тот же Vercel URL как Main Mini App или кнопку меню. HTTPS включён на Vercel автоматически.

Обычные сообщения Telegram поступают на webhook `/api/telegram`. Mini App API доступен только при валидном Telegram `initData`; локальный `?demo=1` намеренно запрещён на Vercel. Для автоматических напоминаний и ежедневных обзоров нужен отдельный cron/worker; они не запускаются автоматически в Vercel-функциях.

Без Supabase данные сохраняются локально в `local/.local-data.json`; без ключа OpenRouter агент не классифицирует сообщения, а сохраняет их во входящие. При занятых портах сервер автоматически выбирает следующий доступный.

## Хранение и приватность

Supabase service/secret key и OpenRouter API key используются только сервером. Не публикуй `.env` и не помещай ключи в файлы `local/public/`. `ikredo_memories` хранит факты и предпочтения, которые пользователь просит запомнить. Для удаления задачи агент требует сообщение-подтверждение «да, удалить» в течение 15 минут.

Чтобы классифицировать сообщения и находить задачи, OpenRouter получает текст текущего сообщения и ограниченный контекст: названия всех задач (в том числе отмеченных приватными), их статусы и даты, сохранённые факты и часть истории переписки. Заметки к задачам в контекст не включаются. Не отправляй боту данные, которые не хочешь передавать модели и её провайдерам. Сервисный ключ Supabase остаётся на сервере; RLS включён на таблицах.

## Архитектура

- `local/server.mjs` — Telegram long polling для локальной разработки, обработчик сообщений агента, HTTP API Mini App, планировщик.
- `local/ai.mjs` — OpenAI-compatible запросы к OpenRouter, классификация намерений и AI-функции.
- `local/store.mjs` — Supabase REST API и локальный JSON fallback.
- `local/planner.mjs` — планирование, риски, повторения и подбор задач.
- `local/public/` — Mini App, остаётся дополнительным интерфейсом.
- `supabase/schema.sql` — схема Supabase, включая таблицу персональных воспоминаний.
- `tgcloud/` — исходный Serverless scaffold; локальный продукт туда пока не развёрнут.
