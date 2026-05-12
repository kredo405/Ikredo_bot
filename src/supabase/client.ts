import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  throw new Error(
    "Задайте SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY в .env для работы с базой.",
  );
}

export const supabase = createClient(url, key);
