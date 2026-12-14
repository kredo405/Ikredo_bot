import { apiHandler, identify, processTelegramUpdate, runDailyPromptScheduler } from '../local/server.mjs';

async function readJsonBody(req) {
  if (Buffer.isBuffer(req.body)) return JSON.parse(req.body.toString('utf8'));
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body) return JSON.parse(req.body);
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1_000_000) throw Object.assign(new Error('Telegram update is too large.'), { status: 413 });
  }
  return raw ? JSON.parse(raw) : {};
}

export default async function handler(req, res) {
  const url = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);
  const webhookPath = process.env.WEBHOOK_PATH || '/api/telegram';
  if (url.pathname === webhookPath) {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ ok: true, endpoint: 'telegram-webhook' }));
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'GET, POST', 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'Method Not Allowed' }));
    }
    if (!process.env.BOT_TOKEN) {
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'BOT_TOKEN is not configured.' }));
    }
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    if (!expectedSecret && (process.env.NODE_ENV === 'production' || process.env.VERCEL === '1')) {
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'TELEGRAM_WEBHOOK_SECRET is required in production.' }));
    }
    if (expectedSecret && req.headers['x-telegram-bot-api-secret-token'] !== expectedSecret) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'Invalid webhook secret.' }));
    }
    try {
      const update = await readJsonBody(req);
      await processTelegramUpdate(update);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ ok: true }));
    } catch (error) {
      console.error('Telegram webhook error:', error);
      res.writeHead(error.status || 500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ ok: false, error: 'Telegram update could not be processed.' }));
    }
  }

  if (url.pathname === '/api/cron/daily-checkin') {
    if (req.method !== 'GET') {
      res.writeHead(405, { allow: 'GET', 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'Method Not Allowed' }));
    }
    const secret = process.env.CRON_SECRET;
    if (!secret) {
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'CRON_SECRET is required.' }));
    }
    if (req.headers.authorization !== `Bearer ${secret}`) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
    }
    try {
      const result = await runDailyPromptScheduler();
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ ok: true, ...result }));
    } catch (error) {
      console.error('Daily plan cron failed:', error);
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ ok: false, error: 'Daily plan check-in failed.' }));
    }
  }

  if (url.pathname === '/api/health' && req.method === 'GET') {
    const body = JSON.stringify({ ok: true, mode: process.env.SUPABASE_URL ? 'supabase' : 'local', ai: process.env.OPENROUTER_API_KEY ? 'configured' : 'fallback' });
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(body);
  }

  const user = identify(req, url);
  if (user?.auth_error) {
    const body = JSON.stringify({ error: user.error_message });
    res.writeHead(user.auth_error === 'bot_token_missing' ? 503 : 401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(body);
  }
  if (user?.access_denied) {
    const body = JSON.stringify({ error: 'Доступ к IKredo не включён для этого Telegram ID. Узнай свой ID командой /myid и попроси владельца добавить его в TELEGRAM_ALLOWED_USER_IDS.' });
    res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(body);
  }
  if (!user) {
    const body = JSON.stringify({ error: 'Открой IKredo из Telegram.' });
    res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(body);
  }

  try {
    return await apiHandler(req, res, url, user);
  } catch (error) {
    console.error('Vercel API error:', error);
    const body = JSON.stringify({ error: error.message || 'Не удалось выполнить запрос.' });
    res.writeHead(error.status || 400, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(body);
  }
}
