import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const outDir = process.argv[2] ?? 'inputs-fixture';
fs.mkdirSync(outDir, { recursive: true });

function writePng(name, paint) {
  const png = new PNG({ width: 8, height: 8 });
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const index = (y * png.width + x) * 4;
      const [r, g, b, a = 255] = paint(x, y);
      png.data[index] = r;
      png.data[index + 1] = g;
      png.data[index + 2] = b;
      png.data[index + 3] = a;
    }
  }
  fs.writeFileSync(path.join(outDir, name), PNG.sync.write(png));
}

writePng('blended_head.png', (x, y) => [80 + x * 18, 70 + y * 16, 180 - x * 8]);
writePng('depth_map.png', (x, y) => {
  const value = Math.round(60 + x * 12 + y * 10);
  return [value, value, value];
});
writePng('canny.png', (x, y) => {
  const edge = x === 3 || y === 4;
  return edge ? [255, 255, 255] : [0, 0, 0];
});
writePng('mask.png', (x, y) => {
  const inside = x >= 1 && x <= 6 && y >= 1 && y <= 6;
  return inside ? [255, 255, 255] : [0, 0, 0];
});
