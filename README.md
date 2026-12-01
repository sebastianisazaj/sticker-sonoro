# Sticker Talk, By Sebotas 🔊

A web app for making **WhatsApp stickers with sound**: pick an image, add audio (10 s, or up to 3 min with the extension) (upload it, take it from a video or record your voice) and send it to WhatsApp as one sticker that plays its sound.

**Site:** https://sebastianisazaj.github.io/sticker-sonoro/

## How it works

1. **Image, GIF or video**: cropped to 512 × 512 px (sticker size), with free, rounded, circle or heart shape, a white sticker outline and optional text (7 fonts, adjustable size). A still image is exported as a transparent PNG; a GIF or video becomes an **animated sticker** (animated WebP, up to 10 s of animation that loops, kept under ~500 KB by lowering size/fps/quality step by step).
   - **Video:** pick the clip start and length (up to 10 s). If the video has sound, the page asks **whether to keep it**; if you do, the video's sound loads in step 2 and the animation follows the part of the sound you trim.
   - **GIF / animated WebP:** decoded with WebCodecs `ImageDecoder` (Chrome, Edge, Safari 17+).
2. **Sound**: upload MP3, M4A, WAV or OGG, use the sound from a video (MP4, MOV, WebM) or record your voice. Pick the part on the waveform (up to 9.9 s, or up to 3 min in long mode), with optional fade in/out and volume boost. Exported as mono 44.1 kHz MP3 at 128 kbps.
3. **Done**: preview the sticker playing, save each file, and send it:
   - **Option A · computer:** the Sticker Talk extension sends it from WhatsApp Web with the sound attached (see below).
   - **Option B · phone:** in WhatsApp, open a chat → stickers → **Create sticker** → pick the image → **sound-wave** button → import the audio → send. This only works if your account already has the sound-wave button (WhatsApp is rolling it out gradually).

   Whoever receives it taps it to hear it and can save it to **Favorites**.

### How long can the sound be?

