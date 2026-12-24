# Pack Pull backend

Small zero-dependency Node server that adds **Discord login + cloud saves** to the
single-file game. GitHub Pages can only host the static game — this backend must run
somewhere that executes Node (a free Render/Fly/Railway instance works; a local
`node server.js` works for testing).

## What it does

- `GET /auth/login` → redirects to Discord OAuth (`identify` scope).
- `GET /auth/callback` → exchanges the code server-side (using your client secret),
  loads the Discord user, sets an HttpOnly session cookie, redirects back to the game.
- `GET /api/me` → current logged-in user (or 401).
- `GET /api/save` / `POST /api/save` → load/store that Discord user's game progress (JSON).
- `GET /api/players` → other registered players (for Duel/Trading search).
- `POST /auth/logout` → clears the session cookie.
- `GET /health` → `{ok:true}`.

Data is stored in one JSON file (`DATA_FILE`, default `server/data/db.json`).
For small player counts that’s fine. **Note:** on hosts with ephemeral filesystems
(most free tiers), the file is wiped on redeploy/restart unless you attach a
persistent disk and point `DATA_FILE` at it.

## Deploy (example: Render)

1. In Discord’s developer portal (your app): OAuth2 → Redirects → add
   `https://YOUR-BACKEND.onrender.com/auth/callback`.
2. Create a new **Web Service** from this repo:
   - Root directory: `server`
   - Build command: (leave blank, or `npm install` — there are no dependencies)
   - Start command: `npm start` (runs `node server.js`)
   - Add a Persistent Disk if you want saves to survive restarts, and set
     `DATA_FILE` to a path on it (e.g. `/var/data/db.json`).
3. Environment variables (see `.env.example`):
   `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_REDIRECT_URI`,
   `FRONTEND_URL`, `ALLOWED_ORIGINS`.
4. In the game’s `index.html`, set near the top of the script:

   ```js
   const BACKEND_DEFAULT_BASE = "https://YOUR-BACKEND.onrender.com";
   ```

5. Commit/push the game again (GitHub Pages redeploys automatically).
   Players’ progress then syncs to the backend under their Discord account.
   Until step 4 is done, the game keeps working browser-local-only as before.

## Local testing

```sh
cd server
DISCORD_CLIENT_ID=... DISCORD_CLIENT_SECRET=... \
DISCORD_REDIRECT_URI=http://localhost:8787/auth/callback \
FRONTEND_URL=http://localhost:8000/ \
node server.js
```

Serve the game locally on port 8000 (e.g. `npx serve ..` from the repo root, or any
static server), open it, and use “Log in with Discord” — it will route through the backend.
