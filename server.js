const express = require("express");
const http = require("http");
const path = require("path");
const session = require("express-session");
const SQLiteStoreFactory = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
const db = new SQLiteStoreFactory(path.join(__dirname, "cafe.db"));

db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 username TEXT NOT NULL COLLATE NOCASE UNIQUE,
 password_hash TEXT NOT NULL,
 avatar TEXT NOT NULL DEFAULT '🐱',
 status TEXT NOT NULL DEFAULT 'Sipping something warm ☕',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS messages (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 user_id INTEGER NOT NULL REFERENCES users(id),
 room TEXT NOT NULL,
 body TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS private_messages (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 sender_id INTEGER NOT NULL REFERENCES users(id),
 recipient_id INTEGER NOT NULL REFERENCES users(id),
 body TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS messages_room_id ON messages(room, id);
CREATE INDEX IF NOT EXISTS dm_pair_id ON private_messages(sender_id, recipient_id, id);
`);

app.use(express.json({ limit: "20kb" }));
app.use(express.urlencoded({ extended: false }));
app.set("trust proxy", 1);

const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET || "development-only-change-this-secret-before-deploying",
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
});

app.use(sessionMiddleware);
io.engine.use(sessionMiddleware);
app.use(express.static(path.join(__dirname, "public")));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const chatLimiter = rateLimit({ windowMs: 60 * 1000, limit: 40, standardHeaders: true, legacyHeaders: false });

function cleanText(value, max = 300) {
 return String(value || "").replace(/[<>]/g, "").trim().slice(0, max);
}
function publicUser(row) {
 return row && { id: row.id, username: row.username, avatar: row.avatar, status: row.status };
}
function requireAuth(req, res, next) {
 if (!req.session.userId) return res.status(401).json({ error: "Please log in first." });
 next();
}
function getUser(id) { return db.prepare("SELECT id, username, avatar, status FROM users WHERE id = ?").get(id); }

app.post("/api/register", authLimiter, async (req, res) => {
 const username = cleanText(req.body.username, 18);
 const password = String(req.body.password || "");
 if (!/^[a-zA-Z0-9_]{3,18}$/.test(username)) return res.status(400).json({ error: "Username must be 3–18 characters (letters, numbers, underscores)." });
 if (password.length < 8 || password.length > 72) return res.status(400).json({ error: "Password must be 8–72 characters." });
 const exists = db.prepare("SELECT id FROM users WHERE username = ?").get(username);
 if (exists) return res.status(409).json({ error: "That username is already taken." });
 const hash = await bcrypt.hash(password, 12);
 const result = db.prepare("INSERT INTO users (username, password_hash) VALUES (?, ?)").run(username, hash);
 req.session.userId = result.lastInsertRowid;
 res.json({ user: publicUser(getUser(req.session.userId)) });
});
app.post("/api/login", authLimiter, async (req, res) => {
 const username = cleanText(req.body.username, 18);
 const row = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
 if (!row || !(await bcrypt.compare(String(req.body.password || ""), row.password_hash))) return res.status(401).json({ error: "Username or password is incorrect." });
 req.session.userId = row.id;
 res.json({ user: publicUser(getUser(row.id)) });
});
app.post("/api/logout", requireAuth, (req, res) => {
 const id = req.session.userId;
 req.session.destroy(() => {
  for (const socket of io.sockets.sockets.values()) if (socket.userId === id) socket.disconnect(true);
  res.json({ ok: true });
 });
});
app.get("/api/me", (req, res) => res.json({ user: req.session.userId ? publicUser(getUser(req.session.userId)) : null }));
app.get("/api/users", requireAuth, (req, res) => {
 const users = db.prepare("SELECT id, username, avatar, status FROM users WHERE id != ? ORDER BY username LIMIT 100").all(req.session.userId);
 res.json({ users });
});
app.patch("/api/profile", requireAuth, (req, res) => {
 const avatar = cleanText(req.body.avatar, 8);
 const status = cleanText(req.body.status, 80);
 const allowed = ["🐱","🐻","🐰","🦊","🐼","🐸","🐧","🦋","🍓","🌙","⭐","🐹"];
 if (!allowed.includes(avatar)) return res.status(400).json({ error: "Choose an avatar from the list." });
 db.prepare("UPDATE users SET avatar = ?, status = ? WHERE id = ?").run(avatar, status || "Sipping something warm ☕", req.session.userId);
 const user = publicUser(getUser(req.session.userId));
 io.emit("profile:update", user);
 res.json({ user });
});
app.get("/api/rooms/:room/messages", requireAuth, (req, res) => {
 const room = cleanText(req.params.room, 24);
 const allowed = ["main-hall", "garden", "study-nook", "stargazing"];
 if (!allowed.includes(room)) return res.status(404).json({ error: "Room not found." });
 const messages = db.prepare(`SELECT m.id, m.body, m.created_at, u.id AS user_id, u.username, u.avatar
 FROM messages m JOIN users u ON u.id = m.user_id WHERE m.room = ? ORDER BY m.id DESC LIMIT 60`).all(room).reverse();
 res.json({ messages });
});
app.post("/api/rooms/:room/messages", requireAuth, chatLimiter, (req, res) => {
 const room = cleanText(req.params.room, 24);
 const allowed = ["main-hall", "garden", "study-nook", "stargazing"];
 const body = cleanText(req.body.body, 300);
 if (!allowed.includes(room)) return res.status(404).json({ error: "Room not found." });
 if (!body) return res.status(400).json({ error: "Write a message first." });
 const result = db.prepare("INSERT INTO messages (user_id, room, body) VALUES (?, ?, ?)").run(req.session.userId, room, body);
 const message = db.prepare(`SELECT m.id, m.body, m.created_at, u.id AS user_id, u.username, u.avatar
 FROM messages m JOIN users u ON u.id = m.user_id WHERE m.id = ?`).get(result.lastInsertRowid);
 io.to("room:" + room).emit("room:message", message);
 res.json({ message });
});
app.get("/api/dm/:userId", requireAuth, (req, res) => {
 const other = Number(req.params.userId);
 if (!Number.isInteger(other) || other === req.session.userId) return res.status(400).json({ error: "Invalid conversation." });
 const messages = db.prepare(`SELECT p.id, p.body, p.created_at, p.sender_id, s.username AS sender_name, s.avatar AS sender_avatar
 FROM private_messages p JOIN users s ON s.id = p.sender_id
 WHERE (p.sender_id = ? AND p.recipient_id = ?) OR (p.sender_id = ? AND p.recipient_id = ?)
 ORDER BY p.id DESC LIMIT 80`).all(req.session.userId, other, other, req.session.userId).reverse();
 res.json({ messages });
});
app.post("/api/dm/:userId", requireAuth, chatLimiter, (req, res) => {
 const other = Number(req.params.userId);
 const body = cleanText(req.body.body, 300);
 if (!Number.isInteger(other) || other === req.session.userId || !getUser(other)) return res.status(400).json({ error: "Invalid recipient." });
 if (!body) return res.status(400).json({ error: "Write a message first." });
 const result = db.prepare("INSERT INTO private_messages (sender_id, recipient_id, body) VALUES (?, ?, ?)").run(req.session.userId, other, body);
 const sender = getUser(req.session.userId);
 const message = { id: result.lastInsertRowid, body, created_at: new Date().toISOString(), sender_id: sender.id, sender_name: sender.username, sender_avatar: sender.avatar };
 io.to("user:" + other).emit("dm:message", message);
 io.to("user:" + req.session.userId).emit("dm:message", message);
 res.json({ message });
});

const wrap = (mw) => (socket, next) => mw(socket.request, {}, next);
io.use((socket, next) => {
 const req = socket.request;
 const userId = req.session && req.session.userId;
 if (!userId) return next(new Error("Not authenticated"));
 socket.userId = userId;
 next();
});
io.on("connection", socket => {
 socket.join("user:" + socket.userId);
 socket.on("room:join", room => {
  const allowed = ["main-hall", "garden", "study-nook", "stargazing"];
  if (allowed.includes(room)) {
   for (const r of allowed) socket.leave("room:" + r);
   socket.join("room:" + room);
  }
 });
});

server.listen(PORT, () => console.log(`Virtual Café is running at http://localhost:${PORT}`));
