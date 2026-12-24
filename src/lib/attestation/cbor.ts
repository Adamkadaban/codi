export type CborValue =
  number | string | boolean | null | Buffer | CborValue[] | Map<CborValue, CborValue>;

const MAX_DEPTH = 16;

/** Decodes the definite-length CBOR subset used by COSE_Sign1 (RFC 8949). */
export function decodeCbor(data: Buffer): CborValue {
  let offset = 0;

  const take = (length: number): Buffer => {
    if (offset + length > data.length) throw new RangeError("Truncated CBOR");
    offset += length;
    return data.subarray(offset - length, offset);
  };

  const readArgument = (info: number): number => {
    if (info < 24) return info;
    if (info === 24) return take(1).readUInt8();
    if (info === 25) return take(2).readUInt16BE();
    if (info === 26) return take(4).readUInt32BE();
    if (info === 27) {
      const value = take(8).readBigUInt64BE();
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("CBOR integer too large");
      return Number(value);
    }
    throw new RangeError("Indefinite-length CBOR is not supported");
  };

  const readSimple = (info: number): boolean | null => {
    if (info === 20) return false;
    if (info === 21) return true;
    if (info === 22) return null;
    throw new RangeError(`Unsupported CBOR simple value ${info}`);
  };

  const read = (depth: number): CborValue => {
    if (depth > MAX_DEPTH) throw new RangeError("CBOR nested too deeply");
    const initial = take(1).readUInt8();
    const major = initial >> 5;
    const info = initial & 0x1f;
    if (major === 7) return readSimple(info);

    const argument = readArgument(info);
    switch (major) {
      case 0:
        return argument;
      case 1:
        return -1 - argument;
      case 2:
        return Buffer.from(take(argument));
      case 3:
        return take(argument).toString("utf8");
      case 4:
        return readItems(argument, depth);
      case 5:
        return readMap(argument, depth);
      default:
        return read(depth + 1);
    }
  };

  const readItems = (count: number, depth: number): CborValue[] => {
    const items: CborValue[] = [];
    for (let i = 0; i < count; i++) items.push(read(depth + 1));
    return items;
  };

  const readMap = (count: number, depth: number): Map<CborValue, CborValue> => {
    const map = new Map<CborValue, CborValue>();
    for (let i = 0; i < count; i++) {
      const key = read(depth + 1);
      map.set(key, read(depth + 1));
    }
    return map;
  };

  const value = read(0);
  if (offset !== data.length) throw new RangeError("Trailing bytes after CBOR value");
  return value;
}

export function encodeCborBytes(value: Buffer): Buffer {
  return Buffer.concat([encodeHead(2, value.length), value]);
}

export function encodeCborText(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.concat([encodeHead(3, bytes.length), bytes]);
}

export function encodeCborArray(items: Buffer[]): Buffer {
  return Buffer.concat([encodeHead(4, items.length), ...items]);
}

function encodeHead(major: number, length: number): Buffer {
  const prefix = major << 5;
  if (length < 24) return Buffer.from([prefix | length]);
  if (length < 0x100) return Buffer.from([prefix | 24, length]);
  if (length < 0x10000) return Buffer.from([prefix | 25, length >> 8, length & 0xff]);
  const head = Buffer.alloc(5);
  head.writeUInt8(prefix | 26);
  head.writeUInt32BE(length, 1);
  return head;
}
