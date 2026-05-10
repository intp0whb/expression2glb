import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const DEFAULTS = {
  original: 'inputs/blended_head.png',
  depth: 'inputs/depth_map.png',
  canny: 'inputs/canny.png',
  mask: 'inputs/mask.png',
  output: 'outputs/depth_face.glb',
  mode: 'masked',
  width: 2,
  depthScale: 0.65,
  depthStrength: null,
  step: 2,
  maskThreshold: 0.5,
  edgeThreshold: 0.5,
  maxTriangleDepthDelta: 0.2,
  smoothRadius: 1,
  cutByCanny: false,
  invertDepth: false,
  flipY: true,
};

function parseArgs(argv) {
  const args = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next == null || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i++;
    }
  }

  for (const key of ['width', 'depthScale', 'step', 'maskThreshold', 'edgeThreshold', 'maxTriangleDepthDelta', 'smoothRadius']) {
    if (args[key] != null) args[key] = Number(args[key]);
  }
  if (args.depthStrength != null) args.depthScale = Number(args.depthStrength);
  args.step = Math.max(1, Math.round(args.step));
  args.smoothRadius = Math.max(0, Math.round(args.smoothRadius));
  args.cutByCanny = args.cutByCanny === true || args.cutByCanny === 'true';
  args.invertDepth = args.invertDepth === true || args.invertDepth === 'true';
  args.flipY = !(args.flipY === false || args.flipY === 'false');
  return args;
}

function trimPngToIend(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length < signature.length || !buffer.subarray(0, signature.length).equals(signature)) {
    return buffer;
  }

  let offset = signature.length;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > buffer.length) return buffer;
    if (type === 'IEND') return buffer.subarray(0, chunkEnd);
    offset = chunkEnd;
  }

  return buffer;
}

async function readPngFile(filePath) {
  const inputBytes = trimPngToIend(fs.readFileSync(filePath));
  return decodeImageBytes(inputBytes);
}

async function decodeImageBytes(inputBytes) {
  const decoded = await sharp(inputBytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const metadata = decoded.info;
  const encoded = await sharp(decoded.data, {
    raw: {
      width: metadata.width,
      height: metadata.height,
      channels: 4,
    },
  }).png().toBuffer();

  return {
    bytes: encoded,
    image: {
      width: metadata.width,
      height: metadata.height,
      data: decoded.data,
    },
  };
}

async function loadPng(filePath) {
  return (await readPngFile(filePath)).image;
}

async function resizeImageTo(image, width, height, kernel = 'lanczos3') {
  if (image.width === width && image.height === height) return image;

  const resized = await sharp(image.data, {
    raw: {
      width: image.width,
      height: image.height,
      channels: 4,
    },
  })
    .resize(width, height, { fit: 'fill', kernel })
    .raw()
    .toBuffer({ resolveWithObject: true });

  return {
    width: resized.info.width,
    height: resized.info.height,
    data: resized.data,
  };
}

function sameSize(...images) {
  const { width, height } = images[0];
  for (const image of images) {
    if (image.width !== width || image.height !== height) {
      throw new Error(`All input images must have the same size. Expected ${width}x${height}, got ${image.width}x${image.height}.`);
    }
  }
}

function imageY(image, y, flipY) {
  return flipY ? image.height - 1 - y : y;
}

function offset(image, x, y, flipY) {
  const ix = Math.max(0, Math.min(image.width - 1, x));
  const iy = Math.max(0, Math.min(image.height - 1, imageY(image, y, flipY)));
  return (iy * image.width + ix) * 4;
}

function gray(image, x, y, flipY) {
  const i = offset(image, x, y, flipY);
  return (image.data[i] + image.data[i + 1] + image.data[i + 2]) / 765;
}

function maskValue(image, x, y, flipY) {
  const i = offset(image, x, y, flipY);
  return Math.max(image.data[i], image.data[i + 1], image.data[i + 2], image.data[i + 3]) / 255;
}

function rgba(image, x, y, flipY) {
  const i = offset(image, x, y, flipY);
  return [
    image.data[i] / 255,
    image.data[i + 1] / 255,
    image.data[i + 2] / 255,
    image.data[i + 3] / 255,
  ];
}

function inMask(mask, x, y, args) {
  if (!mask) return true;
  return maskValue(mask, x, y, args.flipY) >= args.maskThreshold;
}

function edgeValue(canny, x, y, args) {
  if (!canny) return 0;
  return gray(canny, x, y, args.flipY) >= args.edgeThreshold ? 1 : 0;
}

function smoothedDepth(depth, mask, x, y, args) {
  if (args.smoothRadius === 0) return gray(depth, x, y, args.flipY);

  let total = 0;
  let count = 0;
  for (let dy = -args.smoothRadius; dy <= args.smoothRadius; dy++) {
    for (let dx = -args.smoothRadius; dx <= args.smoothRadius; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= depth.width || ny < 0 || ny >= depth.height) continue;
      if (mask && !inMask(mask, nx, ny, args)) continue;
      total += gray(depth, nx, ny, args.flipY);
      count++;
    }
  }
  return count > 0 ? total / count : gray(depth, x, y, args.flipY);
}

