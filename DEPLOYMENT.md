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

### Hosting diagnosis (23 December 2026): proven self-hosted path

A controlled comparison confirmed that YouTube's bot check is tied to the Render host network, not to the AllTunes code. The live Render deployment is unchanged (`16e6fcd`).

- **Same test, two networks**: from this home computer and from Render at the same time, the same seven video IDs were sent through the same anonymous Innertube player requests (same client list and order: `IOS_PRODUCER`, `VISIONOS` with `visitorData`, `ANDROID`, `IOS`). Both sides ran `ytmusicapi 1.12.4`, `YTMUSIC_ENABLED=1`, and `authMode=none` (no auth file, no cookies).
- **Result**: the home network got `playabilityStatus: OK` with `audio/mp4` (AAC) from all four clients for all seven tracks. Render answered `503 stream_blocked` with `LOGIN_REQUIRED` from all four clients for the six current tracks and returned `200` only for the control track `dQw4w9WgXcQ`. Render's `/api/ytmusic/audio/<videoId>` with `Range: bytes=0-0` answered `503` bot-check JSON for the six tracks and `206` for the control. The block happens at the Innertube player request, before the audio CDN relay.
- **What changed from local to hosted operation**: in local development the browser calls Vite on `localhost:5173`, Vite proxies `/api` to Flask on `127.0.0.1:5000`, and Flask calls YouTube from the home IP. In production the browser calls Flask on `alltunes.onrender.com`, and Flask calls YouTube from Render's datacenter IP. The request path, headers, payloads, and frontend relay URL are the same. Other datacenter hosts (Fly.io, Railway, Hetzner) were not tested because no accounts or payment approvals exist; they likely receive the same bot check from their datacenter IPs.
- **Proven alternative**: the same production build served from this home computer through a free HTTPS Cloudflare quick tunnel (`trycloudflare.com`). Through the public HTTPS URL:
  - 7 of 7 tracks returned `HTTP 200` full files with exact `Content-Length` (3,449,447 to 4,440,097 bytes) and `audio/mp4; codecs="mp4a.40.2"`; the SHA-256 hashes matched direct local Flask responses.
  - Range checks passed: `bytes=0-1` returned `206` with 2 bytes, `bytes=0-` returned one 1 MiB chunk (`206`, `Content-Range: bytes 0-1048575/4440097`), a range crossing the 1 MiB boundary matched the full file, `bytes=-500` matched the file tail hash, and `bytes=99999999-` returned `416` JSON with `Content-Range: bytes */4440097`.
  - Five sequential 1 MiB browser-style ranges assembled the complete 4,440,097-byte file with a matching SHA-256 hash. Ten repeated probes per track all returned `206` (median 0.50 to 0.51 s, max 0.65 s).
  - Search for "Bruno Mars" returned 20 songs, and the first result streamed with `206`. Time to first byte was 1.03 to 1.42 s; full downloads took 2.95 to 3.70 s on this connection.
  - In a browser (Playwright) over the public HTTPS URL, a search for "Taylor Swift The Fate of Ophelia" played the first result: the audio element had `readyState 4`, `paused: false`, no error, and advanced from 0:01 to 0:53 with the Sound Engine on. Next track "Patient Zero" also played (0:02 to 0:38 before pausing). Now Playing opened, Media Session metadata showed the track with state `playing`, the service worker was active and controlling, and there were 0 console errors or warnings. Playback ran for about 90 s across two tracks without a stall; a full-length track was not played to its end in the browser, but all seven complete files downloaded and hashed correctly.
- **Recommendation**: keep Render live as the public website, video fallback, and rollback. To restore direct audio for real users, run the same app on an always-on computer you control and publish it through a permanent free HTTPS tunnel. This keeps the existing frontend, backend, relay, and PWA unchanged.
  - **Tailscale Funnel** (free personal account, no domain needed): install Tailscale on the Windows PC, sign in, and enable Funnel for the local Flask port. It gives a stable `https://<device>.<tailnet>.ts.net` HTTPS URL.
  - **Cloudflare Named Tunnel** (free Cloudflare account plus a domain on Cloudflare DNS): create a named tunnel and a public hostname for the local Flask port, then run `cloudflared` as a service.
  - **Cloudflare quick tunnel** (`cloudflared tunnel --url http://127.0.0.1:5057`) needs no account but gives a new random URL each restart, has no uptime guarantee, and is for testing only. It was used for the proof above and was stopped afterwards.
