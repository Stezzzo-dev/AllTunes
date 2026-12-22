# AllTunes - Music discovery app

A React + Flask music website and installable Progressive Web App (PWA). Songs play as native HTML5 audio through the AllTunes Sound Engine. Videos play in the built-in video player. Local audio files from your device also play through the Sound Engine. The same build is the public website and the installed app.

One search, one library, one queue, one player bar, and one Now Playing view cover all three sources.

## Requirements
- Python 3.10+
- Node.js 20+ (LTS recommended)
- Backend packages from `backend/requirements.txt`, including `ytmusicapi` (needed for the default Music source)
- Optional: a Google Cloud project with YouTube Data API v3 enabled and an API key (needed only for the Videos source)

## Sources
- **Music** (default): search, artists, albums, playlists, Home trending charts, and native audio playback through the Flask backend and the Sound Engine. The backend uses `ytmusicapi` with an anonymous public session by default, so no account or API key is needed. An optional server-side browser auth file (`YTMUSIC_AUTH_FILE`) adds your own signed-in session to metadata and player requests; see **Music source** for the account and hosting warnings. If a song cannot stream, AllTunes shows the reason and offers the video player for the same video.
- **Videos**: search uses the Flask backend and the YouTube Data API. Playback uses the built-in embedded video player in a visible video window. The Sound Engine cannot process video audio.
- **Local Files**: audio files from this device, processed by the Sound Engine. Tags are read in the browser (ID3v2, ID3v1, FLAC Vorbis comments). Other formats fall back to the file name.

Audius was removed from the app. Old saved Audius tracks in favorites, playlists, recent tracks, or the queue are dropped on load.

