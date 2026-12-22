# AllTunes - Step-by-step setup guide (Windows)

This guide starts the app locally on your Windows computer. It uses React/Vite for the website and Python/Flask for the backend. The default Music source plays audio through the backend and the Sound Engine. The built-in video player is available for video playback.

## Before you begin

You need:
- Windows 10 or 11.
- Python 3.10 or newer.
- Node.js LTS, which includes npm.
- Optional: a Google account and API key for video search (needed only for the Videos source).
- An internet connection.

Official downloads:
- Node.js: https://nodejs.org/en/download
- Python: https://www.python.org/downloads/
- Google Cloud Console: https://console.cloud.google.com/

## 1. Download and extract AllTunes

1. Download `alltunes_starter.zip`.
2. In File Explorer, open Downloads.
3. Right-click the ZIP and choose **Extract All...**.
4. Extract it to an easy location, such as `C:\Users\YOUR_USER\Desktop`.
5. Open the extracted `alltunes` folder. It should contain `backend`, `frontend`, `README.md`, and this guide.

Do not run the commands from inside the ZIP's preview. The files must be extracted first.

## 2. Confirm Python and Node are available

Open Windows Terminal or PowerShell. Run:

```powershell
py --version
node --version
npm --version
```

You should see version numbers for all three commands. If Windows says a command is not recognized, install the tool from the official links above, then close and reopen the terminal. Node.js LTS includes npm.

## 3. Create a Google Cloud project for video search (optional)

This step sets up the **Videos** source. The default Music source works without it.

1. Visit https://console.cloud.google.com/ and sign in.
2. Create a new project (for example, `AllTunes`) or select one you already have.
3. Open **APIs & Services** > **Library**.
4. Search for **YouTube Data API v3**.
5. Open it and click **Enable**.
6. Open **APIs & Services** > **Credentials**.
7. Click **Create Credentials** > **API key**.
8. Copy the key. Treat it like a password: do not post it, screenshot it publicly, or put it in React source code.
9. Open the key's settings and restrict it to **YouTube Data API v3** under API restrictions. For a local first run, keep the key only in the backend `.env` file. When deploying publicly, use restrictions appropriate to the hosting environment and review Google's key-security guidance.

Video search uses API quota. Avoid repeatedly clicking search while troubleshooting, and check the project's Quotas page if search begins returning `quotaExceeded`.

## 4. Open PowerShell in the extracted project folder

1. In File Explorer, open the extracted `alltunes` folder.
2. Click the address bar at the top.
3. Type `powershell` and press Enter. A terminal opens in that folder.
4. Run:

```powershell
Get-ChildItem
```

You should see `backend` and `frontend`. If not, use `cd` to move into the extracted `alltunes` folder before continuing.

## 5. Configure your video search key

In the terminal opened at the project root, run:

```powershell
Copy-Item .\backend\.env.example .\backend\.env
notepad .\backend\.env
```

Notepad opens the configuration file. It should look like this:

```text
YOUTUBE_API_KEY=put_your_key_here
FRONTEND_ORIGINS=http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:5174,http://localhost:5174
# Music source (Innertube) provider. Set to 0 to switch the backend off.
YTMUSIC_ENABLED=1
# Optional browser auth file made with ytmusicapi browser (unlocks the library endpoints and signed-in streaming; keep it private and out of git).
YTMUSIC_AUTH_FILE=
```

If you set up video search, replace only `put_your_key_here` with the real API key. For example, the line should start with `YOUTUBE_API_KEY=` followed immediately by your key. Do not add spaces around `=`. Leave the other lines as-is. Keep `YTMUSIC_ENABLED=1` for the default Music source. Save the file and close Notepad. If you skip the optional video search step, leave `put_your_key_here` as-is; the Music source still works.

Do not name the file `.env.txt`. In Notepad's Save As dialog, choose **All files** if needed; using the copy command above helps create the correct filename.

## 6. Install and run the Python backend

In the same PowerShell window, run:

```powershell
cd .\backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
python app.py
```

