import axios from 'axios';
import { signVolcRequest } from './volcSigner.js';

const DEFAULT_HOST = 'visual.volcengineapi.com';
const DEFAULT_SCHEMA = 'https';
const DEFAULT_REGION = 'cn-north-1';
const DEFAULT_SERVICE = 'cv';

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isVerbose() {
  return process.env.VOLC_VERBOSE === '1' || process.env.JIMENG_VERBOSE === '1';
}

function requiredEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

export function createVolcVisualClient(options = {}) {
  const accessKeyId =
    options.accessKeyId || process.env.ACCESS_KEY || process.env.VOLC_ACCESS_KEY_ID || process.env.AK;
  const secretAccessKey =
    options.secretAccessKey ||
    process.env.SECRET_ACCESS_KEY ||
    process.env.VOLC_SECRET_ACCESS_KEY ||
    process.env.SK;

  if (!accessKeyId) requiredEnv('ACCESS_KEY');
  if (!secretAccessKey) requiredEnv('SECRET_ACCESS_KEY');

  const host = options.host || process.env.VOLC_HOST || DEFAULT_HOST;
  const schema = options.schema || process.env.VOLC_SCHEMA || DEFAULT_SCHEMA;
  const region = options.region || process.env.VOLC_REGION || DEFAULT_REGION;
  const service = options.service || process.env.VOLC_SERVICE || DEFAULT_SERVICE;

  const endpoint = `${schema}://${host}`;
  const http = axios.create({ baseURL: endpoint, timeout: 120_000 });

  async function postAction({ action, version, body }) {
    const query = { Action: action, Version: version };
    const path = '/';
    const method = 'POST';

    const bodyJson = JSON.stringify(body ?? {});
    const bodyBytes = Buffer.from(bodyJson, 'utf8');

    const contentType = 'application/json';
    const baseHeaders = {
      'Content-Type': contentType
    };

    const signed = signVolcRequest({
      method,
      host,
      path,
      query,
      headers: baseHeaders,
      bodyBytes,
      accessKeyId,
      secretAccessKey,
      region,
      service
    });

    const resp = await http.post(path, bodyJson, {
      params: query,
      headers: {
        Host: host,
        'Content-Type': contentType,
        'X-Date': signed.xDate,
        'X-Content-Sha256': signed.payloadHash,
        Authorization: signed.authorization
      }
    });

    return resp.data;
  }

  async function getTaskResult({ reqKey, taskId, reqJson }) {
    if (!reqKey) throw new Error('reqKey is required');
    if (!taskId) throw new Error('taskId is required');

    const body = {
      req_key: reqKey,
      task_id: taskId
    };

    if (reqJson !== undefined) {
      body.req_json = typeof reqJson === 'string' ? reqJson : JSON.stringify(reqJson);
    }

    return postAction({
      action: 'CVSync2AsyncGetResult',
      version: '2022-08-31',
      body
    });
  }

  async function waitTaskDone({ reqKey, taskId, reqJson, timeoutMs = 300_000 }) {
    const start = Date.now();
    let delayMs = 1500;

    while (true) {
      const resp = await getTaskResult({ reqKey, taskId, reqJson });
      if (resp?.code !== 10000) return resp;

      const status = resp?.data?.status;
      if (isVerbose()) {
        const elapsedMs = Date.now() - start;
        // eslint-disable-next-line no-console
        console.error(`[jimeng] task=${taskId} status=${status || 'unknown'} elapsed=${elapsedMs}ms`);
      }
      if (status === 'done') return resp;

      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for task ${taskId} (last status=${status || 'unknown'})`);
      }

      await sleep(delayMs);
      delayMs = Math.min(5000, Math.floor(delayMs * 1.2));
    }
  }

  return {
    getTaskResult,
    waitTaskDone,
    async submitJimengV40Task({ reqKey = 'jimeng_t2i_v40', imageUrls = [], prompt, scale = 0.5, width, height, size, seed }) {
      if (!prompt) throw new Error('prompt is required');
      if (!Array.isArray(imageUrls)) throw new Error('imageUrls must be an array');

      const body = {
        req_key: reqKey,
        image_urls: imageUrls,
        prompt,
        scale
      };

      if (width != null && height != null) {
        body.width = Number(width);
        body.height = Number(height);
      } else if (size != null) {
        body.size = Number(size);
      }

      if (seed != null) body.seed = Number(seed);

      return postAction({
        action: 'CVSync2AsyncSubmitTask',
        version: '2022-08-31',
        body
      });
    },

    async getJimengV40Result({ reqKey = 'jimeng_t2i_v40', taskId, returnUrl = true }) {
      if (!taskId) throw new Error('taskId is required');

      return getTaskResult({
        reqKey,
        taskId,
        reqJson: { return_url: Boolean(returnUrl) }
      });
    },

    async waitJimengV40Done({ reqKey = 'jimeng_t2i_v40', taskId, returnUrl = true, timeoutMs = 180_000 }) {
      return waitTaskDone({ reqKey, taskId, reqJson: { return_url: Boolean(returnUrl) }, timeoutMs });
    },

    async submitJimengI2VFirstTailV30Task({
      reqKey = 'jimeng_i2v_first_tail_v30',
      imageUrls,
      binaryDataBase64,
      prompt,
      seed = -1,
      frames = 121
    }) {
      if (!prompt) throw new Error('prompt is required');
      const hasUrls = Array.isArray(imageUrls) && imageUrls.length > 0;
      const hasB64 = Array.isArray(binaryDataBase64) && binaryDataBase64.length > 0;
      if (!hasUrls && !hasB64) {
        throw new Error('Either imageUrls or binaryDataBase64 is required');
      }

      const body = {
        req_key: reqKey,
        prompt,
        seed: Number(seed),
        frames: Number(frames)
      };

      if (hasUrls) body.image_urls = imageUrls;
      if (hasB64) body.binary_data_base64 = binaryDataBase64;

      return postAction({
        action: 'CVSync2AsyncSubmitTask',
        version: '2022-08-31',
        body
      });
    }
  };
}