## Music source (metadata, charts, and streaming)
- **Default source**: open Search and Music is selected. Videos and Local Files are one click away on the source chips. The Flask backend is required for metadata, Home trending, and streaming.
- **Home trending**: the Daily and Top 100 chips on Home load tracks from global music chart playlists. Rows include durations. The backend caches each chart for five minutes.
- **Backend setup**: `backend/requirements.txt` includes `ytmusicapi>=1.12,<2.0`. Run `pip install -r requirements.txt` in the backend venv and restart Flask. Without the package, the rest of the app still works and the Music source shows a clear backend message.
- **No credentials at build time**: metadata uses `ytmusicapi`'s anonymous public browser session (search, artists with top tracks and releases, albums, playlists, trending songs). An optional browser auth file made with `ytmusicapi browser` can be selected with `YTMUSIC_AUTH_FILE=path\to\browser.json` in `backend/.env` (`backend/.env.example` lists `YTMUSIC_ENABLED` and `YTMUSIC_AUTH_FILE`). With that file, `GET /api/ytmusic/library/songs|albums|artists|playlists` returns your Music library, and the same session headers (`cookie`, `x-goog-authuser`, `x-goog-visitor-id` only) are added to Innertube player requests so YouTube can apply your account's own playback permissions. Without it, those library endpoints return a clear "needs a signed-in session" message, and search, artist pages, album and playlist pages, and streaming use the anonymous session. The library endpoints are API-only for now (there is no library screen in the UI). **Account and hosting warning:** the auth file is a full account session, so keep it out of git, never paste it in chat, and treat it like a password. Using an account session with the unofficial interface may risk that account, and YouTube can still refuse playback from a datacenter IP even with a signed-in session. AllTunes does not bypass bot checks or access restrictions. On Render, use a Secret File and set `YTMUSIC_AUTH_FILE=/etc/secrets/browser.json` (see [`DEPLOYMENT.md`](DEPLOYMENT.md#optional-signed-in-streaming-for-render)); this path was implemented but not verified on Render without credentials.
- **How streaming works**: the backend resolves an audio-only format from the upstream Innertube player response. It tries the `IOS_PRODUCER` client first: that client returns direct AAC (itag 140/139) URLs that need no signature or n-sig decoding and no PO token, and the upstream CDN serves the whole file and any byte range. `VISIONOS` (with visitorData), `ANDROID`, and `IOS` are fallbacks. Note: since August 2026, URLs from `ANDROID`, `IOS`, and (on some networks) `VISIONOS` are cut off after about 1 MiB of media with HTTP 403 because the service wants a GVS PO token; `IOS_PRODUCER` did not hit that cap in testing (46 of 46 tracks played past the end of the file). The upstream audio CDN sends CORS headers only for its own origins, so the browser cannot use those URLs directly with `crossOrigin="anonymous"`. The backend relays the stream at `GET /api/ytmusic/audio/<videoId>` in bounded byte ranges (1 MiB, because the CDN rejects open-ended and large ranges) with CORS headers for the local frontend. The frontend uses this relay URL as the HTML5 `<audio>` source, so Sound Engine presets, crossfade, gapless preload, speed, volume, and the sleep timer apply to it like local files. Player and metadata HTTP calls use finite timeouts (8 s connect, 15–20 s read) and pooled connections. Public metadata responses are cached in memory with short TTLs (search 180 s; artist, album, and collection 300 s; trending 300 s) in a bounded 128-entry cache. Stream URLs stay in the existing expiry-aware cache and are never cached indefinitely.
- **When it cannot stream**: if the service returns LOGIN_REQUIRED ("Sign in to confirm you're not a bot"), UNPLAYABLE, ciphered-only URLs, or no audio format, or if the audio server refuses the stream, the player stops, shows the reason (from the relay or the stream resolver), and shows a **Play in video player** button. That button plays the same video in the built-in embedded video player inside the existing queue. Embedding rules still apply: in testing, some uploaded music videos played in the embedded player, while several label art tracks and official music videos returned player error 150 ("The video owner does not allow playback in embedded players."). The video window shows the player's own message when that happens. On Render's network this LOGIN_REQUIRED response currently happens for anonymous requests because the host's datacenter IP is refused; the player shows that reason and the video fallback still works. Adding a server-side browser auth file (`YTMUSIC_AUTH_FILE`) is the supported signed-in path, but it is not guaranteed to clear a datacenter-IP block. Because the resolver depends on an undocumented client, streaming may stop working if the service changes it; the built-in video player remains the fallback.
- **Backend switch and limits**: set `YTMUSIC_ENABLED=0` in `backend/.env` to disable the backend endpoints and stream relay. `GET /api/ytmusic/status` reports availability. This uses an unofficial YouTube interface, does not block ads, and does not download or store audio; stream URLs are cached in memory only until they expire. It may stop working when YouTube changes its clients.
- **Backend endpoints**: `/api/ytmusic/search?q=&type=songs|artists|albums|playlists|collections`, `/api/ytmusic/trending?chart=daily|top&limit=8`, `/api/ytmusic/artist/<id>`, `/api/ytmusic/collection/<id>`, `/api/ytmusic/library/<section>`, `/api/ytmusic/stream/<videoId>` (JSON stream info and block reason, including the clients tried), `/api/ytmusic/audio/<videoId>` (audio relay, 1 MiB byte-range chunks), `/api/ytmusic/status`.

## Discovery and pages
- **Home**: **Trending on AllTunes** with Daily and Top 100 charts (cached on the backend for five minutes) and Play all, plus **Picked for you**. Picked for you uses the artist of your latest favorite or recent track as a seed and lists other tracks from a music search. It is a simple heuristic, not a machine-learning recommender. It sends only the artist search to the local backend.
- **Search**: the Music source also shows matching artists and albums or playlists below the song results. When the Videos source is selected, Search shows a short attribution note and a link to the YouTube Terms of Service. Local Files keeps its existing view.
- **Artist pages**: profile, listeners, top tracks, albums, and singles (Music source).
- **Album and playlist pages**: cover, description, track list with durations, Play all, and a link back to the artist (Music source). Track lists stop at 50 tracks and show a note when more exist.
- **Artist links**: artist names in track rows open the artist page. Back buttons keep a small page history.
- **Direct links**: the address bar stays in step with the current view. `/`, `/search?q=...`, `/library`, `/stats`, `/artist/<id>?provider=ytmusic&name=...`, and `/album/<id>?provider=ytmusic&name=...` can be opened directly, refreshed, and reached with browser Back and Forward. Each view sets its own page title, description, canonical URL, and Open Graph/Twitter title and description. `frontend/public/og-image.png` (1200×630) is the social preview image. `SITE_URL` supplies the absolute public origin for social previews; if it is empty, Flask uses the request host.

## Performance and responsiveness (Phase 4)
- **Rendering**: playback position updates (about four per second) now go through a small external store (`frontend/src/audio/progressStore.js`) read only by the PlayerBar and Now Playing progress controls, instead of React state in the root App. Views and track rows are memoized, and callbacks passed to lists are stable, so time updates do not re-render the page. Seek and time displays use the same store.
- **Loading**: Settings, Sound Engine, Library, Stats, Artist, Album, Lyrics, and the embedded video player are split into lazy chunks. The first bundle loads the shell, Home, and Search; the other chunks load on first use and are prefetched when the browser is idle after the load event. Library, Stats, and detail routes show a short loading line through Suspense, and the service worker precaches all chunks listed in `/asset-manifest.json` for offline use.
- **Search**: songs appear as soon as the song request answers; artist and release sections fill in afterward instead of holding back the song list. Repeated searches hit the backend's short-lived metadata cache.
- **Streaming resilience**: search and metadata requests time out after 20 seconds on the client; the audio player has a 20-second stall timer that stops the spinner, shows the reason, and offers Retry and the video fallback. A failed or missing cover image falls back to a placeholder. On iPhone, the next track's stream info is prefetched in the background so the relay URL is ready when the current track ends. Offline and online events show a short status toast, and offline views show a clear message with Try again instead of spinning forever.
- **Mobile**: PlayerBar navigation, queue, and menu buttons have at least 36×36 px hit areas on phone and tablet widths; at 320 px the title area still fits beside the controls.
- **Measured results (22 December 2026, local Flask serving the production build, headless Chrome 1440×900, medians of three fresh-query runs unless noted; simulated, not a physical phone)**: main JavaScript fell from 466.7 kB (137.4 kB gzip) to 401.6 kB (121.9 kB gzip); lazy views add 75.3 kB raw (24.6 kB gzip) after first load. Repeated song searches through the UI showed song results in 112 ms versus 2,507 ms before; repeated search API calls fell from 1,392 ms to 15 ms locally. JavaScript time during 8 seconds of playback fell from 0.172 s to 0.067 s (−61%) and main-thread task time from 0.374 s to 0.263 s (−30%). JS heap after playing three tracks was 6.75 MB versus 7.73 MB (−13%). A 60-second playback run held at 5.53–5.73 MB with 216–295 ms next-track starts after preload. First-paint times and time-to-first-audio were dominated by upstream metadata latency and showed no reliable change; CSS size was unchanged.

## Lyrics
- Open **Lyrics** in the Now Playing view (open it from the bottom PlayerBar for native audio, or from the video dock). Lyrics load only when you open the panel.
- Source: [LRCLIB](https://lrclib.net), a free, key-less community lyrics database with CORS enabled. No account or key is needed, and no new dependency was added.
- Line-synced lyrics are highlighted with playback, scroll with the active line, and let you jump to a line by clicking it on HTML5 audio. Plain lyrics are shown when no synced version exists. Word-by-word sync is not supported.
- Results are cached in memory for the session. When LRCLIB has no match, the panel says so.
- Local files can show lyrics when their file name or tags give both a title and an artist.

## iPhone, PWA, and background audio
- **Install**: the production build is one website that can also be installed as an app. Build it with `cd frontend`, `npm run build`, and serve it over HTTPS. For local desktop testing, `npm run preview` at `http://127.0.0.1:4173` works, or serve the build through Flask (see **Website and production hosting** below). On iPhone, open the HTTPS address in Safari, tap **Share**, then **Add to Home Screen**. On Android and desktop Chrome or Edge, open **Settings** and press **Install app** when the browser offers installation, or use the browser's install icon or menu. The app has a web manifest (`standalone` display, name, colors), 180/192/512/maskable PNG icons, Apple web-app meta tags, safe-area CSS, and a production-only service worker that caches the app shell and versioned assets (including lazy chunks listed in `/asset-manifest.json`) for fast launches and a clear offline message. The service worker never caches `/api/`, range requests, audio/video, or cross-origin requests. It is not registered in `npm run dev`.
- **Backend from an iPhone**: browser builds call `/api` on the same origin. `npm run dev` and `npm run preview` proxy `/api` to Flask at `http://127.0.0.1:5000`. A phone cannot reach `127.0.0.1` on your computer, so serve the built app over HTTPS with `/api` reverse-proxied to Flask, or set `VITE_API_BASE` at build time to an HTTPS AllTunes backend and add the app origin to `FRONTEND_ORIGINS` in `backend/.env`. Service workers and installable PWAs need HTTPS in production (localhost is the exception).
- **Background playback (native HTML5 audio only)**: this path is implemented for Music songs and Local Files, not embedded video. On iPhone and iPad, AllTunes detects iOS and plays directly through one native `<audio>` element instead of Web Audio. That element uses `loop` plus a loop-wrap listener to switch tracks during playback so the audio session is not closed between tracks. On iPhone, the Sound Engine is bypassed for native audio; presets stay saved and apply again on desktop and other browsers. Crossfade and gapless preload are off on iPhone (crossfade needs a second audio element; the next track loads on the same element). Playback speed, sleep timer, queue, shuffle/repeat, PlayerBar, playlists, favorites, Local Files, and listening analytics remain in place. Analytics credits forward media progress across background gaps when playback continues, but real-device background behavior and timing are not verified here.
- **Verification status**: the iPhone path was tested in desktop Chromium with an iPhone user agent and mocked audio-session and Media Session APIs, not on a real iPhone. Phase 4 layout checks used headless Chromium at 320, 375, 390, 430, 768, 1024, and 1440 px widths with touch emulation; these are simulated viewports, not a physical device. Actual iOS lock-screen and app-switch playback, auto-advance while the screen is locked (iOS may suspend page scripts), and Control Center or hardware controls still need testing on a real device. Use the real iPhone checklist below. Installing as a PWA does not by itself enable background playback.
- **Media Session**: for native audio, AllTunes sets the lock-screen metadata (title, artist, album, artwork; the app icon is the fallback when a cover is missing or is a local blob cover) and registers play, pause, previous, next, and seek-to position controls where the browser supports them. Handlers are refreshed on every native `playing` event because iOS ignores handlers registered before the audio becomes Now Playing. Embedded video clears the Media Session metadata. Real iPhone lock-screen behavior must be verified on hardware.
- **Embedded Videos**: not supported for background playback. They stay in the provider's visible iframe player; when the screen locks or the app goes to the background, iOS pauses video audio. AllTunes does not extract or proxy video audio, and installing the PWA does not change this.
- **iPhone limits**: installing as a PWA does not by itself enable background playback. iOS controls native HTML5 volume with the hardware volume buttons and ignores programmatic element volume, so the volume slider and sleep-timer fade-out affect desktop and other browsers (and video playback), not iPhone native audio. The sleep timer still stops playback on iPhone. If iOS suspends page scripts while the screen is locked, automatic track handoff and analytics catch-up may wait until the app wakes. Music background playback needs the backend relay to stay reachable. Some tracks or providers may refuse streaming; the player shows the reason and offers the video fallback as before.
- **Real iPhone checks**: install from Safari over HTTPS, play a Music song and a local file, lock the screen, switch apps, use Lock Screen and Control Center metadata and buttons, seek, let a track end to test auto-advance, test pause/resume, test an interruption (call or another audio app), test the silent switch, and relaunch from the Home Screen.

## Website and production hosting
- **One codebase**: the same React build is the public website and the installed app. In production, Flask serves the built frontend, PWA files, API, and audio relay from one HTTPS origin (`backend/app.py`). Vite serves the frontend in local development and proxies `/api` to Flask.
- **Single-origin serving**: when `frontend/dist/index.html` exists, Flask serves hashed assets with long immutable caching, `sw.js` and `manifest.webmanifest` with `no-cache`, and returns `index.html` for app routes such as `/search` or `/artist/<id>`. Unknown `/api/...` paths stay JSON 404s, and missing files with extensions return 404 instead of HTML.
- **Social preview URLs**: `index.html` uses `__SITE_URL__` and `__PAGE_URL__` placeholders. Vite fills the default title/description and `__SITE_URL__` (and both URL placeholders in development). Production builds always leave `__PAGE_URL__` for Flask, which fills canonical, `og:url`, and JSON-LD URLs per request from `SITE_URL`, Render's `RENDER_EXTERNAL_URL`, or the request host, so deep links keep their own path. The browser app updates the title, description, canonical URL, and OG/Twitter title and description on navigation.
- **Hosting recommendation**: Render as one Docker web service. The Free plan ($0) is for testing and sleeps after 15 idle minutes; Starter ($7/month) stays always on. `render.yaml` sets `SITE_URL` from the service's `RENDER_EXTERNAL_URL`. `Dockerfile` and `.dockerignore` are included. See [`DEPLOYMENT.md`](DEPLOYMENT.md) for the comparison, setup steps, environment variables, custom domain, and verification checklist.
- **Live deployment**: https://alltunes.onrender.com runs the AllTunes Blueprint on Render's Free plan. HTTPS is forced (HTTP redirects to HTTPS), and `SITE_URL` comes from `RENDER_EXTERNAL_URL`, so canonical and social preview URLs use the public HTTPS origin. The service sleeps after 15 idle minutes on Free. **Production audio on 22 December 2026**: Render's outbound network received YouTube's "Sign in to confirm you're not a bot" response for the anonymous audio relay (`GET /api/ytmusic/audio/<videoId>` returned 503 for the tested tracks, while the same code returned 200 with full audio and byte ranges locally). This is a host-network/IP restriction, not a code bug in the relay; the player shows that reason and **Play in video player** works. Supported signed-in streaming via `YTMUSIC_AUTH_FILE` is implemented; it was not verified on Render because no user credentials were supplied, it may still be refused on a datacenter IP, and it does not bypass access restrictions. The optional `YOUTUBE_API_KEY` for Videos search is not set on Render, so the Videos source says it is not available there. Later pushes may need a manual deploy in the Render dashboard; check that the live commit matches GitHub. See [`DEPLOYMENT.md`](DEPLOYMENT.md#live-deployment-22-december-2026).
- **Local production check**: run `cd frontend && npm run build`, then from the project root run `FLASK_DEBUG=0 PORT=5055 backend/.venv/Scripts/python.exe backend/app.py` (Windows) and open `http://127.0.0.1:5055`. Gunicorn runs in the Docker image on Linux hosts.

## Playback options
- **Speed**: 0.5 to 2.0 in 0.05 steps. HTML5 audio changes `playbackRate` with pitch preserved. The video player uses its own rate control through the embedded player. Listening time in Stats counts wall-clock time, not media time.
- **Crossfade** (off by default, 0 to 12 s): for native HTML5 audio only. Shortly before a track ends, a second element plays the rest of the outgoing track while the next queued track starts and the two fade. Crossfade does not use the queue repeat rule to pick the next track, and it does not blend video audio. When a sleep timer is set to End of track, crossfade is skipped. Crossfade is off on iPhone.
- **Gapless preload** (on by default): buffers the next HTML5 track before the current one ends. This is a preload, not sample-accurate gapless playback. Gapless preload is off on iPhone; the next track loads on the same audio element when the current track ends.
- **Sleep timer**: 15/30/45/60 minute presets, a custom 5 to 720 minute slider in 5 minute steps, and End of track. An optional 30 second fade-out applies before the timer stops playback. Fade-out applies on desktop and other browsers; it is not applied to iPhone native audio, which follows the hardware volume buttons. The timer belongs to the current session and is not saved.
- **Playback info**: a read-only panel shows the source, playback path, what the browser and source report, Sound Engine preset, Web Audio rate and state, speed, crossfade, preload, and volume. Bitrate and codec stay unknown for Music and Videos streams, and the panel says so.
- **Artwork-driven colors** (off by default): reads a small color sample from the current cover into a canvas and sets accent variables on top of the active theme. The six base themes stay as they are; turning the option off or a cover with no readable color restores the theme palette.

## Local files
- The Local Files source and the Sound Engine panel accept audio files and read tags in the browser. MP3 (ID3v2.2/2.3/2.4 and ID3v1 fallback) and FLAC (Vorbis comments and picture) are parsed. File names like `Artist - Title` or `03 - Artist - Title` fill missing fields. WAV, OGG, and M4A use the file name.
- The local library is kept for this visit in memory only. Local tracks are not saved to favorites, playlists, the queue, or recent tracks because their blob URLs do not survive a reload.
- A cover from a local tag is shown in the local list and player. The local library keeps a row per file and can play all loaded files.
- The local library lives in the Local Files source panel and in the Search view; it is not a separate provider tab.

## BitChord inspiration and licensing
AllTunes takes feature ideas from [BitChord](https://github.com/kushagrasinghx/BitChord), an Android (Kotlin) app with a Go backend licensed under GPL-3.0. BitChord and AllTunes use different platforms and languages, so no BitChord code was copied into this project. Ideas were re-implemented for React/Vite. If you copy code from BitChord in the future, GPL-3.0 requires GPL-compatible distribution and attribution.

## Required attribution and disclosures
AllTunes keeps the following provider attribution and disclosures to meet the terms that apply to its video features:

- **In the app**: when the **Videos** source is selected, Search shows: "Video results and playback are provided by YouTube. By using this source, you agree to the YouTube Terms of Service and the Google Privacy Policy." with links to https://www.youtube.com/t/terms and https://policies.google.com/privacy. Whenever the embedded video player is active (including when a Music song falls back to it), the video window shows "Video playback provided by YouTube." with a link to the YouTube Terms of Service. **Settings > About AllTunes** repeats the video attribution, links the YouTube Terms of Service, Google Privacy Policy, and YouTube API Services Developer Policies, and discloses that music search and streaming use an unofficial interface.
- **Embedded player**: the built-in video player is the YouTube embedded player loaded through the official IFrame Player API. Its internal branding, controls, and ads are provided by YouTube and are not altered or hidden, to respect YouTube's Branding Guidelines and Required Minimum Functionality rules. Videos are played inside that visible player; AllTunes does not extract or proxy video audio.
- **API Services**: Video search uses YouTube Data API Services. Use of YouTube features is subject to the [YouTube Terms of Service](https://www.youtube.com/t/terms), the [Google Privacy Policy](https://policies.google.com/privacy), and the [YouTube API Services Developer Policies](https://developers.google.com/youtube/terms/developer-policies).
- **Branding limitation**: AllTunes intentionally shows no YouTube logos or brand assets outside the provider-controlled embedded player; attribution there is text and links only. Where the [YouTube Branding Guidelines](https://developers.google.com/youtube/terms/branding-guidelines) call for YouTube Brand Features or a logo, this remains a known compliance limitation of this text-only approach.
- **Music source**: music metadata and audio come from YouTube's unofficial Innertube interface through `ytmusicapi`. This is not an official API, is not endorsed by YouTube, and may stop working when YouTube changes its clients. The backend does not block ads, download audio, or store audio; stream URLs are cached in memory only until they expire. Use it for personal use only; it may conflict with YouTube's Terms of Service.
- **Other services**: lyrics come from LRCLIB under its own terms; LRCLIB does not sponsor or endorse this app.

## 1. Configure video search API (optional)
1. Open Google Cloud Console: https://console.cloud.google.com/
2. Create or select a project.
3. Enable **YouTube Data API v3** in APIs & Services > Library.
4. Create an API key in APIs & Services > Credentials.
5. Copy `backend/.env.example` to `backend/.env`.
6. Replace `put_your_key_here` with your API key. Restrict the key to YouTube Data API v3 and set suitable API restrictions in Google Cloud.

This key is needed only for the Videos source. Music search, artist and album pages, trending, and streaming work without it.

## 2. Start the Python backend (Windows PowerShell)
```powershell
cd alltunes\backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
notepad .env
python app.py
```
If PowerShell blocks activation, use Command Prompt:
```bat
cd alltunes\backend
py -m venv .venv
.venv\Scripts\activate.bat
python -m pip install -r requirements.txt
copy .env.example .env
notepad .env
python app.py
```
Keep this terminal open. Test http://127.0.0.1:5000/api/health.

## 3. Start React (new terminal)
```powershell
cd alltunes\frontend
npm install
npm run dev
```
Open http://localhost:5173.

## 4. How to use
- Search an artist, song, genre, or phrase. Music is the default source and shows up to 20 songs per search, plus matching artists and albums or playlists. Videos and Local Files are one click away on the source chips.
- Select a Music result to play native audio through the bottom PlayerBar and the Sound Engine. Songs play directly in the PlayerBar with no separate song popup; click the artwork or song title (or Expand player) to open the full Now Playing view.
- Use the Home Daily and Top 100 chart chips to switch charts. Play all from a section to fill the queue.
- Click an artist name or an artist card to open the artist page. Open an album or playlist card for its track list.
- Open the full Now Playing view from the PlayerBar artwork, title, or Expand button. The Lyrics and Playback info buttons sit there. The same buttons sit in the video dock.
- Open Settings for themes, artwork-driven colors, shuffle, repeat, volume, playback speed, crossfade, gapless preload, the sleep timer, and the Sound Engine switch. The player bar's More menu also opens the sleep timer with a live countdown.
- Switch the source chip to Videos, then search to use the built-in video player. A video whose owner blocks embedding shows the player's own message.
- Switch the source chip to Local Files to load audio files from this device. Read tags, duration, and cover from the local library.
- If a Music song cannot stream, the player shows why and offers **Play in video player** (some videos cannot be embedded; the player's message then appears in the video window).
- Video playback is controlled by the embedded player and may show ads. This app does not block ads or extract audio.
- Tap the heart to save a favorite locally in your browser.
- The queue lists other results from the search or from the list you started.

## Troubleshooting
- `Video search is not configured`: ensure `backend/.env` exists and has `YOUTUBE_API_KEY=...`, then restart Flask. This is needed only for the Videos source.
- `API key not valid`: confirm YouTube Data API v3 is enabled and the key is correct.
- `quotaExceeded`: the video search API quota has been reached; try again later or review quota in Google Cloud.
- No results: try a different query. Videos may be removed, region-restricted, or not embeddable.
- Lyrics show `No lyrics found for this track`: LRCLIB has no match for that title and artist. Some tracks are not in LRCLIB. Local files need an artist in the file name or tags.
- Lyrics or music calls fail: check your internet connection and that Flask is running on 127.0.0.1:5000. LRCLIB is a third-party service; music metadata and streams come from the upstream service and can be slow or unavailable at times.
- `ytmusicapi is not installed in the backend environment`: run `python -m pip install -r requirements.txt` in the backend venv and restart Flask.
- `Music is switched off on the backend`: set `YTMUSIC_ENABLED=1` in `backend/.env` and restart Flask.
- `AllTunes could not stream this track: ...`: the upstream service refused the Innertube player request for that track or host. On Render, anonymous requests currently get this because YouTube blocks the host's network ("Sign in to confirm you're not a bot"). Use **Play in video player**, or try another track. A server-side browser auth file (`YTMUSIC_AUTH_FILE`) is the supported signed-in attempt, subject to the account and datacenter-IP warnings above. `GET /api/ytmusic/stream/<videoId>` shows each client's status in `tried`, and `GET /api/ytmusic/status` shows `authMode` and `signedInStreaming`.
- `Could not reach the AllTunes backend`: start Flask on 127.0.0.1:5000 and check `FRONTEND_ORIGINS` in `backend/.env`. Music is the default source and needs the backend.
- Music library returns `needs a signed-in session`: create a browser auth file with `ytmusicapi browser` and set `YTMUSIC_AUTH_FILE` in `backend/.env`.
- The video window says `The video owner does not allow playback in embedded players`: embedding is blocked for that video, which is common for some label art tracks. Open it on the source site, or try another track.
- Browser says it cannot connect: ensure both Flask (port 5000) and Vite (port 5173) are running.
- `Not found.` on the production server URL: run `npm run build` in `frontend/` (or use the Docker build) so `frontend/dist/index.html` exists for Flask to serve.

## Notes
This is a starter project, not a full commercial streaming service. Video search API quota and embedded playback rules apply. The embedded player must remain functional and retain YouTube-provided branding, controls, and ads. Music metadata and audio come from the upstream unofficial Innertube interface; AllTunes streams audio through the local backend relay and does not download, store, or transcode it. AllTunes does not block ads. Lyrics come from LRCLIB under its own terms. The app uses browser localStorage for favorites, playlists, queue, settings, and analytics; there is no user account or cloud sync yet.

Known limits: anonymous direct audio playback on Render's Free host is blocked by YouTube's bot check (embedded video remains the fallback; optional signed-in streaming is unverified there and is not a bypass); crossfade and gapless preload cover HTML5 audio only; artist, album, and search extra results cover the Music source; album and playlist pages show at most 50 tracks; music streaming depends on an undocumented upstream client and may be blocked for some tracks; its video-player fallback still depends on embedding being allowed for that video; Music library metadata is API-only and needs an optional browser auth file; Picked for you is an artist-seed heuristic; local files are session-only; lyrics are line-synced only. Listening analytics keeps its existing wall-clock behavior, with speed corrected for HTML5 audio.

Not added because they need paid services or platform-specific APIs: lossless/hi-res download modules, offline downloads, account integration with streaming services, on-device AI automix, Discord RPC, Last.fm/ListenBrainz scrobbling, USB DAC bit-perfect output, Android Auto/Wear/Cast, animated canvas artwork, word-synced lyrics, and skip-silence.
