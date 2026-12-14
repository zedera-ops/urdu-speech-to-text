# Urdu Speech to Text (Offline): how to install

Free, no account, no paid AI. The speech engine (OpenAI's Whisper) runs on your own
device. You need internet only once, to download the model. After that it works offline.

There are two parts:

| Part | Use it on | Listens to |
|---|---|---|
| **Chrome extension** (`urdu-stt-extension.zip`) | Windows / Mac / Linux laptop, in Chrome or Edge | Any browser tab (YouTube, Zoom/Meet in the browser, news), your microphone, or your whole screen/system audio |
| **Web app** (`urdu-stt-web.zip`) | Phones (Android, iPhone) and laptops | Your microphone and audio files (voice notes, MP3, M4A, WAV, OGG) |

---

## 1. Chrome extension (laptop / desktop)

1. Unzip `urdu-stt-extension.zip`. You get a folder called `urdu-stt-extension`. Keep it somewhere permanent, such as Documents. Don't delete it later, because Chrome runs the extension from it.
2. In Chrome, go to `chrome://extensions` (in Edge, go to `edge://extensions`).
3. Turn on **Developer mode** (top right in Chrome, bottom left in Edge).
4. Click **Load unpacked** and choose the `urdu-stt-extension` folder.
5. Click the puzzle icon in the toolbar and **pin** "Urdu Speech to Text".

**To transcribe a tab:** open the video or meeting tab, then click the extension icon (or press **Alt+Shift+U**).
A small window opens and writes Urdu text as people speak. You still hear the tab normally.

**First time only:** the window downloads the model you picked (the Small model is the default, about 250–600 MB).
Wait for the status line to say *Ready … Works offline*.

**Other sources in the window:**
- **Microphone:** click it and allow microphone access.
- **Screen / system audio:** picks up sound from any app (for example the Zoom desktop app or a media player). In Chrome's picker choose **Entire screen** and tick **Share system audio**. On Windows this works fully. On a Mac, Chrome can only share tab audio this way.
- **Audio file:** pick a recording.

Use **Copy** or **Save .txt** to keep the text. The text also stays in the window after you close it.

## 2. Web app (phone or laptop)

The web app has to be hosted on an **https** address once. After you open it there, you can install it on your phone and it works offline.

**Easiest free hosting, about 2 minutes:**
1. On a computer, go to **https://app.netlify.com/drop** and sign up for free.
2. Unzip `urdu-stt-web.zip` and drag the `urdu-stt-web` folder onto the page.
3. Netlify gives you an address like `https://something.netlify.app`. Open it on your phone.

(GitHub Pages, Cloudflare Pages or any other https host works too. Upload the contents of the folder.)

**Install it on your phone:**
- **Android (Chrome):** open the address, then use the ⋮ menu and choose **Add to Home screen** / **Install app**.
- **iPhone (Safari):** open the address, then use the Share button and choose **Add to Home Screen**.

Then open it from the home screen, tap **Download for offline** once (use Wi-Fi), and wait for *Ready*.
After that it works in airplane mode.

**Phones:** the **Base** model is the quickest. **Small** is more accurate but slower on older phones.
iPhones only allow the microphone and files. Apple doesn't let any app listen to other apps' audio.

---

## Choosing a model

| Model | Download | Speed | Urdu accuracy |
|---|---|---|---|
| **Google (online, Chrome), the default** | none | instant | **best**, but microphone only and needs internet |
| Tiny | ≈ 40–80 MB | fastest | rough |
| Base | ≈ 80–150 MB | fast, good for phones | fair |
| Small | ≈ 250–600 MB | good on most laptops | good, the best offline balance |
| Large v3 Turbo | ≈ 0.6–1.1 GB | needs a strong graphics card | best |

The size depends on whether your device uses its graphics card (GPU) or the processor (CPU). The app chooses automatically.
The status line shows which one it uses. Each model downloads once. **Delete downloaded models** frees the space.

## Good to know

- **Google (online)** is the default in the Model menu. It uses the speech service built into Chrome: it's fast and free, but it works with the **microphone only**, needs internet, and sends your audio to Google. Nothing downloads while it's selected. Pick any other model for offline use and for tab audio, screen audio and files.
- **Improve with Large v3 Turbo** appears after you stop a live session. It rewrites that recording with the most accurate model in the background (on a laptop GPU this takes a few times the length of the audio).

- Text is always written in Urdu script. If the speaker uses English or another language, Whisper usually still writes Urdu (often translated or transliterated), but the result is less reliable than for Urdu speech.
- Live text appears in short bursts, a phrase at a time after each pause, not word by word.
- Clear audio gives the best results. Heavy background music or noise lowers accuracy.
- If the text falls behind ("Catching up…"), choose a smaller model.
- Nothing you record leaves your device.
