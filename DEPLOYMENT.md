# Деплой на Vercel

## 1. Переменные окружения

Добавьте в Vercel Project Settings -> Environment Variables:

```env
BOT_TOKEN=
BASE_URL=https://your-project.vercel.app
WEBHOOK_PATH=/api/telegram
TELEGRAM_WEBHOOK_SECRET=

SUPABASE_URL=
SUPABASE_SERVICE_ROLE_KEY=

N8N_RECEIPT_WEBHOOK_URL=
N8N_RECEIPT_WEBHOOK_TOKEN=
N8N_FINANCE_ANALYSIS_WEBHOOK_URL=
N8N_FINANCE_ANALYSIS_WEBHOOK_TOKEN=
N8N_FINANCE_AGENT_QUESTION_WEBHOOK_URL=
N8N_FINANCE_AGENT_QUESTION_WEBHOOK_TOKEN=
```

`TELEGRAM_WEBHOOK_SECRET` и `*_TOKEN` переменные можно оставить пустыми, если они не используются.

## 2. Деплой

Задеплойте проект на Vercel обычным способом через GitHub/Vercel Dashboard или CLI.

После деплоя проверьте healthcheck:

```bash
curl https://your-project.vercel.app/api/health
```

## 3. Привязка Telegram webhook

После первого деплоя установите webhook:

```bash
npm run set:webhook
```

Команда использует `BOT_TOKEN`, `BASE_URL`, `WEBHOOK_PATH` и опционально `TELEGRAM_WEBHOOK_SECRET`.

Для Vercel long polling не нужен: Telegram должен отправлять обновления на `/api/telegram`.