- **Home-hosted run steps (Windows)**:
  ```bash
  cd frontend
  npm ci
  npm run build
  cd ..
  FLASK_DEBUG=0 HOST=127.0.0.1 PORT=5057 backend/.venv/Scripts/python.exe backend/app.py
  ```
  Keep `YTMUSIC_AUTH_FILE` unset and open the tunnel to `http://127.0.0.1:5057`. Check `/api/health` and `/api/ytmusic/status` on the HTTPS URL, then search and play. Keep the computer awake and online; the home upload connection is the stream limit (about 4 MB per track in this test). The app is served from the new HTTPS origin, so install the PWA again from that URL; a PWA already installed from `alltunes.onrender.com` stays tied to Render until reinstalled. See **Section 2** for the hosting comparison and **Section 4** for Render rollback.
- **Status**: Tailscale Funnel is now the primary public HTTPS endpoint (see **Home hosting finalized (Phase 3)** below). No domain was registered and no paid service was added. Render remains the live fallback.

### Tailscale Funnel isolated setup (23 December 2026)

Tailscale Funnel runs on the home PC as the primary public HTTPS endpoint. The Render fallback and its configuration are unchanged. See **Home hosting finalized (Phase 3)** below for the final startup, recovery, reboot, and security results.

- **Official Funnel facts** (Tailscale docs checked 23 December 2026): Funnel is in beta and available on all plans, including the free Personal plan ($0, non-commercial, up to 6 users and unlimited devices). It needs no custom domain. It uses a stable name under the tailnet domain (`<device>.<tailnet>.ts.net`), listens only on ports 443, 8443, and 10000 over TLS, and can reverse-proxy to a local HTTP server. Tailscale says Funnel traffic has non-configurable bandwidth limits but publishes no number. Funnel requires MagicDNS, HTTPS certificates, and the `funnel` node attribute; the CLI setup asked for account approval once, and no payment step was needed. `--bg` keeps Funnel running across reboots and `tailscale down`/`up`. On Windows the funnel command runs from an Administrator console; unattended mode keeps Tailscale connected without a signed-in user. Node keys expire after 180 days by default, so disable key expiry for this trusted device in the Tailscale admin console.
- **Installed and enabled**: Tailscale 1.106.6, Windows service `Tailscale` (Automatic), signed in to the tailnet; MagicDNS on; unattended mode on (`tailscale set --unattended=true`). Funnel runs in the background for `https://alltunes.tail656ae8.ts.net` (renamed from `boiboi` in Phase 5) and proxies only `/` to `http://127.0.0.1:5057`. Flask stays bound to `127.0.0.1` and debug is off. `YTMUSIC_AUTH_FILE` is unset. No other local port is exposed by Funnel.
- **Isolation tests (23 December 2026)**: `/api/health` and `/api/ytmusic/status` returned 200 (`authMode: none`, `ytmusicapi 1.12.4`); `/`, `/manifest.webmanifest`, `/sw.js`, and `/asset-manifest.json` returned 200; the HSTS header was present. Search for `Bruno Mars` and `Taylor Swift` returned 20 results each and the first result streamed with 206. Full-file audio: 8 of 8 tracks returned HTTP 200 with exact `Content-Length` and AAC `audio/mp4`; the hash values matched the local server for the two tracks compared directly and matched the earlier test values for the other tracks (except `tYvFa2ARD24`, which was new in this test). Tracks: `phLb_SoPBlA`, `7nVctvQVz0U`, `aAkMkVFwAoo`, `wnTz65qqxI0`, `Qs0Yrzza6ng`, `fcnDmrtj6Sk`, `tYvFa2ARD24`, and `dQw4w9WgXcQ` (control). First audio byte took 0.41 to 1.14 s; full downloads took 1.10 to 1.69 s (faster than the quick tunnel, which took 2.95 to 3.70 s). Ranges: `bytes=0-1` -> 206 with 2 bytes; `bytes=0-` -> 206 with 1 MiB; a range across the 1 MiB boundary (`bytes=1048570-1048585`) and `bytes=-500` matched the full file; `bytes=99999999-` -> 416 JSON with `Content-Range: bytes */4440097`; five sequential 1 MiB ranges rebuilt the 4,440,097-byte file with a matching hash in 2.67 s. Repeated probes: 40 of 40 returned 206 (5 per track), median 0.49 s, max 0.82 s. Browser checks over HTTPS: audio source was `https://alltunes.tail656ae8.ts.net/api/ytmusic/audio/...`; secure context; no insecure resources; 0 console errors (1 harmless AudioContext autoplay warning before a click); service worker active with scope `https://alltunes.tail656ae8.ts.net/`; manifest loaded; Media Session state `playing`; Now Playing opened; next track played. Songs played: "Not Like Us", "I Don't Like (feat. Lil Reese)", and "Dai Dai". "Dai Dai" was tested again after a backend restart under the SYSTEM startup task.
- **Restart and reliability**: stopping Flask makes Funnel answer `502 Bad Gateway` with an empty body for `/` and `/api/*`. Starting Flask again recovers immediately (health 200; range 206). Restarting the Tailscale service resumes Funnel automatically; public health returned 200 within 1 s after the check. A real internet drop and a full Windows restart were not performed; Tailscale service restart and scheduled-task start were used instead. In Phase 5 the service worker was changed to return the cached app shell for navigation requests on 502/503/504, so an installed app opened while Flask is down shows the shell instead of Funnel's 502; API and audio requests still fail until Flask returns, and a first visit with no cached shell still shows 502.
- **Startup automation**: `scripts/alltunes-server.ps1` starts, stops, or reports the local Flask server (`start`, `stop`, `status`). State and logs use `%LOCALAPPDATA%\AllTunes` for the account that runs it (the SYSTEM profile for the boot task). Task Scheduler task `AllTunes Backend` runs that script at startup as `NT AUTHORITY\SYSTEM`; its last run result was 0 and the backend ran as SYSTEM. Funnel is handled by the Tailscale service and its background `--bg` setting, so no separate tunnel task is needed. Tested: task start, elevated stop, and restart through the task. Remove the task from an Administrator console with `schtasks /Delete /TN "AllTunes Backend" /F`.
- **Start and stop**:
  - Start: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\alltunes-server.ps1 start`, or let the boot task start it. Check with the same command using `status`.
  - Stop: disable the task first, then run the script with `stop` from an Administrator PowerShell. Without disabling the task, the Phase 3 one-minute watchdog starts Flask again. See **Startup and shutdown commands** below.
  - Turn the public URL off while keeping Tailscale: Administrator console `tailscale funnel --https=443 off`. Turn it on again: `tailscale funnel --bg --https=443 http://127.0.0.1:5057`.
  - Stop Tailscale entirely: Administrator console `net stop Tailscale` (start it with `net start Tailscale`). Funnel is off while the service is stopped.
