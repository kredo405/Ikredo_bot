import "dotenv/config";
import express from "express";
import { bot } from "./bot.js";

const app = express();
app.use(express.json());

const port = Number(process.env.PORT) || 3000;
const useWebhook = process.env.USE_WEBHOOK === "true";
const baseUrl = process.env.BASE_URL?.replace(/\/$/, "") ?? "";
const webhookPath = process.env.WEBHOOK_PATH ?? "/api/telegram";

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

async function bootstrap(): Promise<void> {
  if (useWebhook) {
    if (!baseUrl) {
      throw new Error("Для USE_WEBHOOK=true укажите BASE_URL (публичный https-URL)");
    }
    app.use(bot.webhookCallback(webhookPath));
    const fullUrl = `${baseUrl}${webhookPath}`;
    await bot.telegram.setWebhook(fullUrl);
    console.log(`Webhook: ${fullUrl}`);
  } else {
    await bot.telegram.deleteWebhook({ drop_pending_updates: false });
    void bot.launch();
    console.log("Бот: long polling");
  }

  app.listen(port, () => {
    console.log(`Express: http://127.0.0.1:${port}`);
  });
}

void bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});

const shutdown = async (signal: string): Promise<void> => {
  console.log(`Завершение (${signal})...`);
  if (!useWebhook) {
    await bot.stop(signal);
  }
  process.exit(0);
};

process.once("SIGINT", () => {
  void shutdown("SIGINT");
});
process.once("SIGTERM", () => {
  void shutdown("SIGTERM");
});
