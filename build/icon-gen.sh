#!/usr/bin/env bash
# Regenerate the packaged icons from the titlebar artwork with librsvg2-bin and Node.
set -euo pipefail
cd "$(dirname "$0")"

mkdir -p icons
for size in 16 24 32 48 64 128 256 512 1024; do
    rsvg-convert -w "$size" -h "$size" icon.svg -o "icons/${size}x${size}.png"
done
cp icons/1024x1024.png icon.png

# ICO accepts PNG frames directly. Reuse the native-size renders to keep small
# strokes crisp and avoid a second rasterizer or a resampling step.
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from "node:fs";

const sizes = [16, 24, 32, 48, 64, 128, 256];
const frames = sizes.map(size => readFileSync(`icons/${size}x${size}.png`));
const directory = Buffer.alloc(6 + 16 * sizes.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(sizes.length, 4);
let offset = directory.length;
frames.forEach((frame, i) => {
    const entry = 6 + 16 * i;
    // A zero dimension denotes 256 pixels in the ICO directory.
    directory[entry] = directory[entry + 1] = sizes[i] % 256;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(frame.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += frame.length;
});
writeFileSync("icon.ico", Buffer.concat([directory, ...frames]));

// ICNS accepts PNG payloads directly for all modern standard and Retina slots.
const icnsSlots = [
    ["icp4", 16],
    ["icp5", 32],
    ["icp6", 64],
    ["ic07", 128],
    ["ic08", 256],
    ["ic09", 512],
    ["ic10", 1024],
    ["ic11", 32],
    ["ic12", 64],
    ["ic13", 256],
    ["ic14", 512],
];
const chunks = icnsSlots.map(([type, size]) => {
    const png = readFileSync(`icons/${size}x${size}.png`);
    const header = Buffer.alloc(8);
    header.write(type, 0, 4, "ascii");
    header.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([header, png]);
});
const total = 8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0);
const icnsHeader = Buffer.alloc(8);
icnsHeader.write("icns", 0, 4, "ascii");
icnsHeader.writeUInt32BE(total, 4);
writeFileSync("icon.icns", Buffer.concat([icnsHeader, ...chunks]));
JS