- **Migration status (Phase 3)**: Home hosting is now the primary public site. Keep one origin. The Funnel URL serves the frontend, API, service worker, and audio relay from the same Flask server, so no proxy, CORS, or API base change was needed. Render's `alltunes.onrender.com` stays live as the fallback. Existing PWA installs from Render stay tied to Render and must be reinstalled from the Funnel HTTPS URL because service workers and storage are per origin; the Funnel origin has its own service worker. Videos search is enabled on the home `.env`. Optionally disable node key expiry in the Tailscale admin console, and install the PWA on a phone from the new URL. A custom domain later would again change the origin and require a PWA reinstall. Render remains untouched.

### URL change, fixes, and optimization (Phase 5, 23 December 2026)

AllTunes moved to a cleaner free public URL on the same home-hosted Tailscale Funnel node. Render remains the unchanged fallback.

- **New primary URL**: https://alltunes.tail656ae8.ts.net. The Tailscale machine was renamed from `BoiBoi` to `alltunes`; the tailnet suffix `tail656ae8.ts.net` is fixed by Tailscale. Funnel was reset and reapplied with `tailscale funnel --bg --https=443 http://127.0.0.1:5057`. Flask stays on `127.0.0.1:5057`; no router port was opened and no paid service or domain was added.
- **Old URL and browser data**: the old `boiboi.tail656ae8.ts.net` hostname no longer resolves locally or serves publicly (TLS handshake fails at the Funnel ingress). Rollback: run `tailscale set --hostname=BoiBoi` as Administrator, then reset and reapply Funnel. Browser storage and an installed PWA are tied to the old origin; install the app again from the new URL and start with fresh browser data.
- **Public verification (23 December 2026)**: Cloudflare and Google public DNS returned A and AAAA records for `alltunes.tail656ae8.ts.net`; the Let's Encrypt certificate has CN/SAN `alltunes.tail656ae8.ts.net` and is valid from 23 December 2026 to 23 March 2027. Requests directly to both Funnel ingress addresses returned 200, and an external fetch service reached `/api/health` over HTTPS. Canonical and `og:url` use the new host. Home, `/api/health`, `/sw.js`, `/manifest.webmanifest`, `/asset-manifest.json`, and search (20 results) passed. Ranges `bytes=0-1023` (206, 1024 bytes), `bytes=0-` (206, 1 MiB), and `bytes=99999999-` (416) passed. The full 3,661,373-byte track returned 200 and matched the local SHA-256 hash. In a browser over the new URL, "The Fate of Ophelia" played to 0:12 with `readyState 4`, no error, Media Session `playing`, the service worker controlling the page, secure context true, and 0 console errors. The connection status is a non-interactive indicator.
- **App fixes**: `backend/app.py` adds `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`, and a custom request handler that sends `Server: AllTunes` instead of the Flask/Werkzeug and Python version. `frontend/src/api.js` adds one 20-second timeout that covers both response headers and response body; YT Music and YouTube JSON calls use it and caller aborts still work. `frontend/src/App.jsx` keeps blob URLs for every loaded local track until removal. `frontend/public/sw.js` returns the cached app shell for navigation requests that receive Funnel 502/503/504 responses; real 404s still pass through. `frontend/src/components/TopBar.jsx` makes the connection status a non-interactive indicator and fixes AllTunes capitalization. No provider, queue, playback, search, interface layout, or dependency was replaced.
- **Reliability checks**: Flask restart through the scheduled task changed the PID (11936 to 2784), returned health 200, and ran as `NT AUTHORITY\SYSTEM`. Crash recovery: Flask PID 2784 was force-stopped at 21:46:25; the one-minute watchdog task ran and started PID 15468 under `NT AUTHORITY\SYSTEM`; health returned 200 after about 60 seconds and the task result was 0. After recovery, public home, health, search (20 results), and byte range 206 all passed. Local Files regression: two WAV files were loaded, Blob Two played, then Blob One was selected again and played from its `blob:` URL at 1.09 seconds with no error. At 390 px viewport width there was no horizontal overflow.
- **Tests (23 December 2026)**: Backend 23/23 passed; frontend 40/40 passed; production build passed (4.39 s final run); Python compile and `git diff --check` passed. Headers include HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, CSP, and `Server: AllTunes`. Listeners: only Tailscale on the Tailscale address port 443 and Flask on `127.0.0.1:5057`; no listeners on 3389, 5000, 8000, 5173, or 5174. Render fallback `/api/health` returned 200. Node key expiry is unchanged at `2027-06-21T01:02:03Z`; the machine is named `alltunes` in the admin console.
- **Files changed in Phase 5**: `backend/app.py`, `frontend/src/api.js`, `frontend/src/providers/ytmusic.js`, `frontend/src/providers/youtube.js`, `frontend/src/App.jsx`, `frontend/public/sw.js`, `frontend/src/components/TopBar.jsx`, rebuilt `frontend/dist/`, `README.md`, and `DEPLOYMENT.md` (plus the existing untracked `scripts/alltunes-server.ps1` from Phase 3). No Render setting or Tailscale auth setting changed. These changes are uncommitted.
- **Notes**: Phase 3 test records below were run on this same node before the Phase 5 rename; their URLs are shown with the current hostname. The service worker navigation fallback still cannot help a first visit with no cached shell, and API or audio requests still return Funnel's 502 while Flask is down. The site still has no login or API rate limiting, and physical iPhone playback is still unverified.