What these commands do:
- `cd .\backend` enters the Python backend folder.
- `py -m venv .venv` creates a private Python environment for this project.
- `Activate.ps1` activates that environment in this terminal.
- `pip install` installs Flask, `ytmusicapi`, the API request library, CORS support, and environment-file support.
- `python app.py` starts the local backend.

**Leave this terminal open while you use AllTunes.** You should see Flask report that it is running on `http://127.0.0.1:5000`.

### If PowerShell blocks Activate.ps1

Use this in that same terminal, then activate again:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\.venv\Scripts\Activate.ps1
```

This policy change applies only to the current PowerShell process. Alternatively, skip activation and use the virtual environment's Python directly:

```powershell
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe app.py
```

If `py` is not recognized, install Python from the official download page and reopen PowerShell. If you have multiple Python versions, `py -0p` lists the versions the launcher sees.

## 7. Check the backend before opening the website

While the Python terminal is still running, open this address in your browser:

http://127.0.0.1:5000/api/health

You should see JSON similar to:

```json
{"ok":true,"youtube_configured":true,"ytmusic":{"enabled":true,"available":true,"version":"1.12.4","auth":"none"}}
```

The property `ytmusic.enabled` must be `true` for the default Music source. If it is `false`, confirm that `python -m pip install -r requirements.txt` finished, `YTMUSIC_ENABLED=1` is in `backend\.env`, and Flask was restarted. The property `youtube_configured` must be `true` for the Videos source. If it is `false`, check that `backend\.env` exists, the key is entered correctly, and the backend was restarted after saving the file.

## 8. Install and start the React website

Keep the backend terminal open. Open a second PowerShell window:

1. Go back to the extracted `alltunes` folder in File Explorer.
2. Click the address bar, type `powershell`, and press Enter.
3. Run:

```powershell
cd .\frontend
npm install
npm run dev
```

`npm install` downloads the React and Vite dependencies. You normally only need to run it once unless dependencies change. `npm run dev` starts the website server.

Leave this second terminal open too. Visit this exact address in your browser:

http://localhost:5173

Use `localhost` as written. The backend configuration allows both localhost and 127.0.0.1, but using this address keeps the steps consistent.

## 9. Test the first version

1. The AllTunes homepage should appear.
2. Click the search area.
3. Search for an artist, song, genre, or phrase.
4. Wait for results with thumbnails and artist names. Music is the default source. When the Videos source is selected, Search shows a short note that video results and playback are provided by YouTube, with links to the YouTube Terms of Service and the Google Privacy Policy.
5. Click a result. The song plays through the bottom PlayerBar and the Sound Engine. No separate song popup opens. Click the artwork or song title in the PlayerBar to open the full Now Playing view. If a song cannot stream, AllTunes shows the reason and a **Play in video player** button in the PlayerBar and in Now Playing.
6. To test the video player, pick the **Videos** source chip in Search, then click a video result. The video opens in the built-in video player within the AllTunes page.
7. Use the video player controls for video playback. The embedded player decides whether a video can be embedded and whether ads appear.
8. Click the heart icon to save a favorite. Favorites are stored in that browser on that computer, not in an online account.
9. Open **Your Library** to see saved favorites.

## 10. Keep both services running

AllTunes requires two running processes during local development:
- Terminal 1: Flask backend on port 5000.
- Terminal 2: React/Vite frontend on port 5173.

Closing either terminal stops that service. To stop a service intentionally, focus its terminal and press `Ctrl+C`.

## 11. Troubleshooting

### `Video search is not configured`
- This affects only the Videos source. Confirm `backend\.env` has `YOUTUBE_API_KEY=` followed by your key.
- Confirm the file is exactly `backend\.env`, not `.env.txt`.
- Restart Flask after editing `.env`.
- The default Music source works without a video search key.

### `API key not valid`, `403`, or access denied
- Confirm **YouTube Data API v3** is enabled in the correct Google Cloud project.
- Confirm the copied key is correct and API restrictions allow YouTube Data API v3.
- Check the error message in the Python terminal and the API dashboard.

### `quotaExceeded`
Video search has a daily API quota. Check **APIs & Services** > **YouTube Data API v3** > **Quotas & System Limits** in Google Cloud. The app cannot increase the project's quota by itself.

### Browser says it cannot connect to the backend
- Make sure the Flask terminal is still running.
- Visit `http://127.0.0.1:5000/api/health` directly.
- If health loads but search reports a CORS error, make sure `backend\.env` contains the `FRONTEND_ORIGINS` line shown above and restart Flask.

