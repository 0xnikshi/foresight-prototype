import { serve } from "@hono/node-server";
import { createApp } from "./api/app.js";
import { openDb } from "./db/connection.js";
import { seed } from "./db/seed.js";
import { ensureUser, SESSION_TTL_MINUTES } from "./services/auth.js";

// API server only. The admin UI is a separate Vite + Vue app in web/ (port 3000) that proxies /api here.
// Bound to 127.0.0.1 explicitly: on macOS the AirPlay Receiver listens on *:5000 and "localhost" can resolve to it.
const port = Number(process.env.PORT ?? 5000);
const hostname = process.env.HOST ?? "127.0.0.1";
// In-memory by default: every start is a fresh, reproducible demo. Set DB_PATH to persist.
const db = openDb(process.env.DB_PATH ?? ":memory:");
const fresh = !(db.prepare(`SELECT 1 FROM employees LIMIT 1`).get());
if (fresh) seed(db, process.env.CLOCK);
// The demo admin. Stored as a salted scrypt hash; override the password with ADMIN_PASSWORD.
ensureUser(db, { username: "admin", name: "Admin", email: "admin@foresight.com", role: "HR administrator", password: process.env.ADMIN_PASSWORD ?? "foresight@123" });

const app = createApp(db);
app.get("/", (c) => c.json({ service: "foresight-policy-engine", api: "/api", ui: "http://localhost:3000" }));

serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`Foresight API running on http://${hostname}:${port}/api`);
  console.log(`Auth: Bearer tokens from POST /api/auth/login, valid ${SESSION_TTL_MINUTES} minutes.`);
  const count = (from: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${from}`).get() as { n: number }).n;
  console.log(
    fresh
      ? `Seeded sample company (${count("employees")} employees, ${count("rules WHERE deleted_at IS NULL")} rules, history replayed from 2019).`
      : "Using existing database.",
  );
});
