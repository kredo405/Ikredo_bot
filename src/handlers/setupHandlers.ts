import { Markup, session, Telegraf } from "telegraf";
import type { BotContext, SessionState } from "../context.js";
import { parseDayOfMonth } from "../lib/dayOfMonth.js";
import { parseIsoDateOnly } from "../lib/dateParse.js";
import { createExpense } from "../services/expenses.js";
import { createIncome } from "../services/incomes.js";
import {
  askFinanceAgentInN8n,
  requestFinanceAnalysisFromN8n,
  sendReceiptToN8n,
} from "../services/n8n.js";
import {
  adjustBalanceByn,
  createUser,
  getUserByTelegramId,
  updateAdvanceDay,
  updateBalanceByn,
  updateBirthDate,
  updateFirstName,
  updateLastName,
  updateSalaryDay,
  type TelegramUser,
} from "../services/users.js";

const financeKb = () =>
  Markup.keyboard([
    [Markup.button.text("Добавить чек")],
    [Markup.button.text("Добавить расход")],
    [Markup.button.text("Добавить доход")],
    [Markup.button.text("ИИ анализ финансов")],
    [Markup.button.text("Спросить ИИ агента об финансах")],
  ])
    .resize()
    .oneTime();

const expenseCategories = [
  "Покупка в магазине",
  "Перевод родственникам",
  "Оплата комунальных",
  "Оплата мобильной связи",
  "Транспорт",
  "Оплата услуг",
  "Оплата кредита(рассрочки)",
  "Оплата подписки",
  "Прочие платежи",
] as const;

const incomeCategories = ["Зарплата", "Аванс", "Перевод", "Прочий доход"] as const;

const expenseCategoriesKb = () =>
  Markup.keyboard([
    [Markup.button.text("Покупка в магазине")],
    [Markup.button.text("Перевод родственникам")],
    [Markup.button.text("Оплата комунальных")],
    [Markup.button.text("Оплата мобильной связи")],
    [Markup.button.text("Транспорт")],
    [Markup.button.text("Оплата услуг")],
    [Markup.button.text("Оплата кредита(рассрочки)")],
    [Markup.button.text("Оплата подписки")],
    [Markup.button.text("Прочие платежи")],
  ])
    .resize()
    .oneTime();

const incomeCategoriesKb = () =>
  Markup.keyboard([
    [Markup.button.text("Зарплата")],
    [Markup.button.text("Аванс")],
    [Markup.button.text("Перевод")],
    [Markup.button.text("Прочий доход")],
  ])
    .resize()
    .oneTime();

const settingsRootKb = () =>
  Markup.keyboard([
    [Markup.button.text("Добавить данные о пользователе")],
    [Markup.button.text("Редактировать данные")],
  ])
    .resize()
    .oneTime();