function depthStats(depth, mask, args) {
  let min = Infinity;
  let max = -Infinity;
  for (let y = 0; y < depth.height; y += args.step) {
    for (let x = 0; x < depth.width; x += args.step) {
      if (mask && !inMask(mask, x, y, args)) continue;
      const value = smoothedDepth(depth, mask, x, y, args);
      if (value <= 0) continue;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return { min: 0, max: 1 };
  return { min, max };
}

function normalizedDepth(raw, stats, args) {
  let value = (raw - stats.min) / (stats.max - stats.min);
  value = Math.max(0, Math.min(1, value));
  if (args.invertDepth) value = 1 - value;
  return value;
}

function isMaskBoundary(mask, x, y, args) {
  if (!mask) {
    const s = args.step;
    return x - s < 0 || x + s >= args.imageWidth || y - s < 0 || y + s >= args.imageHeight;
  }
  if (!inMask(mask, x, y, args)) return false;
  const s = args.step;
  return (
    x - s < 0 || x + s >= mask.width || y - s < 0 || y + s >= mask.height ||
    !inMask(mask, x - s, y, args) ||
    !inMask(mask, x + s, y, args) ||
    !inMask(mask, x, y - s, args) ||
    !inMask(mask, x, y + s, args)
  );
}

function makeGridGeometry(original, depth, canny, mask, args) {
  args.imageWidth = original.width;
  args.imageHeight = original.height;
  const stats = depthStats(depth, mask, args);
  const aspect = original.height / original.width;
  const worldWidth = args.width;
  const worldHeight = worldWidth * aspect;
  const vertices = [];
  const normals = [];
  const colors = [];
  const uvs = [];
  const depthValues = [];
  const edgeValues = [];
  const map = new Map();

  for (let y = 0; y < original.height; y += args.step) {
    for (let x = 0; x < original.width; x += args.step) {
      if (!inMask(mask, x, y, args)) continue;

      const rawDepth = smoothedDepth(depth, mask, x, y, args);
      let d = normalizedDepth(rawDepth, stats, args);
      if (isMaskBoundary(mask, x, y, args)) d = 0;

      const vx = (x / (original.width - 1) - 0.5) * worldWidth;
      const vy = (y / (original.height - 1) - 0.5) * worldHeight;
      const vz = d * args.depthScale;
      const color = rgba(original, x, y, args.flipY);

      map.set(`${x},${y}`, vertices.length / 3);
      vertices.push(vx, vy, vz);
      normals.push(0, 0, 1);
      colors.push(color[0], color[1], color[2]);
      uvs.push(x / (original.width - 1), args.flipY ? 1 - y / (original.height - 1) : y / (original.height - 1));
      depthValues.push(d);
      edgeValues.push(edgeValue(canny, x, y, args));
    }
  }

  const indices = [];
  for (let y = 0; y + args.step < original.height; y += args.step) {
    for (let x = 0; x + args.step < original.width; x += args.step) {
      const a = map.get(`${x},${y}`);
      const b = map.get(`${x + args.step},${y}`);
      const c = map.get(`${x},${y + args.step}`);
      const d = map.get(`${x + args.step},${y + args.step}`);
      if (a == null || b == null || c == null || d == null) continue;

      const localDepths = [depthValues[a], depthValues[b], depthValues[c], depthValues[d]];
      const delta = Math.max(...localDepths) - Math.min(...localDepths);
      const crossesDetectedEdge = args.cutByCanny && edgeValues[a] + edgeValues[b] + edgeValues[c] + edgeValues[d] > 0;
      if (delta > args.maxTriangleDepthDelta || crossesDetectedEdge) continue;

      indices.push(a, c, b, b, c, d);
    }
  }

  recalculateNormals(vertices, indices, normals);
  return { vertices, normals, colors, uvs, indices, stats };
}

function recalculateNormals(vertices, indices, normals) {
  normals.fill(0);
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i] * 3;
    const ib = indices[i + 1] * 3;
    const ic = indices[i + 2] * 3;

    const ax = vertices[ia], ay = vertices[ia + 1], az = vertices[ia + 2];
    const bx = vertices[ib], by = vertices[ib + 1], bz = vertices[ib + 2];
    const cx = vertices[ic], cy = vertices[ic + 1], cz = vertices[ic + 2];

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;

    normals[ia] += nx; normals[ia + 1] += ny; normals[ia + 2] += nz;
    normals[ib] += nx; normals[ib + 1] += ny; normals[ib + 2] += nz;
    normals[ic] += nx; normals[ic + 1] += ny; normals[ic + 2] += nz;
  }

  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i], y = normals[i + 1], z = normals[i + 2];
    const len = Math.hypot(x, y, z) || 1;
    normals[i] = x / len;
    normals[i + 1] = y / len;
    normals[i + 2] = z / len;
  }
}

