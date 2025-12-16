import crypto from 'node:crypto';

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hmacSha256(key, msg) {
  return crypto.createHmac('sha256', key).update(msg).digest();
}

// RFC3986 encode (space -> %20, not '+')
function rfc3986Encode(str) {
  return encodeURIComponent(str)
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function canonicalQueryString(query) {
  const entries = Object.entries(query || {})
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => [String(k), String(v)]);

  entries.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));

  return entries.map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(v)}`).join('&');
}

function formatXDate(date) {
  // YYYYMMDDTHHMMSSZ (UTC)
  const pad = (n) => String(n).padStart(2, '0');
  return (
    String(date.getUTCFullYear()) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    'T' +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z'
  );
}

export function signVolcRequest({
  method,
  host,
  path = '/',
  query,
  headers,
  bodyBytes,
  accessKeyId,
  secretAccessKey,
  region,
  service,
  now = new Date()
}) {
  const xDate = formatXDate(now);
  const shortDate = xDate.slice(0, 8);

  const payloadHash = sha256Hex(bodyBytes ?? Buffer.from(''));

  const normalizedHeaders = {
    ...headers,
    Host: host,
    'X-Date': xDate,
    'X-Content-Sha256': payloadHash
  };

  // Canonical headers must be lowercase, sorted by header name.
  const headersToSign = Object.entries(normalizedHeaders)
    .map(([k, v]) => [String(k).toLowerCase(), String(v).trim()])
    // only sign a minimal stable set unless caller already passed more
    .filter(([k]) => ['host', 'x-date', 'x-content-sha256', 'content-type'].includes(k));

  headersToSign.sort((a, b) => a[0].localeCompare(b[0]));

  const canonicalHeaders = headersToSign.map(([k, v]) => `${k}:${v}\n`).join('');
  const signedHeaders = headersToSign.map(([k]) => k).join(';');

  const canonicalQS = canonicalQueryString(query);

  const canonicalRequest =
    `${method.toUpperCase()}\n` +
    `${path}\n` +
    `${canonicalQS}\n` +
    `${canonicalHeaders}\n` +
    `${signedHeaders}\n` +
    `${payloadHash}`;

  const credentialScope = `${shortDate}/${region}/${service}/request`;
  const stringToSign =
    `HMAC-SHA256\n${xDate}\n${credentialScope}\n${sha256Hex(Buffer.from(canonicalRequest))}`;

  const kDate = hmacSha256(Buffer.from(secretAccessKey, 'utf8'), shortDate);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'request');

  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization =
    `HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, ` +
    `Signature=${signature}`;

  return {
    xDate,
    payloadHash,
    authorization,
    signedHeaders
  };
}
