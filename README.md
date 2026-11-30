# Sticker Sonoro 🔊

A web app for making **WhatsApp stickers with sound**: pick an image, add up to 10 seconds of audio (upload it, take it from a video or record your voice) and send it to WhatsApp as one sticker that plays its sound.

**Site:** https://sebastianisazaj.github.io/sticker-sonoro/

## How it works

1. **Image**: cropped to 512 × 512 px (sticker size), with free, rounded, circle or heart shape, a white sticker outline and optional text (7 fonts, adjustable size). Exported as a transparent PNG.
2. **Sound**: upload MP3, M4A, WAV or OGG, use the sound from a video (MP4, MOV, WebM) or record your voice. Pick the part on the waveform (up to 9.9 s), with optional fade in/out and volume boost. Exported as mono 44.1 kHz MP3 at 128 kbps.
3. **Done**: preview the sticker playing, save each file, and send it:
   - **Option A · computer:** the Sticker Sonoro extension sends it from WhatsApp Web with the sound attached (see below).
   - **Option B · phone:** in WhatsApp, open a chat → stickers → **Create sticker** → pick the image → **sound-wave** button → import the audio → send. This only works if your account already has the sound-wave button (WhatsApp is rolling it out gradually).

   Whoever receives it taps it to hear it and can save it to **Favorites**.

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
6. Reload the Sticker Sonoro page. The **Send with WhatsApp Web** button appears in option A.

If Chrome says *"Manifest file is missing or unreadable"*, you selected a folder that doesn't directly contain `manifest.json`. Open the folders until you see `manifest.json` and select that folder.

### Notes

- It's unofficial. It uses WhatsApp Web's internal modules and turns on the sound-sticker flags in your tab only. WhatsApp could restrict accounts that use unofficial extensions, and a WhatsApp Web update can break it.
- It only runs on the Sticker Sonoro page and on `web.whatsapp.com`, and it doesn't send data to any server of ours.
- The way to send stickers with sound is based on public reverse engineering by projects such as [raditted/whatsapp-sound-sticker](https://github.com/raditted/whatsapp-sound-sticker) and [4x4Tools-Wa-Audio-Stickers](https://github.com/Insider4444/4x4Tools-Wa-Audio-Stickers). This extension's code is original.

To rebuild the ZIP after changing the extension: `python tools/build-extension-zip.py`.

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
js/image-editor.js      image crop, shape, outline and text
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
