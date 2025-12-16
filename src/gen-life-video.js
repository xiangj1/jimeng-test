import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import axios from 'axios';
import { createVolcVisualClient } from './volcVisualClient.js';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx === -1) return undefined;
  return process.argv[idx + 1];
}

function hasFlag(flag) {
  return process.argv.includes(flag);
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function readB64(filePath) {
  const buf = fs.readFileSync(filePath);
  return buf.toString('base64');
}

async function download(url, filePath) {
  const resp = await axios.get(url, { responseType: 'arraybuffer', timeout: 300_000 });
  fs.writeFileSync(filePath, Buffer.from(resp.data));
}

function assertFfmpegAvailable() {
  const res = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  if (res.status !== 0) {
    throw new Error('ffmpeg not found. Install it (e.g. `brew install ffmpeg`) or run with --no-stitch.');
  }
}

function buildConcatListFile(files, listPath) {
  // Use ffmpeg concat demuxer list format.
  // Paths may contain spaces; ffmpeg expects single-quoted entries.
  const lines = files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join('\n');
  fs.writeFileSync(listPath, lines + '\n', 'utf8');
}

async function main() {
  const outDir = getArg('--out') || 'out';
  const videosDir = getArg('--videos-out') || path.join(outDir, 'videos');
  const promptArg = getArg('--prompt');
  const noStitch = hasFlag('--no-stitch');
  const noDownload = hasFlag('--no-download');
  const maxRetries = Number(getArg('--retries') || 3);
  const retryDelayMs = Number(getArg('--retry-delay-ms') || 2500);
  const onlySegment = getArg('--segment');

  // Video 3.0 720P supports frames: 121 (5s) or 241 (10s)
  const frames = Number(getArg('--frames') || 121);
  if (![121, 241].includes(frames)) {
    throw new Error('--frames must be 121 (5s) or 241 (10s) for jimeng_i2v_first_tail_v30');
  }

  const targetSeconds = Number(getArg('--target-seconds') || 25);
  if (!Number.isFinite(targetSeconds) || targetSeconds <= 0) {
    throw new Error('--target-seconds must be a positive number');
  }

  const segmentSeconds = frames === 241 ? 10 : 5;

  // Default: use the 7 images created by gen-ages.
  const imagesCsv =
    getArg('--images') ||
    [
      path.join(outDir, 'age06.jpg'),
      path.join(outDir, 'age12.jpg'),
      path.join(outDir, 'age18.jpg'),
      path.join(outDir, 'age25.jpg'),
      path.join(outDir, 'age40.jpg'),
      path.join(outDir, 'age60.jpg'),
      path.join(outDir, 'age80.jpg')
    ].join(',');

  const imagePaths = imagesCsv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (imagePaths.length < 2) {
    throw new Error('Need at least 2 images. Provide --images "a.jpg,b.jpg"');
  }

  for (const p of imagePaths) {
    if (!fs.existsSync(p)) {
      throw new Error(`Missing image file: ${p}`);
    }
  }

  const segmentPromptTemplate =
    promptArg ||
    `生成一个{seconds}秒的连续单镜头视频：同一个人从{from}自然长到{to}。

只保留最关键约束（请严格遵守）：
1) 必须是同一个人：脸型五官比例一致，不要换人。
2) 背景/构图/机位/光照保持不变，不要换景、不要镜头切换。
3) 变化要“逐帧渐变”：脸和衣物在时间轴上缓慢插值过渡，禁止 1-2 帧突然切换（禁止闪烁/跳变/瞬间换装）。
4) 姿态尽量稳定，避免大动作造成突变。

期望观感：像同一镜头下的平滑 morph，过程连续、自然、无跳切。`;

  function renderSegmentPrompt({ fromLabel, toLabel }) {
    return String(segmentPromptTemplate)
      .replaceAll('{from}', fromLabel)
      .replaceAll('{to}', toLabel)
      .replaceAll('{seconds}', String(segmentSeconds));
  }

  const labels = getArg('--labels')
    ? getArg('--labels').split(',').map((s) => s.trim())
    : ['6岁', '12岁', '18岁', '25岁', '40岁', '60岁', '80岁'];

  if (labels.length !== imagePaths.length) {
    throw new Error(
      `--labels count (${labels.length}) must match images count (${imagePaths.length}). Omit --labels to use defaults.`
    );
  }

  ensureDir(videosDir);

  const client = createVolcVisualClient();

  async function submitWithRetry(payload, { segmentIndex, fromLabel, toLabel }) {
    let attempt = 0;
    // Retry a small set of common transient errors; treat everything else as non-retriable.
    const retriableCodes = new Set([50400, 50429, 50430, 50500, 50501]);

    while (true) {
      attempt += 1;
      let resp;
      try {
        resp = await client.submitJimengI2VFirstTailV30Task(payload);
      } catch (err) {
        // axios throws on non-2xx; volc returns structured {code,message,...} in body.
        resp = err?.response?.data;
        if (!resp) throw err;
      }

      if (resp?.code === 10000 && resp?.data?.task_id) return resp;

      const code = resp?.code;
      const msg = resp?.message;
      const canRetry = attempt <= maxRetries && retriableCodes.has(code);

      if (!canRetry) {
        throw new Error(
          `Submit failed (segment ${segmentIndex} ${fromLabel}->${toLabel}, attempt ${attempt}/${maxRetries + 1}): ${JSON.stringify(resp)}`
        );
      }

      const waitMs = retryDelayMs * attempt;
      console.error(
        `[jimeng-video] submit failed (segment ${segmentIndex} ${fromLabel}->${toLabel}) code=${code} message=${msg}; retrying in ${waitMs}ms...`
      );
      await sleep(waitMs);
    }
  }

  // Generate one clip per adjacent pair.
  const segmentFiles = [];
  const maxSegmentIndex = imagePaths.length - 1; // 1-based in CLI
  let startIndex = 0;
  let endIndex = imagePaths.length - 2;
  if (onlySegment !== undefined) {
    const seg = Number(onlySegment);
    if (!Number.isInteger(seg) || seg < 1 || seg > maxSegmentIndex) {
      throw new Error(`--segment must be an integer in [1, ${maxSegmentIndex}]`);
    }
    startIndex = seg - 1;
    endIndex = seg - 1;
  }

  for (let i = startIndex; i <= endIndex; i += 1) {
    const first = imagePaths[i];
    const last = imagePaths[i + 1];
    const fromLabel = labels[i];
    const toLabel = labels[i + 1];

    const prompt = renderSegmentPrompt({ fromLabel, toLabel });

    const submitResp = await submitWithRetry(
      {
      binaryDataBase64: [readB64(first), readB64(last)],
      prompt,
      frames,
      seed: -1
      },
      { segmentIndex: i + 1, fromLabel, toLabel }
    );

    const taskId = submitResp.data.task_id;
    console.error(`[jimeng-video] submitted seg${String(i + 1).padStart(2, '0')} task_id=${taskId} ${fromLabel}->${toLabel}`);

    const doneResp = await client.waitTaskDone({
      reqKey: 'jimeng_i2v_first_tail_v30',
      taskId,
      timeoutMs: 600_000
    });

    const videoUrl = doneResp?.data?.video_url;
    if (!videoUrl) {
      throw new Error(`No video_url returned (segment ${i}): ${JSON.stringify(doneResp)}`);
    }

    const segFile = path.join(videosDir, `seg${String(i + 1).padStart(2, '0')}_${fromLabel}-${toLabel}.mp4`);
    if (!noDownload) {
      await download(videoUrl, segFile);
    }

    segmentFiles.push(path.resolve(segFile));

    console.log(
      JSON.stringify(
        {
          ok: true,
          segment: i + 1,
          from: fromLabel,
          to: toLabel,
          task_id: taskId,
          video_url: videoUrl,
          saved_to: noDownload ? null : segFile
        },
        null,
        2
      )
    );
  }

  if (onlySegment !== undefined) {
    console.log(`\nGenerated segment ${onlySegment}.`);
    return;
  }

  if (noDownload) {
    console.log('\n(no-download) Skipped downloading segments.');
    return;
  }

  if (noStitch) {
    console.log(`\nSegments downloaded to: ${videosDir}/`);
    return;
  }

  assertFfmpegAvailable();

  // Concatenate segments.
  const listPath = path.join(videosDir, 'concat.txt');
  buildConcatListFile(segmentFiles, listPath);

  const concatOut = path.join(videosDir, 'life_concat.mp4');
  {
    const r = spawnSync(
      'ffmpeg',
      ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', concatOut],
      { stdio: 'inherit' }
    );
    if (r.status !== 0) throw new Error('ffmpeg concat failed');
  }

  // Adjust duration to targetSeconds by changing playback speed (no audio).
  // API clips are typically 5s (121 frames) or 10s (241 frames). With 7 images, there are 6 segments.
  const totalSeconds = segmentSeconds * (imagePaths.length - 1);
  const speed = totalSeconds / targetSeconds;

  const finalOut = path.join(videosDir, `life_${targetSeconds}s.mp4`);
  {
    const filter = `setpts=PTS/${speed}`;
    const r = spawnSync('ffmpeg', ['-y', '-i', concatOut, '-vf', filter, '-an', finalOut], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('ffmpeg speed-adjust failed');
  }

  console.log(`\nFinal video: ${finalOut}`);
  console.log(`Segments: ${videosDir}/seg*.mp4`);
  console.log(`Note: video URLs expire in ~1 hour, but files are saved locally.`);
}

main().catch((err) => {
  console.error(err?.response?.data || err);
  process.exitCode = 1;
});
