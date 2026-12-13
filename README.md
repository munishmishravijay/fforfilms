# Fforfilms Studio

Send an interview clip and photos, pick **Red**, **Black** or **Dual Palette (Best Edit)**, and get a finished 1080x1920 Short with captions, face framing, zooms, cutaways, music, thumbnail, title, description and Instagram caption. Then ask for changes in plain words ("shorter headline", "neon captions", "switch to Dual Palette") and it re-edits.

Groq does the transcription (Whisper) and the planning and writing (Llama 3.3 70B). Everything else runs in the browser.

## Host it on GitHub Pages (free)
1. Unzip the download and open the `fforfilms-studio-github` folder.
2. On github.com, create a **Public** repository.
3. Click **uploading an existing file**. Drag in **everything inside** the folder: `index.html`, `app.js`, `engine.js`, `encoder.js`, `ai.js`, `track.js`, `styles.css`, the `vendor` folder, the `api` folder, `server.js`, `package.json`, `README.md`. Commit to `main`.
4. **Settings > Pages**: Source **Deploy from a branch**, Branch **main**, folder **/ (root)**, Save.
5. Open `https://YOUR-USERNAME.github.io/REPO-NAME/`, tap the gear, paste your Groq key (`gsk_…`) and Save. The key is stored only in that browser on that device.

Never upload your Groq key or a `.env` file to GitHub.

## How it works
1. Tap **+** and attach the interview video, photos/posters and (optional) music. Type a caption if you like; `guest: Name` and `host: Name` set the name captions.
2. It asks **Which style should I edit this in?** You can also pick a caption look.
3. It does the whole edit and shows each step: crop black bars, track faces and camera cuts, transcribe, fix names, trim leftover words, plan the headline/zooms/cutaways/cuts, cut out photos, render, write SEO and make a thumbnail.
4. You get the video, thumbnail, subtitles (.srt), title, description and Instagram caption, each with Download or Copy.
5. Type changes, or tap a suggestion. It edits and renders again.
6. The **editor** (sliders icon) has every control: trim, crop, images, music, style text, info cards, hero cut-out, end card, framing, caption style/font/size/position/colours, headline font, progress bar, subtitles, zooms, cutaways, layout cuts, name captions, render quality, thumbnail, project save/load and SEO.

## Rendering
Video is rendered **frame by frame**: the MP4/MOV file is read and decoded directly (mp4box.js + WebCodecs), each frame is drawn in the chosen style, then encoded to H.264 MP4 with mp4-muxer. It does not depend on the browser playing the video, so phones can't stop it. It's usually faster than real time. If a browser can't do that, it falls back to seeking the video frame by frame, and then to live recording.

## Caption styles
House (style default), Word pop, Bold outline, Karaoke box, Neon glow, Dark bar, Clean minimal. Fonts: Poppins, Montserrat, Anton, Bebas Neue, Oswald, Bangers, Archivo Black, Mukta, Noto Sans Devanagari (Hindi script), Playfair Display, Inter. Size, position, capitals, highlight and keyword colours, and 1-3 words per caption.

## Optional: your own server
`node server.js` (Node 18+) serves the site and keeps the Groq key on the server (`GROQ_API_KEY` in `.env`). It also deploys to Vercel/Render. Then no key is needed in the browser.

## Notes
- The site loads the face model and cut-out models from cdn.jsdelivr.net, storage.googleapis.com and staticimgly.com.
- Use JPG, PNG or WebP photos (HEIC does not work in browsers).
- Sound is encoded as AAC where the browser supports it, otherwise Opus.
- Third-party code in `vendor/`: mp4-muxer (MIT) and mp4box.js (BSD-3); licences included.
