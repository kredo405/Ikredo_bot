import { EXPENSES_TABLE } from "../config/db.js";
import { supabase } from "../supabase/client.js";

export type NewExpense = {
  telegramUserId: number;
  amountByn: number;
  category: string;
  description: string;
};

export async function createExpense(input: NewExpense): Promise<void> {
  const { error } = await supabase.from(EXPENSES_TABLE).insert({
    telegram_user_id: input.telegramUserId,
    amount_byn: input.amountByn,
    category: input.category,
    description: input.description,
  });

  if (error) {
    console.error("createExpense", error);
    throw new Error(`Не удалось сохранить расход: ${error.message} [${error.code ?? "?"}]`);
  }
}