### Home hosting finalized (Phase 3, 23 December 2026)

In Phase 3, AllTunes moved to the home PC as the primary public site. Phase 5 later renamed the public URL and applied the fixes above. Render remains the unchanged fallback.

- **Primary URL**: https://alltunes.tail656ae8.ts.net. Tailscale Funnel proxies HTTPS to Flask on `http://127.0.0.1:5057`.
- **Fallback URL**: https://alltunes.onrender.com. Render is still on commit `16e6fcd` with health 200. Its settings were not changed. Render has no `YOUTUBE_API_KEY`, and its network gets YouTube's bot check for anonymous audio. Embedded video works there. A PWA installed from Render stays tied to Render; install the home-hosted PWA from the Funnel URL.
- **Architecture**: browser, then Tailscale Funnel (HTTPS), then Flask on `127.0.0.1:5057`, then the YouTube Music upstream. Flask serves the built frontend, API, audio relay, PWA manifest, service worker, and icons from one origin. No proxy, CORS, API base, provider, or UI change was needed. The home `backend/.env` has `YOUTUBE_API_KEY` for Videos. `YTMUSIC_AUTH_FILE` is unset (`authMode: none`, `signedInStreaming: false`).
- **Startup task**: `AllTunes Backend` runs as `NT AUTHORITY\SYSTEM` (ServiceAccount, Highest) and has:
  - one boot trigger and one repeating trigger every 1 minute (watchdog);
  - action: `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "C:\Users\Stezz\Downloads\alltunes_starter (1)\alltunes\scripts\alltunes-server.ps1" start`;
  - working directory: project root; `MultipleInstances: IgnoreNew`; restart on failure 3 times, 1 minute apart; `StartWhenAvailable: true`; start allowed on battery; execution limit 5 minutes.