function minMax(values, itemSize) {
  const min = Array(itemSize).fill(Infinity);
  const max = Array(itemSize).fill(-Infinity);
  for (let i = 0; i < values.length; i += itemSize) {
    for (let j = 0; j < itemSize; j++) {
      min[j] = Math.min(min[j], values[i + j]);
      max[j] = Math.max(max[j], values[i + j]);
    }
  }
  return { min, max };
}

function pad4(n) {
  return (4 - (n % 4)) % 4;
}

function addAccessor(gltf, bufferView, componentType, count, type, bounds) {
  const accessor = { bufferView, componentType, count, type };
  if (bounds) {
    accessor.min = bounds.min;
    accessor.max = bounds.max;
  }
  gltf.accessors.push(accessor);
  return gltf.accessors.length - 1;
}

function exportGlb(mesh, originalPngBytes, output) {
  const indexType = mesh.vertices.length / 3 > 65535 ? Uint32Array : Uint16Array;
  const indexComponentType = indexType === Uint32Array ? 5125 : 5123;
  const buffers = [];
  const gltf = {
    asset: { version: '2.0', generator: 'depth-mesh-to-glb' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: {}, indices: 0, material: 0, mode: 4 }] }],
    materials: [{
      name: 'FaceTexture',
      pbrMetallicRoughness: {
        baseColorTexture: { index: 0 },
        metallicFactor: 0,
        roughnessFactor: 1,
      },
      doubleSided: true,
    }],
    textures: [{ source: 0 }],
    images: [{ mimeType: 'image/png', bufferView: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9729, wrapS: 33071, wrapT: 33071 }],
    buffers: [{ byteLength: 0 }],
    bufferViews: [],
    accessors: [],
  };

  function push(bytes, target) {
    const byteOffset = buffers.reduce((sum, b) => sum + b.length, 0);
    const padding = Buffer.alloc(pad4(bytes.length));
    buffers.push(bytes, padding);
    const view = { buffer: 0, byteOffset, byteLength: bytes.length };
    if (target) view.target = target;
    gltf.bufferViews.push(view);
    return gltf.bufferViews.length - 1;
  }

  const imageView = push(Buffer.from(originalPngBytes));
  gltf.images[0].bufferView = imageView;

  const indexArray = new indexType(mesh.indices);
  const posArray = new Float32Array(mesh.vertices);
  const normalArray = new Float32Array(mesh.normals);
  const colorArray = new Float32Array(mesh.colors);
  const uvArray = new Float32Array(mesh.uvs);

  const indexView = push(Buffer.from(indexArray.buffer), 34963);
  const posView = push(Buffer.from(posArray.buffer), 34962);
  const normalView = push(Buffer.from(normalArray.buffer), 34962);
  const colorView = push(Buffer.from(colorArray.buffer), 34962);
  const uvView = push(Buffer.from(uvArray.buffer), 34962);

  const indexAccessor = addAccessor(gltf, indexView, indexComponentType, indexArray.length, 'SCALAR');
  const positionAccessor = addAccessor(gltf, posView, 5126, posArray.length / 3, 'VEC3', minMax(posArray, 3));
  const normalAccessor = addAccessor(gltf, normalView, 5126, normalArray.length / 3, 'VEC3');
  const colorAccessor = addAccessor(gltf, colorView, 5126, colorArray.length / 3, 'VEC3');
  const uvAccessor = addAccessor(gltf, uvView, 5126, uvArray.length / 2, 'VEC2', minMax(uvArray, 2));

  gltf.meshes[0].primitives[0].indices = indexAccessor;
  gltf.meshes[0].primitives[0].attributes.POSITION = positionAccessor;
  gltf.meshes[0].primitives[0].attributes.NORMAL = normalAccessor;
  gltf.meshes[0].primitives[0].attributes.COLOR_0 = colorAccessor;
  gltf.meshes[0].primitives[0].attributes.TEXCOORD_0 = uvAccessor;

  const bin = Buffer.concat(buffers);
  gltf.buffers[0].byteLength = bin.length;

  const json = Buffer.from(JSON.stringify(gltf));
  const jsonPad = Buffer.alloc(pad4(json.length), 0x20);
  const binPad = Buffer.alloc(pad4(bin.length));
  const total = 12 + 8 + json.length + jsonPad.length + 8 + bin.length + binPad.length;

  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);

  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(json.length + jsonPad.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);

  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(bin.length + binPad.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);

  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, Buffer.concat([header, jsonHeader, json, jsonPad, binHeader, bin, binPad]));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const originalFile = await readPngFile(args.original);
  const originalBytes = originalFile.bytes;
  const original = originalFile.image;
  let depth = await loadPng(args.depth);
  const originalDepthSize = `${depth.width}x${depth.height}`;
  depth = await resizeImageTo(depth, original.width, original.height, 'lanczos3');
  let canny = null;
  let mask = null;

  if (args.mode === 'simple') {
    sameSize(original, depth);
  } else if (args.mode === 'masked') {
    canny = await loadPng(args.canny);
    mask = await loadPng(args.mask);
    sameSize(original, depth, canny, mask);
  } else {
    throw new Error(`Unknown mode "${args.mode}". Use "masked" or "simple".`);
  }

  const mesh = makeGridGeometry(original, depth, canny, mask, args);
  if (mesh.indices.length === 0) {
    throw new Error('No triangles were generated. Try lowering --maskThreshold, increasing --maxTriangleDepthDelta, or using --step 1.');
  }
  exportGlb(mesh, originalBytes, args.output);

  console.log(JSON.stringify({
    output: path.resolve(args.output),
    vertices: mesh.vertices.length / 3,
    triangles: mesh.indices.length / 3,
    depthMin: mesh.stats.min,
    depthMax: mesh.stats.max,
    step: args.step,
    width: args.width,
    depthScale: args.depthScale,
    mode: args.mode,
    depthResized: originalDepthSize !== `${depth.width}x${depth.height}`,
    depthSourceSize: originalDepthSize,
    depthOutputSize: `${depth.width}x${depth.height}`,
  }, null, 2));
}

await main();
