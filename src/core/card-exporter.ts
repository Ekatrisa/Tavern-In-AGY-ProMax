import zlib from 'node:zlib';
import type { CharacterCard, Lorebook } from './types.js';
import { nativeWorldInfo } from './world-info.js';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

// Standard IEEE 802.3 CRC-32 lookup table for valid PNG chunks
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * Generates a clean 128x128 dark-amber fallback PNG buffer when a card does not have a PNG avatar.
 */
function createFallbackCardPng(width = 128, height = 128): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rawRows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    row[0] = 0; // filter None
    const t = y / Math.max(1, height - 1);
    const r = Math.round(32 + t * 28);
    const g = Math.round(28 + t * 22);
    const b = Math.round(24 + t * 14);
    for (let x = 0; x < width; x++) {
      const off = 1 + x * 3;
      const border = x < 3 || y < 3 || x >= width - 3 || y >= height - 3;
      row[off] = border ? 184 : r;
      row[off + 1] = border ? 163 : g;
      row[off + 2] = border ? 131 : b;
    }
    rawRows.push(row);
  }
  const idat = zlib.deflateSync(Buffer.concat(rawRows));
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', idat),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function serializeEmbeddedBookForV2(book: Lorebook): Record<string, unknown> {
  const native = nativeWorldInfo(book);
  return {
    name: book.name,
    description: book.description ?? '',
    scan_depth: book.scanDepth,
    token_budget: book.tokenBudget,
    recursive_scanning: book.recursiveScanning,
    extensions: {},
    entries: Object.values(native.entries),
  };
}

/**
 * Serializes a CharacterCard into standard SillyTavern Character Card V2 JSON (`chara_card_v2`).
 */
export function toCharacterCardV2Json(card: CharacterCard): Record<string, unknown> {
  const extensions: Record<string, unknown> = { ...(card.customExtensions ?? {}) };
  if (card.regexScripts && card.regexScripts.length > 0) {
    extensions.regex_scripts = card.regexScripts.map((r) => ({
      ...(r.id ? { id: r.id } : {}),
      scriptName: r.scriptName,
      findRegex: r.findRegex,
      replaceString: r.replaceString,
      trimStrings: r.trimStrings ?? [],
      placement: r.placement,
      disabled: Boolean(r.disabled),
      markdownOnly: Boolean(r.markdownOnly),
      promptOnly: Boolean(r.promptOnly),
      runOnEdit: Boolean(r.runOnEdit),
      substituteRegex: r.substituteRegex ?? 0,
      minDepth: r.minDepth ?? null,
      maxDepth: r.maxDepth ?? null,
    }));
  }
  if (card.tavernHelperScripts && card.tavernHelperScripts.length > 0) {
    extensions.tavern_helper = { scripts: card.tavernHelperScripts };
  }

  const data: Record<string, unknown> = {
    name: card.name,
    description: card.description,
    personality: card.personality,
    scenario: card.scenario,
    first_mes: card.firstMessage,
    mes_example: card.messageExample ?? '',
    creator_notes: card.creatorNotes ?? '',
    system_prompt: card.systemPrompt ?? '',
    post_history_instructions: card.postHistoryInstructions ?? '',
    alternate_greetings: card.alternateGreetings ?? [],
    tags: card.tags ?? [],
    creator: card.creator ?? '',
    character_version: card.characterVersion ?? '',
    extensions,
    ...(card.embeddedLorebook ? { character_book: serializeEmbeddedBookForV2(card.embeddedLorebook) } : {}),
  };

  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    name: card.name,
    description: card.description,
    personality: card.personality,
    scenario: card.scenario,
    first_mes: card.firstMessage,
    mes_example: card.messageExample ?? '',
    creatorcomment: card.creatorNotes ?? '',
    tags: card.tags ?? [],
    data,
  };
}

/**
 * Extracts raw PNG buffer from a data URL if it is a valid PNG, otherwise returns null.
 */
function extractPngBufferFromDataUrl(dataUrl?: string): Buffer | null {
  if (!dataUrl || !/^data:image\/png;base64,/i.test(dataUrl)) return null;
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1).trim();
  if (!b64) return null;
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  return buf;
}

/**
 * Embeds Character Card V2 JSON into a PNG `tEXt` (`chara`) chunk (replacing any previous `chara`/`ccv3` chunk),
 * producing a standard SillyTavern V2 Character Card PNG.
 */
export function embedCardV2IntoPng(card: CharacterCard, overridePng?: Buffer): Buffer {
  const basePng = overridePng ?? extractPngBufferFromDataUrl(card.avatarDataUrl) ?? createFallbackCardPng();
  const v2Json = JSON.stringify(toCharacterCardV2Json(card));
  const charaB64 = Buffer.from(v2Json, 'utf8').toString('base64');
  const charaChunk = makePngChunk('tEXt', Buffer.concat([Buffer.from('chara\0', 'latin1'), Buffer.from(charaB64, 'latin1')]));

  const outChunks: Buffer[] = [PNG_SIGNATURE];
  let offset = 8;
  let inserted = false;

  while (offset + 12 <= basePng.length) {
    const length = basePng.readUInt32BE(offset);
    const type = basePng.subarray(offset + 4, offset + 8).toString('ascii');
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > basePng.length) break;

    // Strip any stale `chara` or `ccv3` metadata chunk before embedding fresh V2 payload
    if (type === 'tEXt' || type === 'iTXt') {
      const dataSlice = basePng.subarray(offset + 8, offset + 8 + length);
      const nul = dataSlice.indexOf(0);
      const keyword = nul >= 0 ? dataSlice.subarray(0, nul).toString('latin1').toLowerCase() : '';
      if (keyword === 'chara' || keyword === 'ccv3') {
        offset = chunkEnd;
        continue;
      }
    }

    if (type === 'IEND' && !inserted) {
      outChunks.push(charaChunk);
      inserted = true;
    }
    outChunks.push(basePng.subarray(offset, chunkEnd));
    offset = chunkEnd;
    if (type === 'IEND') break;
  }

  if (!inserted) {
    outChunks.push(charaChunk);
    outChunks.push(makePngChunk('IEND', Buffer.alloc(0)));
  }

  return Buffer.concat(outChunks);
}