- **Server script**: `scripts\alltunes-server.ps1` keeps `start`, `stop`, and `status`. `start` returns 0 if health is already up, so scheduled runs do not start duplicates. Otherwise it starts Flask with `HOST=127.0.0.1`, `PORT=5057`, and `FLASK_DEBUG=0`, waits up to 25 seconds for `/api/health`, and writes `backend.pid`. Failures and script errors go to `%LOCALAPPDATA%\AllTunes\backend.err.log` under the run account (the SYSTEM profile for the task). The log does not record credentials. `status` works as a normal user. `stop` needs an Administrator PowerShell for the SYSTEM process.
- **Crash recovery test (23 December 2026)**: I force-stopped Flask PID 14788. The one-minute watchdog restarted Flask after 31 s as PID 13964 under SYSTEM. The task result was 0, and public home, `/api/health`, and search returned 200.
- **Full reboot test (23 December 2026)**: The approved restart happened at 20:50:54 local time. After boot:
  - Tailscale service: Running, Automatic. BackendState Running, Online True, ForceDaemon True, WantRunning True.
  - Funnel: still on at https://alltunes.tail656ae8.ts.net pointing to `http://127.0.0.1:5057`.
  - Flask: process created at 20:51:32 (about 38 s after boot), owner `NT AUTHORITY\SYSTEM`, listener `127.0.0.1:5057` PID 11936. Task `AllTunes Backend` result 0. Log shows `Debug mode: off`.
  - Public checks: home 200; `/api/health` 200 (`youtube_configured: true`, auth none, ytmusicapi 1.12.4); search for "Bruno Mars" 200 with 20 results; byte range `bytes=0-1023` returned 206 with `Content-Range: bytes 0-1023/3535459`; full track returned 200 with 3,535,459 bytes AAC (`audio/mp4; codecs="mp4a.40.2"`) in 2.18 s.
  - Browser playback: "The Fate of Ophelia" played from the Funnel relay URL. Audio was playing at `readyState 4`, Media Session state was `playing`, and the service worker controlled the page.
  - Render fallback: `/api/health` returned 200.
  - Not tested here: a physical internet outage or router restart. Tailscale reconnect after an internet drop is expected but was not physically tested.
- **Power settings (approved and applied)**: On the Balanced plan, AC sleep was 180 seconds and AC hibernate was Never. Battery sleep was 180 seconds and battery hibernate was 16 hours. I changed only the AC values: sleep Never (0) and hibernate Never (0). Battery values are unchanged. The PC must stay plugged in for the public site to stay online. I did not change security or update settings.
- **Windows Update**: Updates and security stay enabled. Active hours were set to 8:00-2:00, and a restart was pending before the approved reboot. Updates can still restart Windows outside active hours, which causes downtime. Plan updates when you can check the site.
- **Recovery guide (updated in Phase 5)**:
  - Flask crash: wait up to 1 minute. The watchdog runs `start`. Logs are in the SYSTEM profile path above. To start now from an Administrator PowerShell, run `Start-ScheduledTask -TaskName "AllTunes Backend"`. If port 5057 is held by another program, find the listener with `Get-NetTCPConnection -LocalPort 5057 -State Listen`.
  - Funnel or Tailscale: check `tailscale status` and `tailscale funnel status` as Administrator (or use `C:\Program Files\Tailscale\tailscale.exe` if the CLI is not on PATH). If Funnel is off, run `tailscale funnel --bg --https=443 http://127.0.0.1:5057`. Turn Funnel off with `tailscale funnel --https=443 off`. Restart Tailscale with `net stop Tailscale` then `net start Tailscale`; Funnel resumes. Tailscale service restart recovery passed in Phase 2 (public health 200 within 1 s), and Funnel survived the Phase 3 reboot.
  - While Flask is down, Funnel returns 502. The service worker returns the cached app shell for navigation on 502/503/504, but API and audio requests still fail. A first visit with no cached shell shows 502. When the PC is off, asleep, or offline, the public URL is unreachable.
  - Internet or power loss: when power returns, Windows starts the boot task and Tailscale starts again. An internet drop and router restart were not physically tested. If the internet light is off, check the router and modem first.
  - Windows Update restart: let the restart finish. Boot startup restarts Flask and Funnel after the PC starts. Wait about 1-2 minutes and check the URL.
