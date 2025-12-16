import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import axios from 'axios';
import { createVolcVisualClient } from './volcVisualClient.js';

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

async function download(url, filePath) {
  const resp = await axios.get(url, { responseType: 'arraybuffer', timeout: 300_000 });
  fs.writeFileSync(filePath, Buffer.from(resp.data));
}

async function main() {
  const imageUrl = getArg('--image-url');
  if (!imageUrl) {
    throw new Error('Missing --image-url. Example: node src/gen-ages.js --image-url "https://.../input.png"');
  }

  const outDir = getArg('--out') || 'out';
  const noDownload = hasFlag('--no-download');

  const scale = Number(getArg('--scale') || 0.35);
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error('--scale must be a positive number');
  }

  const width = getArg('--width') ? Number(getArg('--width')) : undefined;
  const height = getArg('--height') ? Number(getArg('--height')) : undefined;
  const size = getArg('--size');

  // Optional prompt overrides:
  // - --prompt "..." (applies to all stages; supports {stage} placeholder)
  // - default prompt keeps background/composition stable and changes only age/clothes/hair
  const promptTemplate =
    getArg('--prompt') ||
    '生成一张该人物处于{stage}这个阶段的影像；背景与构图保持不变，只改变人物的年龄感以及与年龄匹配的服装和发型';

  const stages = [
    { key: 'age06', label: '6岁的孩子', outName: 'age06.jpg' },
    { key: 'age12', label: '12岁的少年', outName: 'age12.jpg' },
    { key: 'age18', label: '18岁的青年', outName: 'age18.jpg' },
    { key: 'age25', label: '25岁的成年', outName: 'age25.jpg' },
    { key: 'age40', label: '40岁的中年', outName: 'age40.jpg' },
    { key: 'age60', label: '60岁的老年', outName: 'age60.jpg' },
    { key: 'age80', label: '80岁的高龄老人', outName: 'age80.jpg' }
  ];

  ensureDir(outDir);

  const client = createVolcVisualClient();

  const results = [];

  for (const stage of stages) {
    const prompt = String(promptTemplate).replaceAll('{stage}', stage.label);

    const submitResp = await client.submitJimengV40Task({
      imageUrls: [imageUrl],
      prompt,
      scale,
      width,
      height,
      size,
      seed: -1
    });

    const taskId = submitResp?.data?.task_id;
    if (!taskId) {
      throw new Error(`Submit failed for ${stage.key}: ${JSON.stringify(submitResp)}`);
    }

    console.error(`[jimeng] submitted ${stage.key} task_id=${taskId}`);

    const doneResp = await client.waitJimengV40Done({ taskId, timeoutMs: 600_000 });

    const imageUrlOut = doneResp?.data?.image_urls?.[0];
    if (!imageUrlOut) {
      throw new Error(`No image_urls returned for ${stage.key}: ${JSON.stringify(doneResp)}`);
    }

    const outPath = path.join(outDir, stage.outName);
    if (!noDownload) {
      await download(imageUrlOut, outPath);
    }

    results.push({
      stage: stage.label,
      task_id: taskId,
      image_url: imageUrlOut,
      saved_to: noDownload ? null : outPath
    });
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        input_image_url: imageUrl,
        results
      },
      null,
      2
    )
  );

  if (!noDownload) {
    console.log(`\nDownloaded to: ${outDir}/`);
  }
}

main().catch((err) => {
  console.error(err?.response?.data || err);
  process.exitCode = 1;
});
