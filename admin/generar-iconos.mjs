// Genera icon-192.png e icon-512.png (sin dependencias): node admin/generar-iconos.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const crcTabla = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTabla[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const trozo = (tipo, datos) => {
  const t = Buffer.concat([Buffer.from(tipo), datos]);
  const l = Buffer.alloc(4); l.writeUInt32BE(datos.length);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(t));
  return Buffer.concat([l, t, c]);
};

function png(n) {
  const fila = 1 + n * 3, raw = Buffer.alloc(fila * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const u = x / n - 0.5, v = y / n - 0.5;
    const marco = Math.max(Math.abs(u), Math.abs(v)) < 0.3 && Math.max(Math.abs(u), Math.abs(v)) > 0.22; // pantalla (marco)
    const punto = Math.hypot(u, v) < 0.1;                                                                  // «turno» al centro
    const pie = Math.abs(u) < 0.12 && v > 0.3 && v < 0.36;                                                 // base
    const blanco = marco || punto || pie;
    const o = y * fila + 1 + x * 3; raw[y * fila] = 0;
    [raw[o], raw[o + 1], raw[o + 2]] = blanco ? [255, 255, 255] : [29, 78, 216];
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(n, 0); ihdr.writeUInt32BE(n, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), trozo('IHDR', ihdr), trozo('IDAT', deflateSync(raw)), trozo('IEND', Buffer.alloc(0))]);
}

const dir = new URL('.', import.meta.url);
for (const n of [192, 512]) writeFileSync(new URL(`icon-${n}.png`, dir), png(n));
console.log('Iconos generados');
