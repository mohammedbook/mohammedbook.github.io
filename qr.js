/* Minimal ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L, Versions 1-40).
 * Zero external dependencies; renders a crisp inline SVG with quiet zone.
 */
(() => {
  const ECC_CODEWORDS_PER_BLOCK_L = [
    -1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30,
    28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    30, 30, 30,
  ];
  const NUM_ECC_BLOCKS_L = [
    -1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9,
    10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
  ];

  function getBit(x, i) {
    return ((x >>> i) & 1) !== 0;
  }

  function getNumRawDataModules(ver) {
    let result = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const numAlign = Math.floor(ver / 7) + 2;
      result -= (25 * numAlign - 10) * numAlign - 55;
      if (ver >= 7) result -= 36;
    }
    return result;
  }

  function getNumDataCodewordsL(ver) {
    return (
      Math.floor(getNumRawDataModules(ver) / 8) -
      ECC_CODEWORDS_PER_BLOCK_L[ver] * NUM_ECC_BLOCKS_L[ver]
    );
  }

  function gfMul(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }

  function rsComputeDivisor(degree) {
    const result = new Uint8Array(degree);
    result[degree - 1] = 1;
    let root = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < result.length; j++) {
        result[j] = gfMul(result[j], root);
        if (j + 1 < result.length) result[j] ^= result[j + 1];
      }
      root = gfMul(root, 0x02);
    }
    return result;
  }

  function rsComputeRemainder(data, divisor) {
    const result = new Uint8Array(divisor.length);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ result[0];
      result.copyWithin(0, 1);
      result[result.length - 1] = 0;
      for (let j = 0; j < divisor.length; j++) {
        result[j] ^= gfMul(divisor[j], factor);
      }
    }
    return result;
  }

  function appendBits(val, len, bb) {
    for (let i = len - 1; i >= 0; i--) {
      bb.push((val >>> i) & 1);
    }
  }

  function encodeQr(text, maxVersion = 28) {
    const bytes = new TextEncoder().encode(String(text));
    let version = -1;
    for (let v = 1; v <= Math.min(40, maxVersion); v++) {
      const ccBits = v <= 9 ? 8 : 16;
      const dataBits = 4 + ccBits + bytes.length * 8;
      if (dataBits <= getNumDataCodewordsL(v) * 8) {
        version = v;
        break;
      }
    }
    if (version === -1) {
      throw new Error("QR_TOO_LARGE");
    }

    const dataCapacityBits = getNumDataCodewordsL(version) * 8;
    const bb = [];
    // Mode indicator: Byte (0100)
    appendBits(0b0100, 4, bb);
    // Character count indicator
    appendBits(bytes.length, version <= 9 ? 8 : 16, bb);
    // Payload bytes
    for (let i = 0; i < bytes.length; i++) {
      appendBits(bytes[i], 8, bb);
    }
    // Terminator (up to 4 zero bits)
    appendBits(0, Math.min(4, dataCapacityBits - bb.length), bb);
    // Pad to byte boundary
    appendBits(0, (8 - (bb.length % 8)) % 8, bb);
    // Pad bytes 0xEC, 0x11 alternating
    for (let padByte = 0xec; bb.length < dataCapacityBits; padByte ^= 0xec ^ 0x11) {
      appendBits(padByte, 8, bb);
    }

    const dataCodewords = new Uint8Array(bb.length / 8);
    for (let i = 0; i < bb.length; i++) {
      dataCodewords[i >>> 3] |= bb[i] << (7 - (i & 7));
    }

    // Add ECC and interleave blocks
    const numBlocks = NUM_ECC_BLOCKS_L[version];
    const blockEccLen = ECC_CODEWORDS_PER_BLOCK_L[version];
    const rawCodewords = Math.floor(getNumRawDataModules(version) / 8);
    const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
    const shortBlockLen = Math.floor(rawCodewords / numBlocks);

    const blocks = [];
    const rsDiv = rsComputeDivisor(blockEccLen);
    let offset = 0;
    for (let i = 0; i < numBlocks; i++) {
      const datLen = shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1);
      const dat = dataCodewords.subarray(offset, offset + datLen);
      offset += datLen;
      const ecc = rsComputeRemainder(dat, rsDiv);
      if (i < numShortBlocks) {
        const padded = new Uint8Array(datLen + 1 + blockEccLen);
        padded.set(dat, 0);
        padded.set(ecc, datLen + 1);
        blocks.push({ data: dat, ecc, full: padded });
      } else {
        const full = new Uint8Array(datLen + blockEccLen);
        full.set(dat, 0);
        full.set(ecc, datLen);
        blocks.push({ data: dat, ecc, full });
      }
    }

    const allCodewords = [];
    const maxDataLen = shortBlockLen - blockEccLen + 1;
    for (let i = 0; i < maxDataLen; i++) {
      for (let j = 0; j < blocks.length; j++) {
        if (i < blocks[j].data.length) allCodewords.push(blocks[j].data[i]);
      }
    }
    for (let i = 0; i < blockEccLen; i++) {
      for (let j = 0; j < blocks.length; j++) {
        allCodewords.push(blocks[j].ecc[i]);
      }
    }

    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    function setFunctionModule(x, y, isDark) {
      modules[y][x] = isDark ? 1 : 0;
      isFunc[y][x] = 1;
    }

    function drawFinderPattern(cx, cy) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || x >= size || y < 0 || y >= size) continue;
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFunctionModule(x, y, dist !== 2 && dist !== 4);
        }
      }
    }

    function drawAlignmentPattern(cx, cy) {
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunctionModule(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }

    function getAlignmentPositions(ver) {
      if (ver === 1) return [];
      const numAlign = Math.floor(ver / 7) + 2;
      const step =
        ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
      const res = [6];
      const tail = [];
      for (let pos = size - 7; res.length + tail.length < numAlign; pos -= step) {
        tail.push(pos);
      }
      tail.reverse();
      return res.concat(tail);
    }

    function drawFormatBits(mask) {
      // ECC Level L format bits = 01 (1)
      const data = (1 << 3) | mask;
      let rem = data;
      for (let i = 0; i < 10; i++) {
        rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      }
      const bits = ((data << 10) | rem) ^ 0x5412;

      for (let i = 0; i <= 5; i++) setFunctionModule(8, i, getBit(bits, i));
      setFunctionModule(8, 7, getBit(bits, 6));
      setFunctionModule(8, 8, getBit(bits, 7));
      setFunctionModule(7, 8, getBit(bits, 8));
      for (let i = 9; i < 15; i++) setFunctionModule(14 - i, 8, getBit(bits, i));

      for (let i = 0; i < 8; i++) setFunctionModule(size - 1 - i, 8, getBit(bits, i));
      for (let i = 8; i < 15; i++) setFunctionModule(8, size - 15 + i, getBit(bits, i));
      setFunctionModule(8, size - 8, true);
    }

    function drawVersion() {
      if (version < 7) return;
      let rem = version;
      for (let i = 0; i < 12; i++) {
        rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      }
      const bits = (version << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const color = getBit(bits, i);
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunctionModule(a, b, color);
        setFunctionModule(b, a, color);
      }
    }

    // Timing patterns
    for (let i = 0; i < size; i++) {
      setFunctionModule(6, i, i % 2 === 0);
      setFunctionModule(i, 6, i % 2 === 0);
    }
    // Finder patterns
    drawFinderPattern(3, 3);
    drawFinderPattern(size - 4, 3);
    drawFinderPattern(3, size - 4);
    // Alignment patterns
    const alignPos = getAlignmentPositions(version);
    for (let i = 0; i < alignPos.length; i++) {
      for (let j = 0; j < alignPos.length; j++) {
        if (
          !(
            (i === 0 && j === 0) ||
            (i === 0 && j === alignPos.length - 1) ||
            (i === alignPos.length - 1 && j === 0)
          )
        ) {
          drawAlignmentPattern(alignPos[i], alignPos[j]);
        }
      }
    }
    // Reserve format & version areas
    drawFormatBits(0);
    drawVersion();

    // Draw data codewords in zigzag order
    let bitIdx = 0;
    const totalBits = allCodewords.length * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!isFunc[y][x] && bitIdx < totalBits) {
            modules[y][x] = ((allCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1);
            bitIdx++;
          }
        }
      }
    }

    function applyMask(mask) {
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          if (isFunc[y][x]) continue;
          let invert = false;
          switch (mask) {
            case 0: invert = (x + y) % 2 === 0; break;
            case 1: invert = y % 2 === 0; break;
            case 2: invert = x % 3 === 0; break;
            case 3: invert = (x + y) % 3 === 0; break;
            case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
            case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
            case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
            case 7: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; break;
          }
          if (invert) modules[y][x] ^= 1;
        }
      }
    }

    function getPenaltyScore() {
      let score = 0;
      // Rule 1: runs of 5+ same color in rows and columns
      for (let y = 0; y < size; y++) {
        let runColor = modules[y][0];
        let runLen = 1;
        for (let x = 1; x < size; x++) {
          if (modules[y][x] === runColor) {
            runLen++;
          } else {
            if (runLen >= 5) score += 3 + (runLen - 5);
            runColor = modules[y][x];
            runLen = 1;
          }
        }
        if (runLen >= 5) score += 3 + (runLen - 5);
      }
      for (let x = 0; x < size; x++) {
        let runColor = modules[0][x];
        let runLen = 1;
        for (let y = 1; y < size; y++) {
          if (modules[y][x] === runColor) {
            runLen++;
          } else {
            if (runLen >= 5) score += 3 + (runLen - 5);
            runColor = modules[y][x];
            runLen = 1;
          }
        }
        if (runLen >= 5) score += 3 + (runLen - 5);
      }
      // Rule 2: 2x2 blocks
      for (let y = 0; y < size - 1; y++) {
        for (let x = 0; x < size - 1; x++) {
          const c = modules[y][x];
          if (
            c === modules[y][x + 1] &&
            c === modules[y + 1][x] &&
            c === modules[y + 1][x + 1]
          ) {
            score += 3;
          }
        }
      }
      // Rule 3: finder-like patterns in rows/cols
      const checkFinder = (arr) => {
        let hits = 0;
        for (let i = 0; i <= arr.length - 11; i++) {
          if (
            (arr[i] === 1 && arr[i + 1] === 0 && arr[i + 2] === 1 && arr[i + 3] === 1 &&
              arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
              arr[i + 7] === 0 && arr[i + 8] === 0 && arr[i + 9] === 0 && arr[i + 10] === 0) ||
            (arr[i] === 0 && arr[i + 1] === 0 && arr[i + 2] === 0 && arr[i + 3] === 0 &&
              arr[i + 4] === 1 && arr[i + 5] === 0 && arr[i + 6] === 1 &&
              arr[i + 7] === 1 && arr[i + 8] === 1 && arr[i + 9] === 0 && arr[i + 10] === 1)
          ) {
            hits++;
          }
        }
        return hits * 40;
      };
      for (let y = 0; y < size; y++) score += checkFinder(modules[y]);
      const col = new Uint8Array(size);
      for (let x = 0; x < size; x++) {
        for (let y = 0; y < size; y++) col[y] = modules[y][x];
        score += checkFinder(col);
      }
      // Rule 4: dark/light balance
      let dark = 0;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) dark += modules[y][x];
      }
      const total = size * size;
      const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
      score += Math.max(0, k) * 10;
      return score;
    }

    let bestMask = 0;
    let bestScore = Infinity;
    for (let m = 0; m < 8; m++) {
      applyMask(m);
      drawFormatBits(m);
      const s = getPenaltyScore();
      if (s < bestScore) {
        bestScore = s;
        bestMask = m;
      }
      applyMask(m);
    }
    applyMask(bestMask);
    drawFormatBits(bestMask);

    return { version, size, modules };
  }

  function toSvg(text, opts = {}) {
    const border = opts.border ?? 4;
    const maxVersion = opts.maxVersion ?? 28;
    const qr = encodeQr(text, maxVersion);
    const total = qr.size + border * 2;
    const parts = [];
    for (let y = 0; y < qr.size; y++) {
      const row = qr.modules[y];
      let x = 0;
      while (x < qr.size) {
        if (row[x]) {
          let run = 1;
          while (x + run < qr.size && row[x + run]) run++;
          parts.push(`M${x + border},${y + border}h${run}v1h-${run}z`);
          x += run;
        } else {
          x++;
        }
      }
    }
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="Sync QR code">` +
      `<rect width="100%" height="100%" fill="#ffffff"/>` +
      `<path d="${parts.join("")}" fill="#0f141c"/>` +
      `</svg>`;
    return { svg, version: qr.version, size: qr.size, modules: qr.modules };
  }

  window.Step1QR = { encodeQr, toSvg };
})();
