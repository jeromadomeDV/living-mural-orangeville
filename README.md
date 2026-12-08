# Living Mural – Firehouse Subs Orangeville (web AR prototype v2)

Point the QR code at `index.html`. That page is the Firehouse-styled landing (map intro that
"triangulates" in on Orangeville), then the AR experience after the Start tap.

Files
- `index.html` – landing + AR (MindAR image tracking + three.js), audio, pose stabiliser, rotate prompt.
- `preview.html` – browser preview of the animation (no camera), with depth slider and sound.
- `mural.js` – the scene: 25 depth layers + a sloped ground/sky plate, timeline, waterfall shader, droplets.
- `layers/` – cut-out layers (WebP, each with the scenery behind it inpainted), `plate_ext.jpg` (background, outpainted past the frame), `layers.json` (positions, depths).
- `targets.mind` – compiled tracking target for this mural.
- `map.json` – simplified map data for the intro (Natural Earth, public domain).
- `brand/` – Firehouse Subs wordmark, emblem and red grain from the 500° master kit.
- `audio/music.mp3` (loops from the Start tap), `audio/voice.mp3` (starts 1.2 s after the mural is recognised; music dips under it).
  If only a single pre-mixed `audio/mix.mp3` is present, it plays on recognition instead.

Hosting
- Any HTTPS static host (camera needs HTTPS): GitHub Pages, Netlify, Cloudflare Pages, Vercel.
- Local test on a phone: `npx serve .` plus an HTTPS tunnel (e.g. `npx localtunnel --port 3000`).

Tracking notes
- Camera requested at 1280×720 so the mural is detected from further back.
- MindAR's own filter is light; a stabiliser in `index.html` smooths heavily when the phone is still and
  follows quickly when it moves. Content holds for 0.8 s through dropouts, then fades.
- Works in portrait and landscape. If the phone is rotated mid-session, tracking restarts automatically.
  Portrait shows a dismissible "Turn it sideways" card.
- Tuning: `stab.step` (rate formula), `HOLD`/`FADE`, `filterMinCF`/`filterBeta`, `mural.state.D` (viewing distance).
- Debug: add `?debug` to the URL to log raw vs smoothed pose in `window.__dbg`.

Rebuilding the layers
- `pipeline/` has the scripts: `rectify.py` (straighten photo), `sam.py`/`run_parts.py` (segment),
  `build2.py` (peel layers front to back, inpaint behind each with LaMa), `compile.mjs` (tracking target).
