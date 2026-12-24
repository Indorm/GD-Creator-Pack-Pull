/* Pack Pull backend: Discord OAuth login + per-account cloud saves.
   Zero dependencies (Node built-ins only) so it runs anywhere Node 18+ runs.
   Env vars: PORT, DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_REDIRECT_URI,
   FRONTEND_URL, ALLOWED_ORIGINS, DATA_FILE. See README.md. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 8787);
const CLIENT_ID = process.env.DISCORD_CLIENT_ID || "";
const CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || "";
const REDIRECT_URI = process.env.DISCORD_REDIRECT_URI || `http://localhost:${PORT}/auth/callback`;
const FRONTEND_URL = process.env.FRONTEND_URL || "https://indorm.github.io/GD-Creator-Pack-Pull/";
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "data", "db.json");
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BODY = 2 * 1024 * 1024;
const allowedOrigins = (process.env.ALLOWED_ORIGINS || `${originOf(FRONTEND_URL)},http://localhost:8000,http://127.0.0.1:8000,http://localhost:5500,http://127.0.0.1:5500`)
  .split(",").map(s => s.trim()).filter(Boolean);

function originOf(u){ try { return new URL(u).origin; } catch(e){ return ""; } }
function sha256(s){ return crypto.createHash("sha256").update(String(s)).digest("hex"); }

/* ---------- tiny JSON file DB ---------- */
function defaultDB(){ return {users:{}, saves:{}, sessions:{}, oauthStates:{}}; }
let db = defaultDB();
try { if (fs.existsSync(DATA_FILE)) db = Object.assign(defaultDB(), JSON.parse(fs.readFileSync(DATA_FILE, "utf8").replace(/^\uFEFF/, ""))); } catch(e){ console.error("db load failed:", e.message); }
function saveDB(){
  try {
    fs.mkdirSync(path.dirname(DATA_FILE), {recursive:true});
    const tmp = DATA_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DATA_FILE);
  } catch(e){ console.error("db save failed:", e.message); }
}
function pruneSessions(){
  const now = Date.now(); let changed = false;
  for (const [k,v] of Object.entries(db.sessions)) if (!v || v.expiresAt < now){ delete db.sessions[k]; changed = true; }
  for (const [k,v] of Object.entries(db.oauthStates)) if (!v || v.expiresAt < now){ delete db.oauthStates[k]; changed = true; }
  if (changed) saveDB();
}

