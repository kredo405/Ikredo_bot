type SendReceiptInput = {
  telegramUserId: number;
  telegramUsername: string | null;
  fileId: string;
  mimeType: string;
  fileName: string;
  contentBase64: string;
};

const webhookUrl = process.env.N8N_RECEIPT_WEBHOOK_URL;
const webhookToken = process.env.N8N_RECEIPT_WEBHOOK_TOKEN;
const financeAnalysisWebhookUrl = process.env.N8N_FINANCE_ANALYSIS_WEBHOOK_URL;
const financeAnalysisWebhookToken =
  process.env.N8N_FINANCE_ANALYSIS_WEBHOOK_TOKEN ?? webhookToken;
const financeAgentQuestionWebhookUrl = process.env.N8N_FINANCE_AGENT_QUESTION_WEBHOOK_URL;
const financeAgentQuestionWebhookToken =
  process.env.N8N_FINANCE_AGENT_QUESTION_WEBHOOK_TOKEN ?? webhookToken;

export async function sendReceiptToN8n(input: SendReceiptInput): Promise<void> {
  if (!webhookUrl) {
    throw new Error("Не задан N8N_RECEIPT_WEBHOOK_URL в .env.");
  }

  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(webhookToken ? { Authorization: `Bearer ${webhookToken}` } : {}),
    },
    body: JSON.stringify({
      source: "telegram-bot",
      telegramUserId: input.telegramUserId,
      telegramUsername: input.telegramUsername,
      file: {
        fileId: input.fileId,
        fileName: input.fileName,
        mimeType: input.mimeType,
        contentBase64: input.contentBase64,
      },
      sentAt: new Date().toISOString(),
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`n8n webhook вернул ${res.status}: ${body}`);
  }
}

export async function requestFinanceAnalysisFromN8n(telegramUserId: number): Promise<void> {
  if (!financeAnalysisWebhookUrl) {
    throw new Error("Не задан N8N_FINANCE_ANALYSIS_WEBHOOK_URL в .env.");
  }

  const res = await fetch(financeAnalysisWebhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(financeAnalysisWebhookToken
        ? { Authorization: `Bearer ${financeAnalysisWebhookToken}` }
        : {}),
    },
    body: JSON.stringify({
      source: "telegram-bot",
      event: "finance-analysis-requested",
      telegram_user_id: telegramUserId,
      sentAt: new Date().toISOString(),
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`n8n finance analysis webhook вернул ${res.status}: ${body}`);
  }
}

export async function askFinanceAgentInN8n(
  telegramUserId: number,
  question: string,
): Promise<void> {
  if (!financeAgentQuestionWebhookUrl) {
    throw new Error("Не задан N8N_FINANCE_AGENT_QUESTION_WEBHOOK_URL в .env.");
  }

  const res = await fetch(financeAgentQuestionWebhookUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(financeAgentQuestionWebhookToken
        ? { Authorization: `Bearer ${financeAgentQuestionWebhookToken}` }
        : {}),
    },
    body: JSON.stringify({
      source: "telegram-bot",
      event: "finance-agent-question-requested",
      telegram_user_id: telegramUserId,
      question,
      sentAt: new Date().toISOString(),
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`n8n finance agent question webhook вернул ${res.status}: ${body}`);
  }
}
