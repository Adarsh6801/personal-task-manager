// Creates your single default user in Supabase Auth (no registration page needed)
// Usage: npm run seed:user (after filling .env.local)

import { createClient } from "@supabase/supabase-js";
import fs from "node:fs";
import path from "node:path";

const envPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, "utf8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (!process.env[key]) process.env[key] = val;
  }
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const secretKey = process.env.SUPABASE_SECRET_KEY;
const email = process.env.DEFAULT_USER_EMAIL;
const password = process.env.DEFAULT_USER_PASSWORD;

if (!url || !secretKey || !email || !password) {
  console.error("Missing required env vars in .env.local.");
  process.exit(1);
}

const supabase = createClient(url, secretKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function main() {
  const { data: existing, error: listErr } = await supabase.auth.admin.listUsers();
  if (listErr) throw listErr;

  const found = existing.users.find((u) => u.email === email);
  if (found) {
    console.log(`Default user already exists: ${email} (id: ${found.id})`);
    return;
  }

  const { data, error } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { role: "owner", name: "Owner" },
  });

  if (error) throw error;
  console.log(`Created default user: ${data.user.email} (id: ${data.user.id})`);
}

main().catch((err) => {
  console.error("Seed failed:", err.message);
  process.exit(1);
});
