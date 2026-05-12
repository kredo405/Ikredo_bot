import { Telegraf } from "telegraf";
import type { BotContext } from "./context.js";
import { setupHandlers } from "./handlers/setupHandlers.js";

const token = process.env.BOT_TOKEN;
if (!token) {
  throw new Error("Укажите BOT_TOKEN в .env (см. .env.example)");
}

export const bot = new Telegraf<BotContext>(token);

setupHandlers(bot);
