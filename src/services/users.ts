import { TELEGRAM_USERS_TABLE } from "../config/db.js";
import { supabase } from "../supabase/client.js";

function formatDbError(context: string, err: { message: string; code?: string }): Error {
  return new Error(`${context}: ${err.message} [${err.code ?? "?"}]`);
}

export type TelegramUser = {
  id: string;
  telegram_id: number;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  birth_date: string | null;
  balance_byn: number | null;
  salary_day: number | null;
  advance_day: number | null;
  created_at: string;
  updated_at: string;
};

export async function getUserByTelegramId(
  telegramId: number,
): Promise<TelegramUser | null> {
  const { data, error } = await supabase
    .from(TELEGRAM_USERS_TABLE)
    .select("*")
    .eq("telegram_id", telegramId)
    .maybeSingle();

  if (error) {
    console.error("getUserByTelegramId", error);
    throw formatDbError("Не удалось загрузить профиль", error);
  }

  return data as TelegramUser | null;
}

export type NewTelegramUser = {
  telegram_id: number;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
};

export async function createUser(input: NewTelegramUser): Promise<TelegramUser> {
  const { data, error } = await supabase
    .from(TELEGRAM_USERS_TABLE)
    .insert({
      telegram_id: input.telegram_id,
      username: input.username,
      first_name: input.first_name,
      last_name: input.last_name,
    })
    .select()
    .single();

  if (error) {
    console.error("createUser", error);
    throw formatDbError("Не удалось сохранить профиль", error);
  }

  return data as TelegramUser;
}

export async function updateBirthDate(
  telegramId: number,
  isoDate: string,
): Promise<void> {
  const { error } = await supabase
    .from(TELEGRAM_USERS_TABLE)
    .update({ birth_date: isoDate, updated_at: new Date().toISOString() })
    .eq("telegram_id", telegramId);

  if (error) {
    console.error("updateBirthDate", error);
    throw formatDbError("Не удалось сохранить дату рождения", error);
  }
}

export async function updateFirstName(
  telegramId: number,
  firstName: string,
): Promise<void> {
  const { error } = await supabase
    .from(TELEGRAM_USERS_TABLE)
    .update({ first_name: firstName, updated_at: new Date().toISOString() })
    .eq("telegram_id", telegramId);

  if (error) {
    console.error("updateFirstName", error);
    throw formatDbError("Не удалось сохранить имя", error);
  }
}

export async function updateLastName(
  telegramId: number,
  lastName: string | null,
): Promise<void> {
  const { error } = await supabase
    .from(TELEGRAM_USERS_TABLE)
    .update({ last_name: lastName, updated_at: new Date().toISOString() })
    .eq("telegram_id", telegramId);

  if (error) {
    console.error("updateLastName", error);
    throw formatDbError("Не удалось сохранить фамилию", error);
  }
}

export async function updateBalanceByn(
  telegramId: number,
  balanceByn: number,
): Promise<void> {
  const { error } = await supabase
    .from(TELEGRAM_USERS_TABLE)
    .update({ balance_byn: balanceByn, updated_at: new Date().toISOString() })
    .eq("telegram_id", telegramId);

  if (error) {
    console.error("updateBalanceByn", error);
    throw formatDbError("Не удалось сохранить баланс", error);
  }
}

export async function adjustBalanceByn(
  telegramId: number,
  deltaByn: number,
): Promise<number> {
  const user = await getUserByTelegramId(telegramId);
  if (!user) {
    throw new Error("Пользователь не найден. Сначала пройдите регистрацию: /start");
  }

  const currentBalance = user.balance_byn ?? 0;
  const nextBalance = Math.round((Number(currentBalance) + deltaByn) * 100) / 100;

  await updateBalanceByn(telegramId, nextBalance);
  return nextBalance;
}

export async function updateSalaryDay(
  telegramId: number,
  day: number | null,
): Promise<void> {
  const { error } = await supabase
    .from(TELEGRAM_USERS_TABLE)
    .update({ salary_day: day, updated_at: new Date().toISOString() })
    .eq("telegram_id", telegramId);

  if (error) {
    console.error("updateSalaryDay", error);
    throw formatDbError("Не удалось сохранить день зарплаты", error);
  }
}

export async function updateAdvanceDay(
  telegramId: number,
  day: number | null,
): Promise<void> {
  const { error } = await supabase
    .from(TELEGRAM_USERS_TABLE)
    .update({ advance_day: day, updated_at: new Date().toISOString() })
    .eq("telegram_id", telegramId);

  if (error) {
    console.error("updateAdvanceDay", error);
    throw formatDbError("Не удалось сохранить день аванса", error);
  }
}