- **Security review (23 December 2026)**:
  - Flask binds only to `127.0.0.1:5057`. Listeners after reboot: `tailscaled` on the Tailscale address port 443 and `python` on `127.0.0.1:5057` only. No listeners on 3389, 5000, 8000, 5173, or 5174.
  - Funnel exposes only Flask at `/` to `http://127.0.0.1:5057`. No other local service or admin interface is exposed.
  - Debug mode is off (`Debug mode: off` in the backend log; `FLASK_DEBUG=0` in the script).
  - Backend logs hold startup lines and request method/path/status only. A secret-pattern scan found 0 matches. `.env` is ignored by Git; only `backend/.env.example` is tracked. `YTMUSIC_AUTH_FILE` is unset (`authMode: none`, `signedInStreaming: false`).
  - Windows Firewall is on with default inbound Block on Domain, Private, and Public. RDP is disabled (`fDenyTSConnections=1`).
  - Response headers include HSTS (`max-age=31536000`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY`, and `Content-Security-Policy: frame-ancestors 'none'`. In Phase 5 the `Server` header changed to `AllTunes`, so the Werkzeug/Python version is no longer exposed.
  - The site has no login. Anyone with the URL can search and use the relay. Keep the URL private. Funnel is a public endpoint; it does not expose Tailscale remote access.
  - **Tailscale node-key expiry**: the current key expires `2027-06-21T01:02:03Z`. To review it, sign in at https://login.tailscale.com/admin/machines, open the `alltunes` machine, and open the `...` (three-dot) menu, then **Key expiry**. For a trusted always-on server, **Disable key expiry** is recommended; otherwise set a reminder before 21 June 2027 so Funnel does not stop. This setting was not changed. Do not change authentication settings without approval.
- **iPhone manual verification checklist (physical device not tested)**:
  - Automated testing used headless Chromium on the desktop over the Funnel HTTPS URL. It is not a physical iPhone. Automated results: secure context true; manifest 200 (`standalone`, 3 icons); service worker 200 and controlling the page; search and audio playback worked; Now Playing opened; Media Session reported `playing`; home, artist, album, library, and stats pages loaded.
  - Run these steps on a real iPhone connected to the internet:
    1. Open Safari and go to https://alltunes.tail656ae8.ts.net. Confirm the home page loads.
    2. Search for a current, well-known song, for example "The Fate of Ophelia" by Taylor Swift. Confirm results appear.
    3. Tap a song and confirm audio starts. Open Now Playing from the player bar.
    4. Tap Share, then Add to Home Screen, then Add. Use the Funnel URL, not the Render URL. If the app was installed from the old hostname, remove it and install again from the new URL; old-origin data does not carry over.
    5. Launch AllTunes from the Home Screen icon. Confirm the standalone app opens and the icons and colors look right.
    6. Let a track finish or tap Next. Confirm the next track starts.
    7. Start a track, lock the iPhone, and listen. Confirm audio keeps playing in the background.
    8. On the Lock Screen, test Play/Pause, Next, Previous, the title/artist/cover, and the seek bar where shown.
    9. Open another app, then return to AllTunes. Confirm playback is still active.
    10. Close AllTunes fully (swipe it away in the app switcher), reopen it, and play a song again. Confirm playback still works.
  - Notes: background audio and lock-screen controls apply to Music and Local Files only. Embedded Videos pause in the background. On iPhone, the Sound Engine is bypassed and the hardware volume buttons control volume. If iOS pauses page scripts while locked, track handoff can wait until the app wakes. Record the result of each step; the assistant cannot complete physical iPhone tests.
- **Regression tests (23 December 2026)**:
  - Backend: 23/23 tests passed. Python compilation passed. Frontend: 40/40 tests passed. Production build passed (5.34 s, `index-BlmeJ6t0.js`).
  - Browser over Funnel (headless Chromium): Home loaded with trending and mood sections; Search returned 20 songs for "Taylor Swift Maroon"; audio played with the timer advancing; Now Playing opened with "Maroon" and "Sound Engine on, Deep Bass"; queue showed 20 tracks; shuffle and repeat toggled to pressed; Sound Engine panel showed 7 presets and active Deep Bass; Library and Listening Stats loaded; Artist (Taylor Swift) and Album (The Life of a Showgirl) pages loaded with tracks and canonical Funnel URLs; manifest 200 (`standalone`, 3 icons); `sw.js` 200 and the service worker controlled the page; 0 console errors (1 benign AudioContext autoplay warning).
  - Video source and fallback: `/api/search?q=lofi` returned 12 results; in the Videos tab, search "lofi beats" returned 12 results and the embedded player loaded a `youtube-nocookie.com` iframe. Actual playback inside the third-party iframe was not checked by automation. The "Play in video player" path for a failed Music stream is covered by the 40 frontend tests; it was not forced in the browser this phase.
  - Audio relay: after reboot, range 206 and full 200 passed (see above). Earlier Phase 2 checks covered 8/8 tracks and 40/40 range probes.
  - No application component changed; no new regression was found.
- **Files changed in Phase 3**: `scripts/alltunes-server.ps1` (new control script), `DEPLOYMENT.md` (this section and commands), and `README.md` (primary/fallback summary and limits). No app code, dependencies, provider settings, Render settings, or Tailscale auth settings changed. These changes are uncommitted.
- **Startup and shutdown commands**:
  - Normal startup is automatic at boot and by the watchdog. To start now from an Administrator PowerShell: `Start-ScheduledTask -TaskName "AllTunes Backend"`. Check locally: `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\alltunes-server.ps1 status`.
  - Stop for maintenance (keeps the site off until re-enabled): in an Administrator PowerShell, run `Disable-ScheduledTask -TaskName "AllTunes Backend"`, then `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\alltunes-server.ps1 stop`. If you stop Flask without disabling the task, the 1-minute watchdog starts it again. That is the intended crash recovery.
  - Start again and re-enable recovery: `Enable-ScheduledTask -TaskName "AllTunes Backend"`, then `Start-ScheduledTask -TaskName "AllTunes Backend"`.
  - Public URL off or on: `tailscale funnel --https=443 off`, or `tailscale funnel --bg --https=443 http://127.0.0.1:5057` (Administrator console).
  - Stop or start Tailscale: `net stop Tailscale`, or `net start Tailscale` (Administrator console). Funnel is off while Tailscale is stopped.
  - Remove the task: `schtasks /Delete /TN "AllTunes Backend" /F` (Administrator console).
- **Known downtime limitations**:
  - The site depends on one home PC. It must stay powered, plugged in, awake, and online. On battery, the PC still sleeps after 3 minutes.
  - Home power loss, internet loss, router failure, or a Windows Update restart takes the site offline. There is no backup power or second host.
  - A Flask crash causes up to about 1 minute of failed requests (measured restarts: 31 s in Phase 3 and 60 s in Phase 5). The cached app shell covers navigation during that gap, not API or audio requests. If port 5057 is held by another program, the watchdog logs a failure each minute and cannot start Flask.
  - Funnel is in beta with non-configurable bandwidth limits. The free Personal plan is for personal use.
  - The Tailscale node key expires on 21 June 2027 unless you disable expiry in the admin console.
  - Render is a manual fallback. It sleeps after 15 idle minutes on Free, has no Videos API key, and blocks anonymous direct audio on its network. It does not switch over automatically.
  - Real iPhone background and lock-screen behavior is still unverified.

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

Gunicorn does not run on Windows; use the Flask command above or Docker/WSL for a local Gunicorn test. For the home-hosted deployment, use the scheduled task or `scripts\alltunes-server.ps1` on port 5057; see **Home hosting finalized (Phase 3)** above.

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
