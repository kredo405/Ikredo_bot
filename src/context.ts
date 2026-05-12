import type { Context } from "telegraf";

export interface SessionState {
  expectingBirthDate?: boolean;
  settingsAwaiting?:
    | "birth_date"
    | "first_name"
    | "last_name"
    | "balance_byn"
    | "salary_day"
    | "advance_day";
  awaitingReceiptPhoto?: boolean;
  addingExpenseStep?: "amount" | "category" | "description";
  expenseDraft?: {
    amountByn: number;
    category: string;
  };
  addingIncomeStep?: "amount" | "category";
  incomeDraft?: {
    amountByn: number;
  };
  awaitingFinanceAgentQuestion?: boolean;
}

export type BotContext = Context & { session: SessionState };
