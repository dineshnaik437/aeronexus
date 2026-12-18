# AeroNexus Deployment Guide

AeroNexus runs as a single full-stack Node.js 22 server (`server.ts`) that serves:
- The compiled React + Vite frontend (`dist/`)
- The Express REST API and Twilio webhook (`/api/*`, `/webhooks/twilio`)
- The built-in SQLite Airport Digital Twin database (`node:sqlite`, 17 tables, auto-initialized and seeded on first boot)

---

## Option 1: Publish Directly from Google AI Studio (Recommended — Cloud Run)

1. **Configure Secrets (Recommended before publishing):**
   Open **Settings → Secrets** and add your environment variables:
   - `ADMIN_USERNAME` — your initial administrator username (e.g. `admin`)
   - `ADMIN_PASSWORD` — a strong administrator password (8+ characters)
   - *(Optional)* `GROQ_API_KEY`, `GROQ_PRIMARY_MODEL`, `GROQ_FALLBACK_MODEL` — enables live Groq LLM recovery synthesis (falls back to the validated deterministic engine if omitted)
   - *(Optional)* `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET` — live aircraft telemetry (uses labelled simulated fallback if omitted)
   - *(Optional)* `WEATHER_API_KEY` — live OpenWeatherMap data (uses labelled simulated fallback if omitted)
   - *(Optional)* `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_NUMBER` — live WhatsApp sandbox delivery
   - *(Optional)* `PUBLIC_BASE_URL` — set to your published HTTPS URL (used for QR check-in links and Twilio webhook signature checks; defaults automatically to `APP_URL`)

   > If you leave `ADMIN_USERNAME` / `ADMIN_PASSWORD` blank, the app shows a **First-Run Setup** screen on first visit so you can create and lock the admin account in your browser.

2. **Click Publish:**
   Click the **Publish** button in AI Studio, select your Google Cloud project, and deploy to Cloud Run. AI Studio runs `npm run build` and starts the server with `npm start` (`node server.ts`).

3. **Verify the Live URL:**
   - Open `https://<your-service-url>/api/health` → should return `{"status":"ok", ...}`.
   - Open `https://<your-service-url>/` → sign in (or complete first-run setup).
   - Run the `AI101 HYD · 90m Major Delay` preset in **Disruption Simulator** and approve the resulting plan in **Recovery Centre**.

### Database Persistence Note on Cloud Run
By default, SQLite writes to `./instance/aeronexus.db` (or automatically falls back to `/tmp/aeronexus/aeronexus.db` if the container directory is read-only). Because Cloud Run container storage is temporary, a cold restart or new deployment resets the database and automatically re-seeds the HYD/BOM/VTZ demonstration dataset. For permanent cloud persistence across restarts, attach **Firebase Firestore** or **Cloud SQL (PostgreSQL)**, or deploy to a host with a persistent volume mounted at `DATABASE_PATH`.

---

## Option 2: Deploy to Render, Railway, or Any Node.js 22 Host

1. Push the repository to GitHub (`.env` and `instance/` are already ignored in `.gitignore`).
2. Create a new **Web Service** targeting **Node.js 22+**:
   - **Build Command:** `npm install && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/api/health`
3. Set `NODE_ENV=production`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and any optional API keys in the host's Environment Variables panel.
4. *(Optional)* Attach a persistent disk (e.g. `/var/data`) and set `DATABASE_PATH=/var/data/aeronexus.db` so disruptions, users, and audit logs persist across restarts.