### `npm` is not recognized
Install Node.js LTS, then close and reopen PowerShell. Check with `node --version` and `npm --version`.

### Port 5000 or 5173 is already in use
Another app may be using that port. Close the older process if it belongs to your own development session. Do not change ports unless you also update the app configuration.

### Search returns no results
Try a shorter or different search. Not all videos support embedding, and some may be unavailable in your region or removed. For the Music source, confirm the Flask backend is running.

### Music does not stream a song
Use **Play in video player** when it appears. Some videos block playback in embedded players, and the video window shows the player's own message. Try another song if neither path works.

## 12. Use AllTunes on iPhone (PWA and background audio)

AllTunes has a web manifest, iPhone icons, safe-area layout, and a production-only service worker. Development mode (`npm run dev`) has no service worker.

### Test the production PWA on the same computer

1. Keep Flask running on port 5000.
2. In a second PowerShell window, run:

```powershell
cd .\frontend
npm run build
npm run preview
```

3. Open `http://127.0.0.1:4173`. `npm run preview` forwards `/api` to Flask on port 5000. Service workers work on `127.0.0.1` and `localhost`.

### Publish the public website (recommended)

AllTunes serves the built website, PWA files, Flask API, and audio relay from one HTTPS origin. Do not use `npm run preview` for the public site; it is only for local checks.

- Read `DEPLOYMENT.md` in the project root. It compares low-cost hosts, explains the production setup, and records the live deployment checks and limits.
- AllTunes is deployed at https://alltunes.onrender.com from the `AllTunes` Blueprint. See the live deployment section in `DEPLOYMENT.md` for current limits (Free sleep, the Render relay block, and the optional Videos key).
- To host it elsewhere, add `render.yaml` and the repository to Render as a Blueprint. Render builds the `Dockerfile`, gives you an HTTPS URL, and lets you add a custom domain.
- The Blueprint sets `SITE_URL` from `RENDER_EXTERNAL_URL`. After adding a custom domain, set `SITE_URL` to that HTTPS origin and rebuild. Add `YOUTUBE_API_KEY` only if you use the Videos source.
- The same HTTPS address is the website and the installable app. Do not purchase paid plans or domains without approval.

### Open AllTunes on an actual iPhone

`127.0.0.1` on an iPhone means the iPhone itself, so the phone cannot use the URLs above. Use one of these options:

- **HTTPS host with reverse proxy (recommended):** host the built `frontend/dist` folder on an HTTPS site and forward `/api/*` on that same site to your Flask backend over HTTPS. In Safari on iPhone, open the site, tap **Share**, then **Add to Home Screen**.
- **Separate HTTPS backend:** build with `VITE_API_BASE` set to the HTTPS backend URL (for example `https://api.example.com/api`), and add the frontend origin to `FRONTEND_ORIGINS` in `backend/.env`. Then restart Flask.
- **Local network test:** you can expose the built preview on your local network, but it uses HTTP. iOS may allow Add to Home Screen, yet service workers and a reliable installed PWA need HTTPS. Mixed HTTP/HTTPS requests from an HTTPS page are blocked by Safari.

Do not put private keys or `.env` values in frontend build variables.

### What the iPhone path implements (verify on a real device)

The behavior below is implemented and was tested only in desktop Chromium with an iPhone user agent, not on a real iPhone. Validate each item with the checklist at the end of this section.

