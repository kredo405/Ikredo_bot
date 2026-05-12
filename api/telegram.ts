import "dotenv/config";
import { bot } from "../src/bot.js";

const webhookPath = process.env.WEBHOOK_PATH ?? "/api/telegram";
const secretToken = process.env.TELEGRAM_WEBHOOK_SECRET;
const webhookCallback = bot.webhookCallback(
  webhookPath,
  secretToken ? { secretToken } : undefined,
);

export default async function handler(req: any, res: any): Promise<void> {
  if (req.method === "GET") {
    res.status(200).json({ ok: true, endpoint: "telegram-webhook" });
    return;
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    res.status(405).json({ ok: false, error: "Method Not Allowed" });
    return;
  }

  await webhookCallback(req, res);
}
