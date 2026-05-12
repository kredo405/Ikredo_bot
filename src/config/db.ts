/** Имя таблицы профилей; в Supabase должна существовать (см. supabase/schema.sql). */
export const TELEGRAM_USERS_TABLE =
  process.env.SUPABASE_TELEGRAM_USERS_TABLE ?? "telegram_users";

/** Имя таблицы расходов; в Supabase должна существовать (см. supabase/schema.sql). */
export const EXPENSES_TABLE = process.env.SUPABASE_EXPENSES_TABLE ?? "expenses";

/** Имя таблицы доходов; в Supabase должна существовать (см. supabase/schema.sql). */
export const INCOMES_TABLE = process.env.SUPABASE_INCOMES_TABLE ?? "incomes";
