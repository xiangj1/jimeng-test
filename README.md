## Jimeng API (Mock) + Node.js Client

This project **simulates** calling a "Jimeng AI"-style API endpoint that takes **image + text** and returns **more images**.

### 1) Install

```bash
npm install
```

### 2) Start mock server

```bash
npm run mock
```

Health check:

```bash
curl http://localhost:8787/health
```

### 3) Create a sample image (optional)

```bash
npm run sample-image
```

### 4) Call (image + prompt -> more images)

```bash
npm run gen -- --image ./sample.png --prompt "把这张图做成更有电影感的版本" --n 4 --size 1024x1024
```

### Config (real API)

Copy `.env.example` -> `.env`, then set:
- `JIMENG_API_BASE_URL`
- `JIMENG_API_KEY` (if required)
- `JIMENG_IMAGE_VARIATIONS_PATH` (if your real endpoint path differs)

The client implementation is in [src/jimengClient.js](src/jimengClient.js).
The mock server is in [server/mock-jimeng.js](server/mock-jimeng.js).

---

## Volcengine Jimeng Image 4.0 (Real API)

Per the official doc, Jimeng Image 4.0 is called via Visual gateway using **AK/SK signature** and a **2-step async flow**:
1) Submit task: `Action=CVSync2AsyncSubmitTask&Version=2022-08-31`
2) Poll result: `Action=CVSync2AsyncGetResult&Version=2022-08-31`

Important: the request uses `image_urls` (HTTP URLs). It does **not** directly upload a local file path. You need to host your `input.png` somewhere publicly accessible (e.g. TOS/ImageX/your own server) and pass its URL.

### Setup

Put your Volcengine keys into `.env` (you already use these names):
- `ACCESS_KEY`
- `SECRET_ACCESS_KEY`

Optional overrides:
- `VOLC_HOST` (default: `visual.volcengineapi.com`)
- `VOLC_REGION` (default: `cn-north-1`)
- `VOLC_SERVICE` (default: `cv`)
- `JIMENG_REQ_KEY` (default: `jimeng_t2i_v40`)

### Generate 7 age stages (6/12/18/25/40/60/80)

This submits **7 tasks** (one per age stage) for stable output:

```bash
npm run gen:ages -- --image-url "https://youke2.picui.cn/s1/2025/12/15/69400b3e52f09.png" --out out
```

If you want to keep the prompt strictly unchanged (not recommended for stage control), add `--strict-prompt`:

```bash
npm run gen:ages -- --image-url "https://youke2.picui.cn/s1/2025/12/15/69400b3e52f09.png" --strict-prompt --out out
```

Optionally override the prompt (by default it uses the exact wording from your requirement):

```bash
npm run gen:ages -- --image-url "https://youke2.picui.cn/s1/2025/12/15/69400b3e52f09.png" --prompt "..." --out out
```

- Outputs a JSON summary in stdout
- Downloads the first returned image for each stage to `out/age06.jpg`, `out/age12.jpg`, `out/age18.jpg`, `out/age25.jpg`, `out/age40.jpg`, `out/age60.jpg`, `out/age80.jpg`

Implementation:
- Signer: [src/volcSigner.js](src/volcSigner.js)
- Visual client: [src/volcVisualClient.js](src/volcVisualClient.js)
- Script: [src/gen-ages.js](src/gen-ages.js)

---

## Volcengine Jimeng Video 3.0 (Image-to-Video, first+last frame)

The Video 3.0 720P **image-to-video (first+last frame)** API uses the same Visual gateway:
- Submit: `Action=CVSync2AsyncSubmitTask&Version=2022-08-31`
- Poll: `Action=CVSync2AsyncGetResult&Version=2022-08-31`
- `req_key`: `jimeng_i2v_first_tail_v30`

Important constraints from the doc:
- Input supports either `image_urls` (2 URLs) **or** `binary_data_base64` (2 images)
- `frames` supports **5s** or **10s** only: `121` (5s) / `241` (10s)
- Returned `video_url` is valid for ~1 hour, so the script downloads it immediately

### Generate a full “6岁→80岁” life video from the 7 images

Because the API takes only **2 frames** at a time, the script generates **6 short clips** (6→12→…→80) and then stitches them locally with `ffmpeg` into a single file.

Run (uses `out/age06.jpg` ... `out/age80.jpg` by default):

```bash
npm run gen:life-video
```

Custom prompt and output folder:

```bash
npm run gen:life-video -- --prompt "..." --out out --videos-out out/videos
```

Prompt note:
- The script sends a **separate prompt per segment** (6→12, 12→18, ...).
- If you pass `--prompt`, you can use placeholders: `{from}`, `{to}`, `{seconds}`.

Notes:
- Default segment length is 5 seconds (`--frames 121`). With 7 images this yields 30s total, then the script speeds it up to `--target-seconds 25`.
- You need `ffmpeg` available on PATH to stitch (`brew install ffmpeg`).
- Outputs to `out/videos/`:
	- `seg*.mp4` (each transition clip)
	- `life_25s.mp4` (final stitched video)

Script:
- [src/gen-life-video.js](src/gen-life-video.js)
# jimeng-test