- **Install:** Share > Add to Home Screen opens AllTunes in standalone mode with its own icon and splash color.
- **Background audio (native HTML5 only):** Music songs and Local Files are designed to play through one native `<audio>` element. On iPhone and iPad the Sound Engine is bypassed so direct native playback can continue when the screen locks or you switch apps. This is expected iOS behavior, pending hardware verification. Presets stay saved for desktop use. Crossfade and gapless preload are off on iPhone. The element plays in a loop and switches tracks on the loop-wrap event; if iOS suspends page scripts while the screen is locked, the next-track handoff may wait until the app wakes.
- **Lock-screen controls:** the Media Session API shows title, artist, album, artwork (app icon as fallback), play/pause, previous, next, and playback position where supported. AllTunes refreshes the handlers on each `playing` event.
- **Interruptions and errors:** the PlayerBar returns to Paused when iOS or Web Audio suspends audio, pressing Play resumes when allowed, and playback/stream errors show a clear message with the existing video fallback for Music.
- **Embedded Videos:** they still play in the built-in YouTube player while AllTunes is open. iOS pauses video audio when the screen locks or the app goes to the background; background video playback is not supported and AllTunes does not extract video audio.
- **Volume and sleep timer:** iOS ignores programmatic HTML5 volume and uses the hardware volume buttons for native audio. The volume slider and the sleep-timer 30 second fade-out still work for the video player and on desktop/other browsers. The sleep timer still stops playback on iPhone.
- **Analytics:** listening time credits forward media progress across gaps when scripts were suspended, so background playback is not dropped as a seek. Check that your listening stats match real playback on the device.

### iPhone test checklist (not yet run here)

1. Play a Music song, lock the screen, and confirm audio keeps playing. Repeat with a Local File.
2. Check Lock Screen and Control Center for title, artist, artwork, play/pause, previous/next, and seek.
3. Let a track end and confirm the next queued track starts in the background. Test Repeat queue on the last track.
4. Switch to another app and back. Check the PlayerBar and queue stay in sync.
5. Take a call or play audio in another app, then resume AllTunes.
6. Start a video, lock the screen, and confirm it pauses (expected iOS limit).

## Required attribution and disclosures

- Video results and the built-in video player are provided by YouTube. Use of those features is subject to the [YouTube Terms of Service](https://www.youtube.com/t/terms) and the [Google Privacy Policy](https://policies.google.com/privacy). In the app, the attribution note appears in Search when the Videos source is selected, in the video window whenever the embedded video player is active (including fallback from Music), and in **Settings > About AllTunes**.
- The built-in video player is the YouTube embedded player loaded through the official IFrame Player API. Its internal branding, controls, and ads must stay unchanged. AllTunes does not hide or alter them, and does not extract or proxy video audio.
- Video search uses YouTube Data API Services. See the [YouTube API Services Developer Policies](https://developers.google.com/youtube/terms/developer-policies). AllTunes intentionally shows no YouTube logos or brand assets outside the provider-controlled embedded player; attribution there is text and links only. Where the [YouTube Branding Guidelines](https://developers.google.com/youtube/terms/branding-guidelines) call for YouTube Brand Features or a logo, this remains a known limitation of this text-only approach.
- The Music source uses YouTube's unofficial Innertube interface through `ytmusicapi`. It is not an official API, is not endorsed by YouTube, and may stop working when YouTube changes its clients.

## Important notes

- AllTunes is deployed as a public HTTPS website and installable app at https://alltunes.onrender.com. See `DEPLOYMENT.md` for production checks, current limits, and hosting options.
- The embedded video player may show ads and controls provided by YouTube. AllTunes does not block ads, extract audio, or bypass playback rules.
- Video search API availability and quota limits may change. Review the official documentation: https://developers.google.com/youtube/v3/getting-started
- The Music source uses YouTube's unofficial Innertube interface through `ytmusicapi` and depends on the local Flask backend. It may stop working when YouTube changes its interface.
- Keep API keys private. Do not publish `.env` or commit it to a public code repository.
