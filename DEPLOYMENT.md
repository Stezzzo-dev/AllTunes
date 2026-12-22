# AllTunes production deployment handoff

AllTunes is one product: a public HTTPS music website and an installable PWA built from the same React/Vite frontend, Flask backend, and playback system. This guide recommends hosting, explains the production setup, and lists the checks to run after deployment.

Nothing in this handoff creates an account, purchases a plan, or deploys the app. Those steps need your approval and your accounts.

## Live deployment (22 December 2026)

- **Public URL**: https://alltunes.onrender.com. HTTP redirects to HTTPS.
- **Hosting**: Render Blueprint `AllTunes` with one Free Docker web service `alltunes`, built from GitHub `Stezzzo-dev/AllTunes` (`main`). The initial deployment used commit `5bd6fb7`; Phase 4 is on `main`. When a push does not start a build, use **Manual Deploy > Deploy latest commit** in the Render dashboard, then confirm the live commit matches GitHub.
- **Health**: `/api/health` returns `200` with `ok: true`. Unknown `/api/...` paths return JSON `404`. The single origin serves `/`, `/search`, `/library`, `/stats`, artist and album routes, `/manifest.webmanifest`, `/sw.js`, icons, `/og-image.png`, and `/api`.
- **Canonical URLs**: `render.yaml` copies `RENDER_EXTERNAL_URL` into `SITE_URL`. Server HTML for deep routes and the client app use route-specific canonical, `og:url`, and JSON-LD URLs on `https://alltunes.onrender.com`; `/og-image.png` is `1200x630`.
- **Verified before the Phase 4 deploy on 22 December 2026** with the 40 automated tests, the production build, curl, and desktop headless Chrome (not a real mobile device): local relay `206` byte ranges and full playback; production anonymous relay `503` with the bot-check reason and a working embedded fallback; song results shown before artist/release extras; lazy Settings, Sound Engine, Library, Stats, Lyrics, Artist, Album, and video chunks loaded on demand; Retry recovering after a simulated `503`; service worker `alltunes-shell-v2` precaching 20 shell and lazy-chunk files; offline reload, offline `/library`, offline `/stats`, and an offline artist error with Try again; browser Back/Forward and deep-link reload; playlist creation, adding the current track to a playlist, favorites, queue selection, seek, and Media Session metadata; simulated widths 320, 375, 390, 430, 768, 1024, and 1440 px with zero horizontal overflow and no PlayerBar/navigation overlap; 36 px minimum phone touch targets; and a 60-second playback run with flat JS heap (5.53–5.73 MB). See **Section 6** for the production checks to repeat after each deploy.
- **Known production limits**: Free service sleeps after 15 idle minutes, so the first visit can take about a minute. From Render's outbound network, YouTube answers the anonymous Innertube player with "Sign in to confirm you're not a bot" for all four clients tried (including `IOS_PRODUCER`), so `/api/ytmusic/audio/<videoId>` returns `503` and direct Sound Engine streaming does not play there without a working signed-in session. The PlayerBar shows that reason and offers **Retry** and **Play in video player**; the embedded YouTube fallback works. The same relay works on the local network (`206` byte ranges, `audio/mp4`, full-track playback). This is a host/IP restriction and AllTunes does not bypass it.
- **Videos source**: the optional `YOUTUBE_API_KEY` is not set in Render Environment, so Videos search is reported as unavailable in production. Add it as a secret environment variable in Render to enable it; never commit it.
- **Not verified here**: installing the PWA on a physical device, real iPhone/Android playback, lock-screen and app-switch behavior, and real background audio. Layout and mobile behavior were checked in simulated headless Chromium viewports only.
- **Next steps**: if direct production audio is required, first test the supported signed-in path below (it may still be refused on this host's IP), or run the same Docker image on an always-on host whose network YouTube accepts; upgrade to Starter ($7/month) to avoid cold starts, add a custom domain and set `SITE_URL` to it, add `YOUTUBE_API_KEY` if public Videos search is needed, and run the real-device checks on iPhone and Android.

### Optional signed-in streaming for Render

AllTunes does not bypass YouTube's bot check. The supported signed-in path uses a `ytmusicapi` browser auth file on the server. Even with it, YouTube may still refuse a datacenter IP, and using an account session with the unofficial interface may risk that account. Test with an account you are willing to use for this purpose.

1. On your own computer, in the backend virtual environment, run `ytmusicapi browser` and follow its prompts in the browser. It saves `browser.json` (or the file name you choose) in the backend folder. Do not commit it, paste it in chat, or put it in the repository; it is a full account session, equivalent to a password.
2. In the Render dashboard for the `alltunes` service, open **Environment > Secret Files**, add a secret file named `browser.json`, and set its mount path to `/etc/secrets/browser.json` (or use another Render secret-file mount path).
3. In **Environment**, add `YTMUSIC_AUTH_FILE=/etc/secrets/browser.json`. Save and deploy the latest commit. The secret file is mounted inside the container and is not committed to GitHub.
4. Open `https://alltunes.onrender.com/api/ytmusic/status`. `authMode` should be `browser` and `signedInStreaming` should be `true`. `/api/ytmusic/stream/<videoId>` tries the player with the same session headers (`cookie`, `x-goog-authuser`, `x-goog-visitor-id` only).
5. Test a track in the player. If `/api/ytmusic/audio/<videoId>` still returns `503` with the bot-check reason, this host is still refused even when signed in. Remove the `YTMUSIC_AUTH_FILE` variable and secret file to return to anonymous mode.

This signed-in path was implemented and reviewed but not verified on Render, because no user credentials were supplied. The signed-out relay and the embedded video fallback remain unchanged.

## 1. Current architecture

- **Frontend**: React 19 + Vite 6 in `frontend/`. The production build in `frontend/dist/` contains the website, the PWA manifest, service worker, icons, and social preview image.
- **Backend**: Flask in `backend/app.py`. It provides metadata search, charts, artist/album pages, the audio relay `/api/ytmusic/audio/<videoId>`, video search, and health checks.
- **Playback**: one native `<audio>` element for native songs. On iPhone/iPad it uses the direct native path with loop-wrap handoff and Media Session. On desktop it uses the Web Audio Sound Engine. Embedded video stays in the visible YouTube player. Phase 4 kept these paths and moved playback time into a small external progress store read only by PlayerBar and Now Playing; it also added a stall timeout, Retry, offline messages, and an artwork fallback.
- **Production shape**: one origin. When `frontend/dist/index.html` exists, Flask serves the built website, PWA files, API, and audio relay together. It also serves `index.html` for app routes such as `/search`, `/library`, `/stats`, `/artist/<id>`, and `/album/<id>`, so refresh and direct links work. Unknown `/api/...` paths stay JSON 404 responses.
- **Metadata**: `frontend/index.html` holds canonical, Open Graph, Twitter, and JSON-LD tags. Vite fills the default title/description and `__SITE_URL__` in development or at build time when `SITE_URL` is set. Production builds always leave `__PAGE_URL__` for Flask, which fills canonical, `og:url`, and JSON-LD URLs per request from `SITE_URL`, Render's `RENDER_EXTERNAL_URL`, or the request host. The browser app updates the title, description, canonical URL, and OG/Twitter title/description on navigation.

## 2. Hosting comparison (checked 22 December 2026)

Prices and limits below come from the providers' public pages on 22 December 2026. Check them again before you pay.

| Option | Price and free limits | How it fits AllTunes |
| --- | --- | --- |
| **Render** (recommended) | Free web service: $0, 512 MB RAM, 0.1 CPU, 750 instance hours/month, custom domains and managed TLS, no credit card. Sleeps after 15 idle minutes and wakes in about a minute. Paid always-on web service from **$7/month** (0.5 CPU, 512 MB RAM). 1 CPU / 2 GB is $25/month. Docker supported. | One Docker service serves the React build, Flask API, and audio relay from one HTTPS origin. Environment variables and custom domains are managed in the dashboard. The included `render.yaml` and `Dockerfile` deploy it. Best balance of low cost and low maintenance for the first public launch. |
| **Fly.io** | Free plan: $1 one-time credit without a card, or **$5 of usage each month** after adding a card. A `shared-cpu-1x` Machine with 256 MB is about **$2.19/month**, with 512 MB about **$3.69/month**. Shared IPv4 is free; the first 10 single-hostname TLS certificates are free. | The same Dockerfile works. This is the cheapest always-on container option, but needs the Fly CLI, an app config, region setup, and a credit card for the monthly credit. Good alternative if you are comfortable with Docker and CLI hosting. |
| **Railway** | Free plan: $5 of usage credit each month, up to 1 vCPU / 0.5 GB per service, sleeps after 5–10 minutes without outbound traffic, no credit card. Hobby: **$5/month minimum usage**, including $5 of usage credit; extra usage is billed. | Very quick GitHub deploy and custom domains. Free services sleep, so not ideal for a permanent site. Hobby is usage-based; check the usage estimate before approving. |
| **Vercel / Cloudflare** | Vercel Hobby is $0 for personal, non-commercial projects; Pro is $20 per seat. Vercel can detect Flask and run it as Functions. Cloudflare Pages static hosting is free; Workers Free has 100,000 requests/day and 10 ms CPU per request, Paid starts at $5/month. | Good CDN for a static frontend, but the audio relay needs long-lived streaming responses, byte ranges, and an in-memory stream URL cache. Serverless functions add cold starts and duration limits, and each instance loses the in-memory cache. Cloudflare Workers would need a Flask rewrite. Splitting the frontend and backend adds CORS and two deployments. Not the first choice for this app. |
| **Hetzner Cloud VPS** | CX23 (2 vCPU, 4 GB): **€5.49/month** plus €0.50/month for IPv4 for new orders since 15 June 2026, excluding VAT. A third-party price tracker reported this plan sold out in October 2026; check Hetzner stock. | Cheapest raw always-on server with included traffic. You manage OS updates, firewall, TLS (for example Caddy), backups, monitoring, and security. Good later if you want full control and more scale. |

Sources: [Render pricing](https://render.com/pricing), [Render free plan limits](https://render.com/docs/free), [Render Docker](https://render.com/docs/docker), [Render Flask hosting](https://render.com/hosting/flask), [Fly.io pricing](https://fly.io/pricing), [Fly.io Free plan](https://docs.fly.io/about/free-plan), [Railway pricing](https://railway.com/pricing), [Railway Free plan](https://docs.railway.com/pricing/free-plan), [Vercel plans](https://vercel.com/docs/plans), [Vercel Flask guide](https://vercel.com/kb/guide/ship-a-flask-app-on-vercel), [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Hetzner Cloud pricing overview](https://trackvps.com/hetzner-cloud-pricing).

### Choice

Use **Render, one Docker web service**:

1. Start on the **Free** plan to try the full stack at `https://<name>.onrender.com` with no card.
2. Before you share the site publicly, upgrade the same service to the **Starter** plan ($7/month) so it does not sleep. The first visit after 15 idle minutes takes about a minute to wake on Free, which is poor for a public music site and for an installed app.
3. Add a custom domain in Render. Render provides HTTPS and renews the certificate.
4. Keep the Dockerfile. It also runs on Fly.io, Railway, or any VPS with Docker if you move later.

Render Free supports custom domains and TLS, so you can test a domain before paying.

## 3. Files added for hosting

- `Dockerfile`: builds the frontend with Node 22, then runs Flask with Gunicorn and 8 threads in one Python 3.12 image. Gunicorn is needed because Flask's built-in server is for local development only.
- `.dockerignore`: keeps local virtual environments, `node_modules`, build output, git data, and `.env` files out of the image. `backend/.env` is never copied into the image.
- `render.yaml`: Render Blueprint with one free Docker web service, health check `/api/health`, `YTMUSIC_ENABLED=1`, and `SITE_URL` copied from the service's `RENDER_EXTERNAL_URL`.
- `backend/app.py`: single-origin static hosting, SPA fallback, cache headers, safe path handling, runtime metadata URL filling, `ProxyFix` for HTTPS behind the host's proxy, pooled HTTP connections with finite timeouts (`_TimeoutSession`), bounded TTL metadata caches (`_ResponseCache`), and optional signed-in session headers for player requests (`_player_auth_headers`). Expiring stream URLs keep their existing expiry-aware cache.
- `frontend/vite.config.js`: emits `dist/asset-manifest.json` so the service worker can precache lazy chunks.
- `frontend/public/sw.js`: shell cache `alltunes-shell-v2`, precaching the shell and every hashed asset in the manifest; it never caches `/api/`, range requests, audio, video, or cross-origin requests.
- `backend/requirements.txt`: adds `gunicorn`.
- `backend/.env.example`: lists production variables and `YTMUSIC_AUTH_FILE` notes as comments.

## 4. Deploy to Render (after your approval)

1. Put the project in a GitHub, GitLab, or Bitbucket repository. Render deploys from Git. Do not commit `backend/.env`.
2. In the Render Dashboard, choose **New > Blueprint**, connect the repository, and apply the detected `render.yaml`.
3. Wait for the Docker build and the `/api/health` check to pass. Open the `onrender.com` URL and test search and playback.
4. Add optional variables in the service's **Environment** page:
   - `SITE_URL`: the public HTTPS origin. The Blueprint sets it automatically from `RENDER_EXTERNAL_URL` (the `https://<service>.onrender.com` URL). Render keeps the existing value on later Blueprint syncs, so after you add a custom domain, change `SITE_URL` to that HTTPS origin in the dashboard and deploy again. If it is blank, Flask uses `RENDER_EXTERNAL_URL` and then the request host.
   - `YOUTUBE_API_KEY`: optional. Needed only for the **Videos** source. Restrict the key to YouTube Data API v3 in Google Cloud. Music search, charts, and streaming work without it.
   - `YTMUSIC_ENABLED`: `1` (already set by the Blueprint).
   - `YTMUSIC_AUTH_FILE`: optional signed-in streaming, for example `/etc/secrets/browser.json` pointing at a Render Secret File made with `ytmusicapi browser`. Keep the file private; see **Optional signed-in streaming for Render** above and the account-risk warning. Leave it unset for anonymous mode.
   - `FRONTEND_ORIGINS`: only needed if the frontend runs on a different domain. Same-origin production does not need it.
   - `FRONTEND_DIST`: defaults to `/app/frontend/dist` in the image. Do not change it there.
   - `PORT`: Render sets this for the container. The start command binds to it.
5. Render passes service environment variables to Docker as build arguments. If you change `SITE_URL`, render the service again (or use **Manual Deploy > Clear build cache & deploy**) so the build and runtime values agree. Flask already fills the URLs at runtime, so both paths show the same domain.
6. Custom domain: in the service's **Settings > Custom Domains**, add your domain (and `www` if you want it). Create the DNS records Render shows at your registrar. Wait until Render marks the domain and TLS certificate as active. Then set `SITE_URL` to that HTTPS origin and deploy again.
7. To stop cold starts, change the instance type from Free to **Starter** (0.5 CPU, 512 MB, $7/month). This is a paid change and needs your approval.
8. Rollback: **Deploys** in Render, open an earlier successful deploy, and choose **Rollback**. Playback state lives in the browser, and the stream URL cache is memory-only, so restarts and rollbacks lose no stored music data.

## 5. Local production test

Run the same single-origin shape on your computer before deploying:

```bash
cd frontend
npm ci
npm run build
cd ..
FLASK_DEBUG=0 PORT=5055 backend/.venv/Scripts/python.exe backend/app.py
```

On macOS or Linux, use `backend/.venv/bin/python`. Open `http://127.0.0.1:5055`. Do not run the Vite dev server for this test; Flask serves `frontend/dist` and `/api` together. Set `SITE_URL=http://127.0.0.1:5055` before `npm run build` if you want the build to bake local URLs; otherwise Flask fills them.

With Docker (Docker is not installed on this computer, so this command was not run here):

```bash
docker build -t alltunes .
docker run --rm -p 8000:8000 -e SITE_URL= -e YOUTUBE_API_KEY= alltunes
```

Gunicorn does not run on Windows; use the Flask command above or Docker/WSL for a local Gunicorn test.

## 6. Checks after deployment

- **Pages**: `/`, `/search?q=test`, `/library`, `/stats`, an artist URL, and an album URL load on direct visit and on refresh. Browser Back and Forward work. Unknown paths fall back to Home.
- **API**: `/api/health` returns `{"ok": true, ...}`; search works on the same origin; audio streams from `/api/ytmusic/audio/<videoId>` where YouTube allows the host network (on Render, the bot-check limit in the live deployment section applies; the embedded player remains the fallback).
- **Caching and files**: `/assets/<hash>` has long immutable caching; `/sw.js` is `text/javascript` with `no-cache`; `/manifest.webmanifest` is `application/manifest+json`; `/asset-manifest.json` is JSON and lists the hashed JS/CSS build assets; `/icons/*.png`, `/og-image.png`, and `/favicon.svg` return 200; `/api/unknown` returns JSON 404.
- **API and metadata cache**: `GET /api/ytmusic/search?q=radiohead&type=songs` twice should be fast on the second call; repeat an artist detail URL (`/api/ytmusic/artist/<id>`) within five minutes and expect the in-memory cache to answer; `GET /api/ytmusic/stream/<videoId>` reports the client tried and `GET /api/ytmusic/status` reports `authMode` and `signedInStreaming`. Production anonymous audio may still answer `503` with the bot-check reason; the app must show that reason with Retry and Play in video player.
- **Service worker and offline**: load the site once online and confirm `alltunes-shell-v2` holds the shell plus every lazy chunk from `asset-manifest.json` (20 entries for the Phase 4 build). Then go offline and reload, open `/library` and `/stats` from cache, and confirm an artist route shows an error with Try again instead of an endless spinner.
- **Performance spot checks (optional)**: compare main JS/CSS sizes in the build log, confirm playback position updates in the PlayerBar, search twice with the same query for the cached repeat, and run one track for a minute to confirm the clock keeps moving with no new console errors. Use simulated mobile widths 320, 375, 390, 430, 768, 1024, and 1440 px and check for zero horizontal overflow and at least 36 px phone player controls.
- **Titles and sharing**: each view has its own title, description, and canonical URL. Sharing the root URL shows the 1200×630 preview image. Social platforms cache previews, so test with a fresh URL or their validator after the domain is live.
- **Website in a normal browser**: search, play, pause, next/previous, queue, Now Playing, themes, library, and stats work.
- **Installed PWA**: install from iPhone Safari (**Share > Add to Home Screen**), or from Android/desktop Chrome or Edge (address-bar install icon, or **Settings > Install app** when the browser offers it). Launch from the icon and check standalone window, safe areas, icons, offline app shell, and playback.
- **Background audio**: check on a real iPhone over HTTPS that locked-screen playback, lock-screen controls, previous/next, auto-advance, and app switching still work. The code path was not rewritten, but real-device behavior must be checked on hardware.

## 7. Limits and future growth

- One container handles the current traffic shape well. The stream URL cache is in memory and per process; if you run several instances later, add a shared cache or sticky routing.
- User data (favorites, playlists, queue, settings, listening stats) stays in browser `localStorage`. It is not synced across devices. Accounts and sync would need a database; Render offers Postgres and Key Value as separate services.
- Static files could move to a CDN later while Flask keeps `/api`; the current single origin avoids CORS and keeps setup simple.
- Music streaming uses an unofficial YouTube Music interface and may change. The embedded video fallback remains in place. Anonymous streaming is blocked by YouTube's bot check on Render's Free host network; the optional signed-in browser auth path is unverified there, may still be refused, and carries account risk. It is not a bot-check bypass.
- Real iPhone lock-screen, background, and app-switch playback still need testing on physical hardware; all Phase 4 mobile checks were simulated in headless Chromium.
- Free hosting sleeps. If you need the site always reachable, approve the Starter plan or another always-on option.
