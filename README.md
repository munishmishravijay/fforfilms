# Fforfilms Studio

A web app that edits an interview clip into a Fforfilms Short in **Red Style**, **Black Style** or **Dual Palette (Best Edit)**.
It renders 1080x1920 video in the browser. Groq handles transcription (Whisper) and planning (Llama 3.3 70B).

The site needs internet access to cdn.jsdelivr.net, storage.googleapis.com and staticimgly.com (face and cut-out models) and to Google Fonts.

## Host it on GitHub Pages (free)
1. Unzip the download. Open the `fforfilms-studio` folder.
2. On github.com create a new **Public** repository, e.g. `fforfilms-studio`.
3. Click **uploading an existing file**. Select **all files inside** the folder (index.html, app.js, engine.js, ai.js, track.js, styles.css, server.js, package.json, README.md and the `api` folder) and drag them in. `index.html` must be at the top level of the repo, not inside another folder. Commit to `main`.
4. **Settings > Pages > Build and deployment**: Source **Deploy from a branch**, Branch **main**, folder **/ (root)**, Save.
5. Wait 1-2 minutes, then open `https://YOUR-USERNAME.github.io/fforfilms-studio/`
6. On the site, paste your Groq key (`gsk_...`) in the **Groq API key** box at the top of the start page and press **Save key**. It is stored only on that device's browser, never in the repo. Each phone or computer you use needs the key once; **Change** and **Remove** are next to it.

Never upload your Groq key or a `.env` file to GitHub.

**If AI calls fail on GitHub Pages**: import the same repo into **Vercel** (Add New Project > pick the repo > Deploy), add `GROQ_API_KEY` under Environment Variables, and use the Vercel link. That runs the included backend.

## Run it on your computer
1. Install Node.js 18 or newer.
2. Copy `.env.example` to `.env` and put your Groq key in it: `GROQ_API_KEY=gsk_...`
3. In this folder run: `node server.js`
4. Open http://localhost:3000 in **Chrome or Edge on a computer**.

The server needs no npm packages. It serves the site files and passes `/api/transcribe` and `/api/chat` to Groq, so your key never reaches the browser.

## Put it online
- **Render / Railway / any VPS**: start command `node server.js`, add the environment variable `GROQ_API_KEY`.
- **Vercel**: import the folder as a project (framework "Other"). The `api/` functions run as serverless routes and the root files are served as the site. Add `GROQ_API_KEY` in Project Settings > Environment Variables. Vercel limits uploads to 4.5 MB per request; the app sends 60-second 16 kHz WAV pieces (about 1.9 MB each), so this is fine.
- To host the page and the API on different domains, open **Settings** in the app and enter the backend URL.

## Autopilot (the normal way)
The site opens on Autopilot. It works like asking Claude to edit:
1. Drop the **interview video** and your **photos/posters** (and BGM if you want). Caption, names and facts are optional, but they make it sharper.
2. Press **Next**. It asks: *Which style should I edit this in?* Pick **Red**, **Black** or **Dual Palette (Best Edit)**.
3. It does the rest by itself:
   - removes black bars
   - finds camera cuts and tracks faces, so every crop and zoom stays on the speaker
   - transcribes with Groq and fixes names from your caption, in Roman Hinglish
   - cuts leftover words like "okay, thank you" from the start, at a silence or camera cut
   - plans the headline, info cards, zooms, cutaways, layout cuts and name lower-thirds
   - removes the hero photo's background (Red Style) and the end-card photos' background (Black Style)
   - mixes the voice and BGM, then renders the 1080x1920 MP4
   - writes the YouTube title, description, Instagram caption and thumbnail prompt
4. You get the video, a download button, notes on anything to check (unclear speech, image order, missing BGM) and the SEO with Copy buttons. **Fine-tune in editor** opens everything for changes, then you can re-render.

Images are used in upload order. People are never identified by face; names come only from what you type or what the caption/transcript says. Files whose names contain *poster, still, film, first look* and so on are treated as posters; other photos are treated as people (first = guest, second = host).

## Manual editor
1. **Media**: drop the interview clip. Set start/end (cut the leftover words at the start). Crop away banners or black bars ("Detect black bars" does it automatically). Add posters/photos in cutaway order, plus BGM.
2. **Style**: pick Red, Black or Dual Palette. Fill in the headline (`*stars*` = keyword colour, `/` = line break in Red), names, roles, info cards (Red), end card (Black). Move the framing sliders until the face sits right.
3. **Words**: paste your caption (it fixes name spellings), choose language and script (Roman Hinglish by default), then **Transcribe with Groq**. Edit any chunk; `*word*` marks a keyword.
4. **Edit**: **Plan the edit with AI** sets headline, zooms, cutaways, layout cuts and name lower-thirds. "Quick plan" does the same with rules and no AI. Every row can be edited, and clicking a row jumps the preview to it.
5. **Export**: Render. It records in real time (a 60s Short takes about 60s). Keep the tab in front. Download the MP4.
6. **SEO**: add checked facts (release date, cast, director), then generate the YouTube title, description (with the "what happens in the video" paragraph), Instagram caption and thumbnail prompt.

Space = play/pause, left/right arrows = 1 second back/forward. Save project / load project stores all text and timings.

## What is different from the full Claude workflow
- **Upscaling**: there is no Real-ESRGAN upscale or AI sharpening. The grade (contrast, saturation, warm tint) is applied live.
- **Face tracking**: the face model is MediaPipe's short-range detector. It works on normal interview shots, but very wide shots with small faces may fall back to centred framing (the result screen says when).
- **Hero cut-out**: "Remove background" runs an AI model in the browser. It downloads the model the first time. For best results upload a PNG cut-out.
- **Facts**: facts are not looked up on the web. Check release dates and cast yourself and type them in.
- **MP4 codec**: H.264 MP4 needs desktop Chrome or Edge (version 126 or newer). Other browsers may produce WebM or VP9.
- **Loudness**: audio is levelled to about -14 LUFS using an RMS estimate, with a limiter. It is not true EBU R128 loudnorm.

## Files
- `server.js`: static server plus Groq proxy
- `api/`: the same proxy as Vercel functions
- `index.html`, `styles.css`: the 3D interface
- `track.js`: face tracking and camera-cut detection
- `engine.js`: frame renderer for all three styles (all layout numbers come from the house style)
- `ai.js`: Groq calls, audio chunking, subtitle chunking, edit planner, SEO
- `app.js`: Autopilot pipeline, preview, timeline, editors, audio mix with BGM ducking, export
