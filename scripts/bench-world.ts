// Chunk generation timing: `npm run bench:world` (run it on the Pi too).
// Walks a ring outwards from the origin the way players would make chunks,
// so region plans and roads are built cold as new regions are entered.
import { generateChunk } from '../src/world/generate.ts';

const seed = Number(process.argv[2] ?? 20261206);
const radius = Number(process.argv[3] ?? 20);
const times: number[] = [];
const started = performance.now();
for (let r = 0; r <= radius; r++) {
  for (let cy = -r; cy <= r; cy++) {
    for (let cx = -r; cx <= r; cx++) {
      if (Math.max(Math.abs(cx), Math.abs(cy)) !== r) continue;
      const t0 = performance.now();
      generateChunk(seed, cx, cy);
      times.push(performance.now() - t0);
    }
  }
}
times.sort((a, b) => a - b);
const pct = (p: number): string => times[Math.min(times.length - 1, Math.floor(times.length * p))].toFixed(2);
const mean = times.reduce((a, b) => a + b, 0) / times.length;
console.log(`${times.length} chunks in ${((performance.now() - started) / 1000).toFixed(2)} s`);
console.log(`per chunk: mean ${mean.toFixed(2)} ms, median ${pct(0.5)} ms, p95 ${pct(0.95)} ms, max ${times[times.length - 1].toFixed(2)} ms`);
