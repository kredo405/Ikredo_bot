import './env.mjs';

const token = process.env.BOT_TOKEN;
const baseUrl = (process.argv[2] || process.env.MINI_APP_URL || '').replace(/\/$/, '');
const webhookPath = process.env.WEBHOOK_PATH || '/api/telegram';
const secret = process.env.TELEGRAM_WEBHOOK_SECRET || '';

if (!token) throw new Error('BOT_TOKEN отсутствует в .env.');
if (!/^[A-Za-z0-9_-]{32,256}$/.test(secret)) throw new Error('Задай TELEGRAM_WEBHOOK_SECRET: случайная строка из 32–256 символов (буквы, цифры, _ или -), одинаковая в локальном .env и Vercel.');
if (!/^https:\/\//i.test(baseUrl)) throw new Error('Передай публичный HTTPS URL Vercel: npm.cmd run set:webhook -- https://your-app.vercel.app');
if (!webhookPath.startsWith('/')) throw new Error('WEBHOOK_PATH должен начинаться с /');

const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ url: `${baseUrl}${webhookPath}`, allowed_updates: ['message'], ...(secret ? { secret_token: secret } : {}) }),
});
const result = await response.json();
if (!response.ok || !result.ok) throw new Error(result.description || `Telegram setWebhook failed (${response.status}).`);
console.log(`Telegram webhook установлен: ${baseUrl}${webhookPath}`);
