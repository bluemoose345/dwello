import { describe, expect, it } from "vitest";
import { alignmentPositions, encodeQr, formatBits, gfMultiply, maskApplies, rawDataModules, rsRemainder, versionBits, type QrCode } from "@/server/qr/encode";

/** Level M, byte mode: data codewords per version (ISO/IEC 18004 table 7). */
const DATA_CODEWORDS_M = [0, 16, 28, 44, 64, 86, 108, 124, 154, 182, 216];
const BLOCKS_M = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const ALIGNMENT = [[], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

/** A separate reader for a clean matrix: format, unmask, zigzag, de-interleave, check Reed-Solomon, parse. */
function read(code: QrCode): string {
  const { size, modules } = code;
  const version = (size - 17) / 4;
  const dark = (x: number, y: number) => modules[y]![x]!;

  // Format bits (first copy) must be a valid level M word and agree with the second copy.
  let first = 0;
  const firstPositions: [number, number][] = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  firstPositions.forEach(([x, y], i) => (first |= (dark(x, y) ? 1 : 0) << i));
  let second = 0;
  for (let i = 0; i < 8; i++) second |= (dark(size - 1 - i, 8) ? 1 : 0) << i;
  for (let i = 8; i < 15; i++) second |= (dark(8, size - 15 + i) ? 1 : 0) << i;
  expect(second).toBe(first);
  const mask = [0, 1, 2, 3, 4, 5, 6, 7].find((m) => formatBits(m) === first);
  expect(mask).toBeDefined();
  expect(dark(8, size - 8)).toBe(true);

  // Function pattern areas, worked out independently of the encoder.
  const align = ALIGNMENT[version]!;
  const reserved = (x: number, y: number) => {
    if (x <= 8 && y <= 8) return true;
    if (x >= size - 8 && y <= 8) return true;
    if (x <= 8 && y >= size - 8) return true;
    if (x === 6 || y === 6) return true;
    if (version >= 7 && ((x >= size - 11 && x < size - 8 && y < 6) || (y >= size - 11 && y < size - 8 && x < 6))) return true;
    return align.some((ax, i) =>
      align.some((ay, j) => {
        const corner = (i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0);
        return !corner && Math.abs(x - ax) <= 2 && Math.abs(y - ay) <= 2;
      }),
    );
  };

  // Timing patterns and finder centres.
  for (let i = 8; i < size - 8; i++) {
    expect(dark(i, 6)).toBe(i % 2 === 0);
    expect(dark(6, i)).toBe(i % 2 === 0);
  }
  for (const [x, y] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    expect(dark(x, y) && dark(x - 3, y - 3) && !dark(x - 2, y - 2)).toBe(true);
  }

  // Zigzag read, unmasked.
  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1;
    for (let step = 0; step < size; step++) {
      const y = upward ? size - 1 - step : step;
      for (const x of [right, right - 1]) {
        if (reserved(x, y)) continue;
        bits.push((dark(x, y) !== maskApplies(mask!, x, y)) ? 1 : 0);
      }
    }
    upward = !upward;
  }
  const total = Math.floor(rawDataModules(version) / 8);
  expect(bits.length).toBe(rawDataModules(version));
  const codewords: number[] = [];
  for (let i = 0; i < total; i++) codewords.push(bits.slice(i * 8, i * 8 + 8).reduce((byte, b) => (byte << 1) | b, 0));

  // De-interleave and check every block's Reed-Solomon syndromes are zero.
  const blocks = BLOCKS_M[version]!;
  const dataTotal = DATA_CODEWORDS_M[version]!;
  const eccPerBlock = (total - dataTotal) / blocks;
  const shortBlocks = blocks - (dataTotal % blocks);
  const shortData = Math.floor(dataTotal / blocks);
  const dataBlocks: number[][] = Array.from({ length: blocks }, (_, i) => new Array(shortData + (i < shortBlocks ? 0 : 1)));
  let k = 0;
  for (let i = 0; i <= shortData; i++) {
    for (let j = 0; j < blocks; j++) if (i < dataBlocks[j]!.length) dataBlocks[j]![i] = codewords[k++]!;
  }
  const eccBlocks: number[][] = Array.from({ length: blocks }, () => []);
  for (let i = 0; i < eccPerBlock; i++) for (let j = 0; j < blocks; j++) eccBlocks[j]!.push(codewords[k++]!);
  dataBlocks.forEach((block, j) => {
    const word = [...block, ...eccBlocks[j]!];
    let alpha = 1;
    for (let i = 0; i < eccPerBlock; i++) {
      const syndrome = word.reduce((sum, c) => gfMultiply(sum, alpha) ^ c, 0);
      expect(syndrome).toBe(0);
      alpha = gfMultiply(alpha, 2);
    }
  });

  // Byte mode segment.
  const data = dataBlocks.flat();
  const stream = data.flatMap((byte) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (byte >>> i) & 1));
  const take = (n: number) => stream.splice(0, n).reduce((value, b) => (value << 1) | b, 0);
  expect(take(4)).toBe(0b0100);
  const length = take(version <= 9 ? 8 : 16);
  const bytes = Array.from({ length }, () => take(8));
  return new TextDecoder().decode(new Uint8Array(bytes));
}

describe("qr encoder", () => {
  it("matches published Reed-Solomon, format and version values", () => {
    expect(rsRemainder([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236], 13)).toEqual([168, 72, 22, 82, 217, 54, 156, 0, 46, 15, 180, 122, 16]);
    const formats = ["101010000010010", "101000100100101", "101111001111100", "101101101001011", "100010111111001", "100000011001110", "100111110010111", "100101010100000"];
    formats.forEach((value, mask) => expect(formatBits(mask)).toBe(parseInt(value, 2)));
    expect([7, 8, 9, 10].map(versionBits)).toEqual([0x07c94, 0x085bc, 0x09a99, 0x0a4d3]);
    for (let version = 1; version <= 10; version++) expect(alignmentPositions(version)).toEqual(ALIGNMENT[version]);
  });

  it("round-trips texts of every version it supports", () => {
    const base = "https://dwello-lyart.vercel.app/o/erie-managing/qr/4f1c2b9e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
    const lengths = [1, 14, 15, 26, 42, 62, 84, 87, 106, 122, 152, 180, 213];
    const seen = new Set<number>();
    for (const length of lengths) {
      const text = base.repeat(3).slice(0, length);
      const code = encodeQr(text);
      seen.add(code.version);
      expect(code.size).toBe(code.version * 4 + 17);
      expect(read(code)).toBe(text);
    }
    expect([...seen].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(encodeQr(base).version).toBe(6);
    expect(read(encodeQr("Façade ✓"))).toBe("Façade ✓");
    expect(() => encodeQr("x".repeat(214))).toThrow();
  });
});
