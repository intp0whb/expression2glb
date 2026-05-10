import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const uploadRoot = path.join(rootDir, 'uploads');
const outputRoot = path.join(rootDir, 'outputs', 'web');
const port = Number(process.env.PORT || 3000);

fs.mkdirSync(uploadRoot, { recursive: true });
fs.mkdirSync(outputRoot, { recursive: true });

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.png': 'image/png',
  '.glb': 'model/gltf-binary',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, headers);
  res.end(body);
}

function sendJson(res, status, body) {
  send(res, status, JSON.stringify(body), { 'content-type': 'application/json; charset=utf-8' });
}

function safeResolve(baseDir, requestPath) {
  const resolved = path.resolve(baseDir, requestPath);
  if (!resolved.startsWith(baseDir)) return null;
  return resolved;
}

function parseMultipart(buffer, contentType) {
  const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!boundaryMatch) throw new Error('Missing multipart boundary.');

  const boundary = Buffer.from(`--${boundaryMatch[1] || boundaryMatch[2]}`);
  const fields = {};
  const files = {};
  let cursor = 0;

  while (true) {
    const boundaryStart = buffer.indexOf(boundary, cursor);
    if (boundaryStart === -1) break;

    let partStart = boundaryStart + boundary.length;
    if (buffer.slice(partStart, partStart + 2).toString() === '--') break;
    if (buffer.slice(partStart, partStart + 2).toString() === '\r\n') partStart += 2;

    const headerEnd = buffer.indexOf(Buffer.from('\r\n\r\n'), partStart);
    if (headerEnd === -1) break;

    const headerText = buffer.slice(partStart, headerEnd).toString('utf8');
    const dataStart = headerEnd + 4;
    const nextBoundary = buffer.indexOf(boundary, dataStart);
    if (nextBoundary === -1) break;

    let dataEnd = nextBoundary;
    if (buffer.slice(dataEnd - 2, dataEnd).toString() === '\r\n') dataEnd -= 2;
    const data = buffer.slice(dataStart, dataEnd);

    const disposition = headerText.match(/content-disposition:\s*form-data;([^\r\n]+)/i);
    const name = disposition?.[1].match(/name="([^"]+)"/i)?.[1];
    const filename = disposition?.[1].match(/filename="([^"]*)"/i)?.[1];

    if (name) {
      if (filename) {
        files[name] = { filename, data };
      } else {
        fields[name] = data.toString('utf8');
      }
    }

    cursor = nextBoundary;
  }

  return { fields, files };
}

function numberField(fields, name, fallback, min, max) {
  const value = Number(fields[name]);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function runMeshGenerator(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: rootDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(stderr || stdout || `Generator exited with code ${code}`));
        return;
      }

      try {
        resolve(JSON.parse(stdout));
      } catch {
        resolve({ rawOutput: stdout });
      }
    });
  });
}

async function handleGenerate(req, res) {
  const chunks = [];
  let total = 0;
  const maxBytes = 80 * 1024 * 1024;

  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      sendJson(res, 413, { error: 'Upload too large. Keep both images under 80 MB total.' });
      return;
    }
    chunks.push(chunk);
  }

  const { fields, files } = parseMultipart(Buffer.concat(chunks), req.headers['content-type'] || '');
  if (!files.original?.data?.length || !files.depth?.data?.length) {
    sendJson(res, 400, { error: 'Please upload both original image and depth map.' });
    return;
  }

  const jobId = crypto.randomUUID();
  const jobDir = path.join(uploadRoot, jobId);
  fs.mkdirSync(jobDir, { recursive: true });

  const originalPath = path.join(jobDir, 'original.png');
  const depthPath = path.join(jobDir, 'depth.png');
  const outputPath = path.join(outputRoot, `${jobId}.glb`);
  fs.writeFileSync(originalPath, files.original.data);
  fs.writeFileSync(depthPath, files.depth.data);

  const step = Math.round(numberField(fields, 'step', 2, 1, 8));
  const smoothRadius = Math.round(numberField(fields, 'smoothRadius', 1, 0, 8));
  const depthScale = numberField(fields, 'depthScale', 0.5, -Infinity, Infinity);
  const maxTriangleDepthDelta = numberField(fields, 'maxTriangleDepthDelta', 0.35, 0, 1);
  const width = numberField(fields, 'width', 2, 0.1, 20);
  const invertDepth = fields.invertDepth === 'true';

  const generatorArgs = [
    path.join('scripts', 'depth-mesh-to-glb.mjs'),
    '--mode', 'simple',
    '--original', originalPath,
    '--depth', depthPath,
    '--output', outputPath,
    '--step', String(step),
    '--smoothRadius', String(smoothRadius),
    '--depthScale', String(depthScale),
    '--maxTriangleDepthDelta', String(maxTriangleDepthDelta),
    '--width', String(width),
  ];
  if (invertDepth) generatorArgs.push('--invertDepth', 'true');

  const result = await runMeshGenerator(generatorArgs);
  sendJson(res, 200, {
    ...result,
    id: jobId,
    downloadUrl: `/download/${jobId}.glb`,
  });
}

function handleDownload(req, res, pathname) {
  const filename = path.basename(decodeURIComponent(pathname.replace('/download/', '')));
  const filePath = safeResolve(outputRoot, filename);
  if (!filePath || !fs.existsSync(filePath)) {
    send(res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
    return;
  }

  res.writeHead(200, {
    'content-type': 'model/gltf-binary',
    'content-disposition': `attachment; filename="${filename}"`,
  });
  fs.createReadStream(filePath).pipe(res);
}

function serveStatic(req, res, pathname) {
  const relativePath = pathname === '/' ? 'index.html' : pathname.slice(1);
  const filePath = safeResolve(publicDir, relativePath);
  if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    send(res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
    return;
  }

  const ext = path.extname(filePath);
  res.writeHead(200, { 'content-type': mimeTypes[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === 'POST' && url.pathname === '/api/generate') {
      await handleGenerate(req, res);
      return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/download/')) {
      handleDownload(req, res, url.pathname);
      return;
    }
    if (req.method === 'GET') {
      serveStatic(req, res, url.pathname);
      return;
    }
    send(res, 405, 'Method not allowed', { 'content-type': 'text/plain; charset=utf-8' });
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  }
});

server.listen(port, () => {
  console.log(`Depth mesh web UI: http://localhost:${port}`);
});