- **WhatsApp's own creator (option B):** up to 10 s with a photo, 5 s of a video's sound. That's a limit of the phone app's editor.
- **Option A (extension):** a *Long audio* switch allows up to **3 minutes**. Research behind it (November 2026):
  - WhatsApp Web's own code (`WAWebSoundStickerUtils.isCompleteStickerAudio`, `WAWebStickersGenerateStickerMessageProto`, `WAWebStickersParseStickerAudio`, build 2.3000.10565x) checks the audio's key, location, size > 0 and mimetype (`audio/ogg; codecs=opus`, `audio/mp4`, `audio/m4a`). **It doesn't check duration or a maximum size.**
  - In [Baileys #2932](https://github.com/WhiskeySockets/Baileys/issues/2932) a developer reported that on a phone (client 2.26.46.76) 25 s and 240 s sticker audio both played, and that the limit was the file size: ~952 KB played, ~983 KB failed. Stickers received from official clients had 1–20 s of audio.
  - So the page adjusts the Opus bitrate (48 kbps down to 16 kbps) to keep the audio under ~880 KB: 3 min ≈ 39 kbps ≈ 0.9 MB.
  - Caveats: it's one public test, not an official spec; older WhatsApp versions show the sticker without sound; WhatsApp could add a limit later.

### Why isn't there an "Add to WhatsApp" button?

A sticker with sound isn't a single file. Based on reverse engineering published on GitHub, it is two separately uploaded files (a WebP and an Ogg Opus audio clip) linked inside a special WhatsApp message (`audioStickerMessage`). When a page or app shares files through the share sheet, WhatsApp receives them as a separate image and audio. WhatsApp says in [WhatsApp/stickers#1163](https://github.com/WhatsApp/stickers/issues/1163) that audio for third-party sticker packs is on its roadmap but not available yet.

## WhatsApp Web extension (send with sound from a computer)

The [`extension/`](extension) folder is a Chrome/Edge extension (Manifest V3) that sends the sticker **with its audio linked**, even if your account doesn't have the sound-wave button:

1. The page builds the native format ([`js/wa-format.js`](js/wa-format.js)): an animated 512 × 512 WebP with EXIF metadata tag `0x5741` (including `sound-sha256`) and a mono 48 kHz Ogg Opus audio clip.
2. [`page-bridge.js`](extension/page-bridge.js) hands the files to the service worker, which opens or focuses the WhatsApp Web tab.
3. [`wa-sender.js`](extension/wa-sender.js), running inside WhatsApp Web with your session, uploads the encrypted audio, sends the sticker with `stickerAudio` to your chat with yourself and opens **Forward**. On your phone, tap it and choose **Add to Favorites**.

### Install (step by step)

1. Download [`downloads/sticker-sonoro-extension.zip`](downloads/sticker-sonoro-extension.zip).
2. Right-click the ZIP → **Extract All** → **Extract**. You get a `sticker-sonoro-extension` folder with `manifest.json` directly inside it.
3. In Chrome open `chrome://extensions` (in Edge, `edge://extensions`).
4. Turn on **Developer mode** (top right in Chrome, left panel in Edge).
5. Click **Load unpacked** and select the `sticker-sonoro-extension` folder, the one that contains `manifest.json`.
6. Reload the Sticker Talk page. The **Send with WhatsApp Web** button appears in option A.

If Chrome says *"Manifest file is missing or unreadable"*, you selected a folder that doesn't directly contain `manifest.json`. Open the folders until you see `manifest.json` and select that folder.

### Notes

- It's unofficial. It uses WhatsApp Web's internal modules and turns on the sound-sticker flags in your tab only. WhatsApp could restrict accounts that use unofficial extensions, and a WhatsApp Web update can break it.
- It only runs on the Sticker Talk page and on `web.whatsapp.com`, and it doesn't send data to any server of ours.
- The way to send stickers with sound is based on public reverse engineering by projects such as [raditted/whatsapp-sound-sticker](https://github.com/raditted/whatsapp-sound-sticker) and [4x4Tools-Wa-Audio-Stickers](https://github.com/Insider4444/4x4Tools-Wa-Audio-Stickers). This extension's code is original.

To rebuild the ZIP after changing the extension: `python tools/build-extension-zip.py`.

**Before every commit** run `python tools/stamp-assets.py`. It adds `?v=<content hash>` to the CSS, the JS modules (through an import map) and the ZIP link, so browsers never mix a new page with old cached JavaScript (GitHub Pages caches files for 10 minutes).

## Privacy

Everything runs in the browser: the image and audio are never uploaded to a server of ours. The only things loaded from the internet are the fonts (Google Fonts) and the MP3 encoder ([lamejs](https://github.com/zhuker/lamejs), LGPL), loaded from jsDelivr only when needed. If it doesn't load, the audio is saved as WAV.

## Local development

No build step. Serve the folder with any static server:

```bash
python -m http.server 5178
```

and open http://localhost:5178 (the extension also works on `localhost:5178`). Recording with the microphone on a phone needs HTTPS (GitHub Pages already has it).

## Structure

```
index.html              page
css/styles.css          styles (light and dark mode)
js/app.js               main flow, save/share, send through the extension
js/image-editor.js      image crop, shape, outline and text (still or animated)
js/media-frames.js      frames from GIFs (ImageDecoder) and videos (<video> seeking)
js/audio-editor.js      audio load (audio or video), recording, waveform and trim
js/audio-export.js      clip render and MP3/WAV encoding
js/wa-format.js         native WhatsApp format (animated WebP + EXIF, Ogg Opus)
js/confetti.js          celebration when the sticker is created
extension/              Chrome/Edge extension for WhatsApp Web
downloads/              ready-to-install extension ZIP
assets/                 icon, favicon and link preview image
tools/                  sources for og.png and icon-180.png, ZIP builder
```

To regenerate `assets/og.png` (link preview), with the local server running:

```bash
msedge --headless=new --window-size=1200,630 --screenshot=assets/og.png http://127.0.0.1:5178/tools/og.html
```

---

Independent project, not affiliated with WhatsApp or Meta.
