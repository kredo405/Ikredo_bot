import "dotenv/config";

const token = process.env.BOT_TOKEN;
const baseUrl = process.env.BASE_URL?.replace(/\/$/, "");
const webhookPath = process.env.WEBHOOK_PATH ?? "/api/telegram";
const secretToken = process.env.TELEGRAM_WEBHOOK_SECRET;

if (!token) {
  throw new Error("Укажите BOT_TOKEN в .env или переменных окружения.");
}

if (!baseUrl) {
  throw new Error("Укажите BASE_URL с публичным HTTPS URL деплоя, например https://ikredo.vercel.app.");
}

const webhookUrl = `${baseUrl}${webhookPath.startsWith("/") ? webhookPath : `/${webhookPath}`}`;
const apiUrl = `https://api.telegram.org/bot${token}/setWebhook`;

const response = await fetch(apiUrl, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    url: webhookUrl,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: false,
    ...(secretToken ? { secret_token: secretToken } : {}),
  }),
});

const result = await response.json();
if (!response.ok || !result.ok) {
  throw new Error(`Telegram setWebhook failed: ${JSON.stringify(result)}`);
}

console.log(`Webhook установлен: ${webhookUrl}`);
