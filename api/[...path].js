import { apiHandler, identify } from '../local/server.mjs';

export default async function handler(req, res) {
  const url = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`);
  if (url.pathname === '/api/health' && req.method === 'GET') {
    const body = JSON.stringify({ ok: true, mode: process.env.SUPABASE_URL ? 'supabase' : 'local', ai: process.env.OPENROUTER_API_KEY ? 'configured' : 'fallback' });
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(body);
  }

  const user = identify(req, url);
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
