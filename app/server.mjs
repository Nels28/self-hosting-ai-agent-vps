// A deliberately tiny "agent-ish" service: it takes a message, asks an
// OpenAI-compatible chat API for a reply, and keeps a log in SQLite.
// Zero npm dependencies. Needs Node 22.13+ (built-in node:sqlite).
import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const {
  APP_TOKEN,
  LLM_API_KEY,
  LLM_BASE_URL = "https://api.openai.com/v1",
  LLM_MODEL,
  DATA_DIR = "/data",
  PORT = "3000",
} = process.env;

if (!APP_TOKEN || APP_TOKEN.length < 32) fail("APP_TOKEN must be set and at least 32 characters");
if (!LLM_API_KEY) fail("LLM_API_KEY must be set");
if (!LLM_MODEL) fail("LLM_MODEL must be set");

function fail(msg) {
  console.error("config error: " + msg);
  process.exit(1);
}

const db = new DatabaseSync(`${DATA_DIR}/agent.db`);
db.exec("PRAGMA journal_mode = WAL");
db.exec(`CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  ts TEXT NOT NULL DEFAULT (datetime('now')),
  role TEXT NOT NULL,
  content TEXT NOT NULL
)`);
const insert = db.prepare("INSERT INTO messages (role, content) VALUES (?, ?)");
const recent = db.prepare("SELECT id, ts, role, content FROM messages ORDER BY id DESC LIMIT 20");

const digest = (s) => createHash("sha256").update(s).digest();
const authorized = (req) => {
  const given = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  return timingSafeEqual(digest(given), digest(APP_TOKEN));
};

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

async function readJson(req, limit = 16_384) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error("body too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function askLlm(message) {
  const r = await fetch(`${LLM_BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${LLM_API_KEY}` },
    body: JSON.stringify({ model: LLM_MODEL, messages: [{ role: "user", content: message }] }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`LLM API returned ${r.status}`);
  const data = await r.json();
  return data.choices?.[0]?.message?.content ?? "";
}

createServer(async (req, res) => {
  try {
    if (req.url === "/healthz") return send(res, 200, { ok: true });
    if (!authorized(req)) return send(res, 401, { error: "unauthorized" });

    if (req.method === "GET" && req.url === "/history") {
      return send(res, 200, { messages: recent.all().reverse() });
    }
    if (req.method === "POST" && req.url === "/chat") {
      const { message } = await readJson(req);
      if (typeof message !== "string" || !message.trim()) return send(res, 400, { error: "message required" });
      const reply = await askLlm(message);
      insert.run("user", message);
      insert.run("assistant", reply);
      return send(res, 200, { reply });
    }
    send(res, 404, { error: "not found" });
  } catch (err) {
    console.error(err.message); // never log headers, tokens or env
    send(res, 502, { error: "request failed" });
  }
}).listen(Number(PORT), "0.0.0.0", () => console.log(`listening on :${PORT}`));