function formatProfile(u: TelegramUser): string {
  const balance =
    u.balance_byn === null || u.balance_byn === undefined
      ? "не указан"
      : `${Number(u.balance_byn).toFixed(2)} BYN`;
  const salary =
    u.salary_day === null || u.salary_day === undefined ? "не указан" : String(u.salary_day);
  const advance =
    u.advance_day === null || u.advance_day === undefined ? "не указан" : String(u.advance_day);
  return [
    "Настройки профиля",
    "",
    `Имя: ${u.first_name ?? "—"}`,
    `Фамилия: ${u.last_name ?? "—"}`,
    `Дата рождения: ${u.birth_date ?? "не указана"}`,
    `Баланс: ${balance}`,
    `День зарплаты в месяце: ${salary}`,
    `День аванса в месяце: ${advance}`,
    `Username: ${u.username ? `@${u.username}` : "—"}`,
  ].join("\n");
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

async function requireRegisteredUser(ctx: BotContext): Promise<TelegramUser | null> {
  const from = ctx.from;
  if (!from) {
    await ctx.reply("Не удалось определить пользователя. Попробуйте открыть чат с ботом заново.");
    return null;
  }

  const user = await getUserByTelegramId(from.id);
  if (!user) {
    await ctx.reply("Сначала пройдите регистрацию: /start");
    return null;
  }

  return user;
}

function resetSession(ctx: BotContext): void {
  ctx.session.expectingBirthDate = undefined;
  ctx.session.settingsAwaiting = undefined;
  ctx.session.awaitingReceiptPhoto = undefined;
  ctx.session.addingExpenseStep = undefined;
  ctx.session.expenseDraft = undefined;
  ctx.session.addingIncomeStep = undefined;
  ctx.session.incomeDraft = undefined;
  ctx.session.awaitingFinanceAgentQuestion = undefined;
}

export function setupHandlers(bot: Telegraf<BotContext>): void {
  bot.catch((err, ctx) => {
    console.error("Ошибка в обработчике бота:", err);
    const text =
      err instanceof Error && /PGRST205|schema cache|Could not find the table/i.test(err.message)
        ? "База ещё не настроена: создайте таблицу (файл supabase/schema.sql в SQL Editor Supabase) и перезапустите бота."
        : "Сервис временно недоступен. Попробуйте позже.";
    void ctx.reply(text).catch(() => {});
  });

  bot.use(
    session<SessionState, BotContext>({
      defaultSession: () => ({}),
    }),
  );

  bot.start(async (ctx) => {
    const from = ctx.from;
    const chat = ctx.chat;
    if (!from || !chat || chat.type !== "private") {
      await ctx.reply("Бот работает только в личных сообщениях.");
      return;
    }

    let user = await getUserByTelegramId(from.id);
    if (user) {
      await ctx.reply("Вы уже зарегистрированы.");
      return;
    }

    try {
      await createUser({
        telegram_id: from.id,
        username: from.username ?? null,
        first_name: from.first_name ?? null,
        last_name: from.last_name ?? null,
      });
    } catch {
      user = await getUserByTelegramId(from.id);
      if (user) {
        await ctx.reply("Вы уже зарегистрированы.");
        return;
      }
      await ctx.reply("Не удалось завершить регистрацию. Попробуйте позже.");
      return;
    }

    ctx.session.expectingBirthDate = true;
    await ctx.reply(
      "Добро пожаловать! Укажите дату рождения в формате гггг-мм-дд (например, 1990-05-15).",
    );
  });

  bot.command("menu", async (ctx) => {
    if (!ctx.chat || ctx.chat.type !== "private") {
      await ctx.reply("Команда доступна в личном чате.");
      return;
    }
    const user = await getUserByTelegramId(ctx.from!.id);
    if (!user) {
      await ctx.reply("Сначала пройдите регистрацию: /start");
      return;
    }
    await ctx.reply("Выберите действие:", financeKb());
  });

  bot.command("settings", async (ctx) => {
    if (!ctx.chat || ctx.chat.type !== "private") {
      await ctx.reply("Команда доступна в личном чате.");
      return;
    }
    const user = await getUserByTelegramId(ctx.from!.id);
    if (!user) {
      await ctx.reply("Сначала пройдите регистрацию: /start");
      return;
    }

    await ctx.reply("Настройки. Выберите действие:", settingsRootKb());
  });

  bot.command("info", async (ctx) => {
    await ctx.replyWithHTML(
      [
        "<b>Ikredo — твой личный помощник</b>",
        "",
        "Помогает держать финансы под контролем: фиксировать расходы и доходы, отправлять чеки и запускать ИИ-анализ.",
        "",
        "<b>Команды</b>",
        "/start — регистрация",
        "/menu — главное меню",
        "/settings — добавить или изменить данные о себе",
        "/info — справка по боту",
        "/cancel — остановить текущий сценарий",
      ].join("\n"),
    );
  });

  bot.command("cancel", async (ctx) => {
    resetSession(ctx);
    await ctx.reply("Текущий сценарий остановлен. Чтобы продолжить, откройте /menu.", Markup.removeKeyboard());
  });

  /** Редактирование (settings:) и недостающие поля (add:) используют одну очередь ввода. */
  bot.action(/^(settings|add):(birth|name|last|balance|salary|advance)$/, async (ctx) => {
    await ctx.answerCbQuery();
    const user = await requireRegisteredUser(ctx);
    if (!user) {
      return;
    }

    const kind = ctx.match[2];
    if (kind === "birth") {
      ctx.session.settingsAwaiting = "birth_date";
      await ctx.reply(
        "Введите дату рождения в формате гггг-мм-дд (например, 2001-12-31).",
      );
    } else if (kind === "name") {
      ctx.session.settingsAwaiting = "first_name";
      await ctx.reply("Введите имя (до 64 символов).");
    } else if (kind === "last") {
      ctx.session.settingsAwaiting = "last_name";
      await ctx.reply("Введите фамилию (до 64 символов или «-» чтобы очистить).");
    } else if (kind === "balance") {
      ctx.session.settingsAwaiting = "balance_byn";
      await ctx.reply("Введите баланс в BYN (сколько денег у вас сейчас). Пример: 150.50");
    } else if (kind === "salary") {
      ctx.session.settingsAwaiting = "salary_day";
      await ctx.reply(
        "Введите число месяца (1–31), когда вы получаете зарплату. Если не применимо — отправьте «-».",
      );
    } else {
      ctx.session.settingsAwaiting = "advance_day";
      await ctx.reply(
        "Введите число месяца (1–31), когда вы получаете аванс. Если аванса нет — отправьте «-».",
      );
    }
  });

  /** Сценарии: ввод даты при регистрации и полей в настройках */
  bot.on("text", async (ctx, next) => {
    const from = ctx.from;
    if (!from) return next();
    const text = ctx.message.text.trim();

    if (ctx.session.awaitingReceiptPhoto) {
      if (text.startsWith("/")) {
        return next();
      }
      await ctx.reply("Сейчас ожидаю фото чека. Отправьте именно фото.");
      return;
    }

    if (ctx.session.awaitingFinanceAgentQuestion) {
      if (text.startsWith("/")) {
        return next();
      }

      const question = text.trim();
      if (!question) {
        await ctx.reply("Вопрос не может быть пустым. Напишите, что хотите узнать о финансах.");
        return;
      }

      const user = await requireRegisteredUser(ctx);
      if (!user) {
        ctx.session.awaitingFinanceAgentQuestion = undefined;
        return;
      }

      await askFinanceAgentInN8n(from.id, question);
      ctx.session.awaitingFinanceAgentQuestion = undefined;
      await ctx.reply("Вопрос отправлен ИИ агенту ожидайте.", financeKb());
      return;
    }

    if (ctx.session.addingExpenseStep === "amount") {
      const normalized = text.replace(",", ".");
      const amount = Number(normalized);
      if (!Number.isFinite(amount) || amount <= 0) {
        await ctx.reply("Сумма должна быть числом больше 0. Пример: 12.50");
        return;
      }
      ctx.session.expenseDraft = {
        amountByn: Math.round(amount * 100) / 100,
        category: "",
      };
      ctx.session.addingExpenseStep = "category";
      await ctx.reply("Выберите категорию:", expenseCategoriesKb());
      return;
    }

    if (ctx.session.addingExpenseStep === "category") {
      if (!expenseCategories.includes(text as (typeof expenseCategories)[number])) {
        await ctx.reply("Выберите категорию с кнопок ниже.", expenseCategoriesKb());
        return;
      }
      if (!ctx.session.expenseDraft) {
        ctx.session.addingExpenseStep = undefined;
        await ctx.reply("Сессия расхода сброшена. Попробуйте снова: Добавить расход.");
        return;
      }
      ctx.session.expenseDraft.category = text;
      ctx.session.addingExpenseStep = "description";
      await ctx.reply("Опишите платеж.", Markup.removeKeyboard());
      return;
    }

    if (ctx.session.addingExpenseStep === "description") {
      const description = text.trim();
      if (!description) {
        await ctx.reply("Описание не может быть пустым. Опишите платеж.");
        return;
      }
      const draft = ctx.session.expenseDraft;
      if (!draft) {
        ctx.session.addingExpenseStep = undefined;
        await ctx.reply("Сессия расхода сброшена. Попробуйте снова: Добавить расход.");
        return;
      }
      await createExpense({
        telegramUserId: from.id,
        amountByn: draft.amountByn,
        category: draft.category,
        description,
      });
      const newBalance = await adjustBalanceByn(from.id, -draft.amountByn);
      ctx.session.addingExpenseStep = undefined;
      ctx.session.expenseDraft = undefined;
      await ctx.reply(
        `Расход успешно сохранен.\nТекущий баланс: ${newBalance.toFixed(2)} BYN`,
        financeKb(),
      );
      return;
    }

    if (ctx.session.addingIncomeStep === "amount") {
      const normalized = text.replace(",", ".");
      const amount = Number(normalized);
      if (!Number.isFinite(amount) || amount <= 0) {
        await ctx.reply("Сумма должна быть числом больше 0. Пример: 12.50");
        return;
      }
      ctx.session.incomeDraft = {
        amountByn: Math.round(amount * 100) / 100,
      };
      ctx.session.addingIncomeStep = "category";
      await ctx.reply("Выберите категорию:", incomeCategoriesKb());
      return;
    }

    if (ctx.session.addingIncomeStep === "category") {
      if (!incomeCategories.includes(text as (typeof incomeCategories)[number])) {
        await ctx.reply("Выберите категорию с кнопок ниже.", incomeCategoriesKb());
        return;
      }

      const draft = ctx.session.incomeDraft;
      if (!draft) {
        ctx.session.addingIncomeStep = undefined;
        await ctx.reply("Сессия дохода сброшена. Попробуйте снова: Добавить доход.");
        return;
      }

      await createIncome({
        telegramUserId: from.id,
        amountByn: draft.amountByn,
        category: text,
      });
      const newBalance = await adjustBalanceByn(from.id, draft.amountByn);

      ctx.session.addingIncomeStep = undefined;
      ctx.session.incomeDraft = undefined;
      await ctx.reply(
        `Доход успешно сохранен.\nТекущий баланс: ${newBalance.toFixed(2)} BYN`,
        financeKb(),
      );
      return;
    }

    if (ctx.session.expectingBirthDate) {
      const iso = parseIsoDateOnly(text);
      if (!iso) {
        await ctx.reply(
          "Неверный формат. Укажите дату как гггг-мм-дд, например 1995-08-20.",
        );
        return;
      }
      await updateBirthDate(from.id, iso);
      ctx.session.expectingBirthDate = false;
      await ctx.reply(
        `Дата рождения сохранена: ${iso}. Откройте меню: /menu. Настройки: /settings.`,
      );
      return;
    }

    if (ctx.session.settingsAwaiting === "birth_date") {
      const iso = parseIsoDateOnly(text);
      if (!iso) {
        await ctx.reply("Неверный формат. Ожидается гггг-мм-дд, например 2000-01-01.");
        return;
      }
      await updateBirthDate(from.id, iso);
      ctx.session.settingsAwaiting = undefined;
      const user = await getUserByTelegramId(from.id);
      await ctx.reply(user ? formatProfile(user) : "Дата сохранена.");
      return;
    }

    if (ctx.session.settingsAwaiting === "first_name") {
      const name = text.slice(0, 64);
      if (!name) {
        await ctx.reply("Имя не может быть пустым.");
        return;
      }
      await updateFirstName(from.id, name);
      ctx.session.settingsAwaiting = undefined;
      const user = await getUserByTelegramId(from.id);
      await ctx.reply(user ? formatProfile(user) : "Имя сохранено.");
      return;
    }

    if (ctx.session.settingsAwaiting === "last_name") {
      const raw = text.slice(0, 64);
      const lastName = raw === "-" ? null : raw || null;
      await updateLastName(from.id, lastName);
      ctx.session.settingsAwaiting = undefined;
      const user = await getUserByTelegramId(from.id);
      await ctx.reply(user ? formatProfile(user) : "Фамилия сохранена.");
      return;
    }

    if (ctx.session.settingsAwaiting === "balance_byn") {
      const normalized = text.replace(",", ".");
      const amount = Number(normalized);
      if (!Number.isFinite(amount) || amount < 0) {
        await ctx.reply("Введите неотрицательное число, например 0 или 125.40");
        return;
      }
      const rounded = Math.round(amount * 100) / 100;
      await updateBalanceByn(from.id, rounded);
      ctx.session.settingsAwaiting = undefined;
      const user = await getUserByTelegramId(from.id);
      await ctx.reply(user ? formatProfile(user) : "Баланс сохранён.");
      return;
    }

    if (ctx.session.settingsAwaiting === "salary_day") {
      const parsed = parseDayOfMonth(text);
      if (parsed === "invalid") {
        await ctx.reply("Нужно целое число от 1 до 31 или «-», чтобы сбросить.");
        return;
      }
      await updateSalaryDay(from.id, parsed);
      ctx.session.settingsAwaiting = undefined;
      const user = await getUserByTelegramId(from.id);
      await ctx.reply(user ? formatProfile(user) : "День зарплаты сохранён.");
      return;
    }

    if (ctx.session.settingsAwaiting === "advance_day") {
      const parsed = parseDayOfMonth(text);
      if (parsed === "invalid") {
        await ctx.reply("Нужно целое число от 1 до 31 или «-», чтобы сбросить.");
        return;
      }
      await updateAdvanceDay(from.id, parsed);
      ctx.session.settingsAwaiting = undefined;
      const user = await getUserByTelegramId(from.id);
      await ctx.reply(user ? formatProfile(user) : "День аванса сохранён.");
      return;
    }

    return next();
  });

  bot.hears(/^Добавить данные о пользователе$/, async (ctx) => {
    if (!ctx.chat || ctx.chat.type !== "private") {
      return;
    }
    const user = await requireRegisteredUser(ctx);
    if (!user) {
      return;
    }
    const kb = buildAddMissingDataKb(user);
    if (!kb) {
      await ctx.reply(
        "Все основные данные уже указаны.\nПри необходимости измените их через «Редактировать данные».",
      );
      return;
    }
    await ctx.reply("Выберите, какие данные хотите добавить:", kb);
  });

  bot.hears(/^Редактировать данные$/, async (ctx) => {
    if (!ctx.chat || ctx.chat.type !== "private") {
      return;
    }
    const user = await requireRegisteredUser(ctx);
    if (!user) {
      return;
    }
    await ctx.reply(formatProfile(user), editProfileInlineKb());
  });

  bot.hears(/^Добавить чек$/, async (ctx) => {
    const user = await requireRegisteredUser(ctx);
    if (!user) {
      return;
    }

    ctx.session.awaitingReceiptPhoto = true;
    await ctx.reply("Отправьте фото чека одним изображением.", Markup.removeKeyboard());
  });

  bot.on("photo", async (ctx, next) => {
    if (!ctx.session.awaitingReceiptPhoto) {
      return next();
    }

    const photos = ctx.message.photo;
    const bestPhoto = photos[photos.length - 1];
    if (!bestPhoto) {
      await ctx.reply("Не удалось получить фото. Попробуйте ещё раз.");
      return;
    }

    const fileUrl = await ctx.telegram.getFileLink(bestPhoto.file_id);
    const response = await fetch(fileUrl.href);
    if (!response.ok) {
      throw new Error(`Не удалось скачать фото чека: ${response.status}`);
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    const ext = (response.headers.get("content-type") ?? "image/jpeg").includes("png")
      ? "png"
      : "jpg";

    await sendReceiptToN8n({
      telegramUserId: ctx.from.id,
      telegramUsername: ctx.from.username ?? null,
      fileId: bestPhoto.file_id,
      mimeType: response.headers.get("content-type") ?? "image/jpeg",
      fileName: `receipt-${ctx.from.id}-${Date.now()}.${ext}`,
      contentBase64: toBase64(bytes),
    });

    ctx.session.awaitingReceiptPhoto = false;
    await ctx.reply("Чек получен и отправлен в обработку.");
  });

  bot.on("message", async (ctx, next) => {
    if (!ctx.session.awaitingReceiptPhoto) {
      return next();
    }
    if ("photo" in ctx.message) {
      return next();
    }
    await ctx.reply("Нужно отправить именно фото чека.");
  });

  bot.hears(/^Добавить расход$/, async (ctx) => {
    const user = await requireRegisteredUser(ctx);
    if (!user) {
      return;
    }

    ctx.session.addingExpenseStep = "amount";
    ctx.session.expenseDraft = undefined;
    await ctx.reply("Введите сумму в BYN.", Markup.removeKeyboard());
  });

  bot.hears(/^Добавить доход$/, async (ctx) => {
    const user = await requireRegisteredUser(ctx);
    if (!user) {
      return;
    }

    ctx.session.addingIncomeStep = "amount";
    ctx.session.incomeDraft = undefined;
    await ctx.reply("Введите сумму в BYN.", Markup.removeKeyboard());
  });

  bot.hears(/^ИИ анализ финансов$/, async (ctx) => {
    const user = await requireRegisteredUser(ctx);
    if (!user) {
      return;
    }

    await requestFinanceAnalysisFromN8n(ctx.from.id);
    await ctx.reply("Запрос на ИИ анализ финансов отправлен, ожидайте.", Markup.removeKeyboard());
  });

  bot.hears(/^Спросить ИИ агента об финансах$/, async (ctx) => {
    const user = await requireRegisteredUser(ctx);
    if (!user) {
      return;
    }

    ctx.session.awaitingFinanceAgentQuestion = true;
    await ctx.reply(
      [
        "Напишите простым текстом, что вы хотите узнать о своих финансах.",
        "",
        "Например:",
        "Сколько я потратил на кофе в этом месяце?",
        "Исходя из темпа моих трат и даты прихода зарплаты, какой баланс у меня будет через 15 дней? Есть ли риск уйти в ноль?",
      ].join("\n"),
      Markup.removeKeyboard(),
    );
  });

  bot.help(async (ctx) => {
    await ctx.reply(
      [
        "Команды:",
        "/start — регистрация и дата рождения",
        "/menu — раздел Финансы",
        "/settings — данные профиля: добавить или редактировать",
        "/info — справка по возможностям бота",
        "/cancel — остановить текущий сценарий",
      ].join("\n"),
    );
  });
}

function editProfileInlineKb() {
  return Markup.inlineKeyboard([
    [Markup.button.callback("Дата рождения", "settings:birth")],
    [Markup.button.callback("Имя", "settings:name")],
    [Markup.button.callback("Фамилия", "settings:last")],
    [Markup.button.callback("Баланс (BYN)", "settings:balance")],
    [Markup.button.callback("День зарплаты", "settings:salary")],
    [Markup.button.callback("День аванса", "settings:advance")],
  ]);
}

function buildAddMissingDataKb(u: TelegramUser) {
  const rows = [];
  if (!u.birth_date) rows.push([Markup.button.callback("Дата рождения", "add:birth")]);
  if (!u.first_name) rows.push([Markup.button.callback("Имя", "add:name")]);
  if (!u.last_name) rows.push([Markup.button.callback("Фамилия", "add:last")]);
  if (u.balance_byn === null || u.balance_byn === undefined) {
    rows.push([Markup.button.callback("Баланс (BYN)", "add:balance")]);
  }
  if (u.salary_day === null || u.salary_day === undefined) {
    rows.push([Markup.button.callback("День зарплаты", "add:salary")]);
  }
  if (u.advance_day === null || u.advance_day === undefined) {
    rows.push([Markup.button.callback("День аванса", "add:advance")]);
  }
  if (rows.length === 0) return undefined;
  return Markup.inlineKeyboard(rows);
}
