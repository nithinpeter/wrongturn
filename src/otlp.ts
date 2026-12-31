/** Reads OTLP, the format in which OpenTelemetry sends traces, as protobuf. The result has the shape of its JSON. */

type Field = { number: number; varint?: bigint; bytes?: Uint8Array };

const text = new TextDecoder();
/** An attribute can hold a list of lists. A real one is a few deep. */
const MAX_DEPTH = 20;
/** Two bytes can become an object, so a small request could take all the memory. */
const MAX_FIELDS = 2_000_000;
let fields = 0;

function* fieldsOf(bytes: Uint8Array): Generator<Field> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  const varint = (): bigint => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = bytes[at++];
      if (byte === undefined) break;
      value |= BigInt(byte & 0x7f) << shift;
      if (byte < 0x80) return value;
    }
    throw new Error('Not OTLP: a number does not end');
  };
  const take = (length: number): Uint8Array => {
    if (length > bytes.length - at) throw new Error('Not OTLP: it ends too soon');
    at += length;
    return bytes.subarray(at - length, at);
  };
  while (at < bytes.length) {
    if (++fields > MAX_FIELDS) throw new Error('OTLP with too many fields');
    const tag = Number(varint());
    const [number, wire] = [Math.floor(tag / 8), tag % 8];
    if (wire === 0) yield { number, varint: varint() };
    else if (wire === 1) {
      take(8);
      yield { number, varint: view.getBigUint64(at - 8, true) };
    } else if (wire === 2) yield { number, bytes: take(Number(varint())) };
    else if (wire === 5) take(4);
    else throw new Error('Not OTLP');
  }
}

const each = <T>(bytes: Uint8Array, number: number, read: (inner: Uint8Array) => T): T[] =>
  [...fieldsOf(bytes)].flatMap((field) => (field.number === number && field.bytes ? [read(field.bytes)] : []));

function valueOf(bytes: Uint8Array, depth: number): object {
  if (depth > MAX_DEPTH) throw new Error('Not OTLP: too deep');
  for (const { number, varint = 0n, bytes: inner = new Uint8Array() } of fieldsOf(bytes)) {
    if (number === 1) return { stringValue: text.decode(inner) };
    if (number === 2) return { boolValue: varint !== 0n };
    if (number === 3) return { intValue: String(BigInt.asIntN(64, varint)) };
    if (number === 4) return { doubleValue: new Float64Array(new BigUint64Array([varint]).buffer)[0] };
    if (number === 5) return { arrayValue: { values: each(inner, 1, (one) => valueOf(one, depth + 1)) } };
    if (number === 6) return { kvlistValue: { values: attributesOf(inner, 1, depth + 1) } };
  }
  return {};
}

const attributesOf = (bytes: Uint8Array, number: number, depth = 0): object[] =>
  each(bytes, number, (pair) => ({
    key: each(pair, 1, (key) => text.decode(key))[0] ?? '',
    value: each(pair, 2, (value) => valueOf(value, depth))[0] ?? {},
  }));

const hex = (bytes: Uint8Array | undefined) => Buffer.from(bytes ?? []).toString('hex');

function spanOf(bytes: Uint8Array): object {
  // The last one counts, as in any protobuf.
  const last = new Map([...fieldsOf(bytes)].map((field) => [field.number, field]));
  const status = last.get(15)?.bytes;
  return {
    traceId: hex(last.get(1)?.bytes),
    spanId: hex(last.get(2)?.bytes),
    parentSpanId: hex(last.get(4)?.bytes),
    name: text.decode(last.get(5)?.bytes),
    startTimeUnixNano: String(last.get(7)?.varint ?? 0),
    endTimeUnixNano: String(last.get(8)?.varint ?? 0),
    attributes: attributesOf(bytes, 9),
    events: each(bytes, 11, (event) => ({ name: each(event, 2, (name) => text.decode(name))[0], attributes: attributesOf(event, 3) })),
    status: status && {
      message: each(status, 2, (message) => text.decode(message))[0],
      code: Number([...fieldsOf(status)].find(({ number }) => number === 3)?.varint ?? 0),
    },
  };
}

/** An `ExportTraceServiceRequest`. Throws when it is something else. */
export function readProtobuf(bytes: Uint8Array): object {
  fields = 0;
  return {
    resourceSpans: each(bytes, 1, (resource) => ({
      resource: { attributes: each(resource, 1, (one) => attributesOf(one, 1))[0] ?? [] },
      scopeSpans: each(resource, 2, (scope) => ({ spans: each(scope, 2, spanOf) })),
    })),
  };
}