/* ---------- http helpers ---------- */
function sendJSON(res, status, obj){
  const body = JSON.stringify(obj);
  res.writeHead(status, {"Content-Type":"application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body)});
  res.end(body);
}
function applyCORS(req, res){
  const origin = req.headers.origin || "";
  const allowAll = allowedOrigins.includes("*");
  if (origin && (allowAll || allowedOrigins.includes(origin))){
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Vary", "Origin");
  }
}
function readBody(req){
  return new Promise((resolve, reject)=>{
    let size = 0; const chunks = [];
    req.on("data", c=>{
      size += c.length;
      if (size > MAX_BODY){ reject(new Error("body_too_large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", ()=>resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}
function parseCookies(req){
  const out = {};
  (req.headers.cookie || "").split(";").forEach(part=>{
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0,i).trim()] = decodeURIComponent(part.slice(i+1).trim());
  });
  return out;
}
function isSecureReq(req){
  return (req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https" || originOf(FRONTEND_URL).startsWith("https://");
}
function sessionCookie(req, token, maxAgeSec){
  const secure = isSecureReq(req) || req.socket && req.socket.encrypted;
  return `pp_session=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax${secure ? "; Secure" : ""}`;
}
function currentUser(req){
  const token = parseCookies(req).pp_session;
  if (!token) return null;
  const s = db.sessions[sha256(token)];
  if (!s || s.expiresAt < Date.now()) return null;
  return db.users[s.userId] || null;
}
function publicUser(u){ return u ? {id:u.id, username:u.username, avatar:u.avatar||null} : null; }
function safeReturnTo(raw){
  if (!raw) return FRONTEND_URL;
  try {
    const u = new URL(raw);
    if (allowedOrigins.includes("*") || allowedOrigins.includes(u.origin)) return u.href;
  } catch(e){}
  return FRONTEND_URL;
}
async function fetchDiscord(pathname, options){
  const r = await fetch("https://discord.com/api" + pathname, options);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch(e){}
  return {status:r.status, json, text};
}

/* ---------- routes ---------- */
const server = http.createServer(async (req, res)=>{
  applyCORS(req, res);
  const url = new URL(req.url, "http://localhost");
  const route = url.pathname.replace(/\/+$/, "") || "/";
  try {
    if (req.method === "OPTIONS"){ res.writeHead(204); res.end(); return; }

    if (req.method === "GET" && route === "/health"){
      return sendJSON(res, 200, {ok:true, service:"packpull-backend"});
    }

    if (req.method === "GET" && route === "/auth/login"){
      if (!CLIENT_ID || !CLIENT_SECRET) return sendJSON(res, 503, {error:"discord_not_configured"});
      const state = crypto.randomBytes(24).toString("hex");
      pruneSessions();
      db.oauthStates[state] = {expiresAt: Date.now() + 10*60*1000, returnTo: safeReturnTo(url.searchParams.get("return") || "")};
      saveDB();
      const params = new URLSearchParams({client_id:CLIENT_ID, response_type:"code", redirect_uri:REDIRECT_URI, scope:"identify", state});
      res.writeHead(302, {Location: "https://discord.com/oauth2/authorize?" + params.toString()});
      return res.end();
    }

    if (req.method === "GET" && route === "/auth/callback"){
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state") || "";
      const entry = db.oauthStates[state];
      const returnTo = entry ? entry.returnTo : FRONTEND_URL;
      if (entry) delete db.oauthStates[state];
      const fail = ()=>{ const sep = returnTo.includes("?") ? "&" : "?"; res.writeHead(302, {Location: returnTo + sep + "login=error"}); res.end(); };
      if (!entry || entry.expiresAt < Date.now() || !code || !CLIENT_ID || !CLIENT_SECRET) { saveDB(); return fail(); }
      const tokenRes = await fetchDiscord("/oauth2/token", {
        method:"POST",
        headers:{"Content-Type":"application/x-www-form-urlencoded"},
        body: new URLSearchParams({grant_type:"authorization_code", code, client_id:CLIENT_ID, client_secret:CLIENT_SECRET, redirect_uri:REDIRECT_URI}).toString()
      });
      const accessToken = tokenRes.json && tokenRes.json.access_token;
      if (!accessToken) return fail();
      const meRes = await fetchDiscord("/users/@me", {headers:{Authorization:"Bearer " + accessToken}});
      const user = meRes.json;
      if (!user || !user.id) return fail();
      const now = Date.now();
      db.users[user.id] = {id:user.id, username:user.username, avatar:user.avatar||null, createdAt:(db.users[user.id] && db.users[user.id].createdAt) || now, lastLoginAt:now};
      const token = crypto.randomBytes(32).toString("hex");
      db.sessions[sha256(token)] = {userId:user.id, expiresAt: now + SESSION_MS};
      saveDB();
      res.writeHead(302, {Location: returnTo, "Set-Cookie": sessionCookie(req, token, Math.floor(SESSION_MS/1000))});
      return res.end();
    }

    if (req.method === "POST" && route === "/auth/logout"){
      const token = parseCookies(req).pp_session;
      if (token) delete db.sessions[sha256(token)];
      saveDB();
      res.setHeader("Set-Cookie", sessionCookie(req, "", 0));
      return sendJSON(res, 200, {ok:true});
    }

    if (req.method === "GET" && route === "/api/me"){
      const u = currentUser(req);
      if (!u) return sendJSON(res, 401, {error:"not_logged_in"});
      return sendJSON(res, 200, {user: publicUser(u)});
    }

    if (req.method === "GET" && route === "/api/save"){
      const u = currentUser(req);
      if (!u) return sendJSON(res, 401, {error:"not_logged_in"});
      const rec = db.saves[u.id];
      return sendJSON(res, 200, {exists: !!rec, save: rec ? rec.data : null, updatedAt: rec ? rec.updatedAt : null});
    }

    if (req.method === "POST" && route === "/api/save"){
      const u = currentUser(req);
      if (!u) return sendJSON(res, 401, {error:"not_logged_in"});
      let body = null;
      try { body = JSON.parse(await readBody(req)); } catch(e){ return sendJSON(res, 400, {error:"invalid_json"}); }
      if (!body || typeof body !== "object" || !Array.isArray(body.collection)) return sendJSON(res, 400, {error:"invalid_save"});
      const updatedAt = Date.now();
      db.saves[u.id] = {data: body, updatedAt};
      db.users[u.id].lastLoginAt = updatedAt;
      saveDB();
      return sendJSON(res, 200, {ok:true, updatedAt});
    }

    if (req.method === "GET" && route === "/api/players"){
      const u = currentUser(req);
      if (!u) return sendJSON(res, 401, {error:"not_logged_in"});
      const players = Object.values(db.users)
        .filter(p => p.id !== u.id)
        .map(p => ({id:p.id, username:p.username, avatar:p.avatar||null, lastLoginAt:p.lastLoginAt||0}))
        .sort((a,b)=>String(a.username).localeCompare(String(b.username)));
      return sendJSON(res, 200, {players});
    }

    return sendJSON(res, 404, {error:"not_found"});
  } catch(err){
    console.error(err);
    try { sendJSON(res, 500, {error:"server_error"}); } catch(e){}
  }
});

server.listen(PORT, ()=>{
  console.log(`Pack Pull backend listening on port ${PORT} (data file: ${DATA_FILE})`);
  console.log(`Discord configured: ${!!(CLIENT_ID && CLIENT_SECRET)}; redirect URI: ${REDIRECT_URI}`);
});
