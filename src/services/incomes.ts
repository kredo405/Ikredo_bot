import { INCOMES_TABLE } from "../config/db.js";
import { supabase } from "../supabase/client.js";

export type NewIncome = {
  telegramUserId: number;
  amountByn: number;
  category: string;
};

export async function createIncome(input: NewIncome): Promise<void> {
  const { error } = await supabase.from(INCOMES_TABLE).insert({
    telegram_user_id: input.telegramUserId,
    amount_byn: input.amountByn,
    category: input.category,
  });

  if (error) {
    console.error("createIncome", error);
    throw new Error(`Не удалось сохранить доход: ${error.message} [${error.code ?? "?"}]`);
  }
}
