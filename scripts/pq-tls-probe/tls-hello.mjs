/* global TextDecoder */
/**
 * US-709: read the key-exchange group a TLS connection settled on, from the
 * bytes on the wire, without terminating TLS.
 *
 * The ClientHello and ServerHello are plaintext in every TLS version. Feed a
 * connection's two directions to {@link createHelloObserver} and it reports:
 * what the client offered (supported_groups, in its order), which key shares
 * it sent up front, whether the server answered with a HelloRetryRequest (and
 * for which group), and the group of the final ServerHello. For TLS 1.2 the
 * group comes from the ECDHE ServerKeyExchange instead.
 *
 * Pure: no sockets, no Node globals beyond Uint8Array, so vitest holds it
 * (tls-hello.test.ts) and vendor-groups.mjs reuses it.
 */

/** IANA TLS Supported Groups registry, the entries worth naming. */
export const GROUP_NAMES = Object.freeze({
  0x0017: 'secp256r1',
  0x0018: 'secp384r1',
  0x0019: 'secp521r1',
  0x001d: 'X25519',
  0x001e: 'X448',
  0x0100: 'ffdhe2048',
  0x0101: 'ffdhe3072',
  0x11eb: 'SecP256r1MLKEM768',
  0x11ec: 'X25519MLKEM768',
  0x11ed: 'SecP384r1MLKEM1024',
  0x6399: 'X25519Kyber768Draft00',
});

/** Groups that include ML-KEM (FIPS 203). The Kyber draft is pre-standard. */
export const HYBRID_PQ_GROUPS = Object.freeze([
  'X25519MLKEM768',
  'SecP256r1MLKEM768',
  'SecP384r1MLKEM1024',
]);

export function groupName(id) {
  return GROUP_NAMES[id] ?? `0x${id.toString(16).padStart(4, '0')}`;
}

export function isPostQuantum(name) {
  return HYBRID_PQ_GROUPS.includes(name);
}

/** SHA-256("HelloRetryRequest"): the ServerHello.random of an HRR (RFC 8446 4.1.3). */
const HRR_RANDOM = Uint8Array.from(
  'cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c'
    .match(/../g)
    .map((h) => parseInt(h, 16))
);

const RECORD_HANDSHAKE = 22;
const HS_CLIENT_HELLO = 1;
const HS_SERVER_HELLO = 2;
const HS_SERVER_KEY_EXCHANGE = 12;
const EXT_SNI = 0x0000;
const EXT_SUPPORTED_GROUPS = 0x000a;
const EXT_SUPPORTED_VERSIONS = 0x002b;
const EXT_KEY_SHARE = 0x0033;
/** Stop watching a direction after this much; the hellos are long done by then. */
const MAX_OBSERVED_BYTES = 256 * 1024;

class Reader {
  constructor(bytes) {
    this.b = bytes;
    this.i = 0;
  }
  left() {
    return this.b.length - this.i;
  }
  u8() {
    if (this.left() < 1) throw new RangeError('short');
    return this.b[this.i++];
  }
  u16() {
    return (this.u8() << 8) | this.u8();
  }
  bytes(n) {
    if (this.left() < n) throw new RangeError('short');
    const out = this.b.subarray(this.i, this.i + n);
    this.i += n;
    return out;
  }
  vec8() {
    return this.bytes(this.u8());
  }
  vec16() {
    return this.bytes(this.u16());
  }
}

function extensions(r) {
  const out = new Map();
  if (r.left() < 2) return out;
  const all = new Reader(r.vec16());
  while (all.left() >= 4) {
    const type = all.u16();
    out.set(type, all.vec16());
  }
  return out;
}

function u16List(bytes) {
  const out = [];
  for (let i = 0; i + 1 < bytes.length; i += 2) out.push((bytes[i] << 8) | bytes[i + 1]);
  return out;
}

/** A ClientHello body -> what it offered. */
export function parseClientHello(body) {
  const r = new Reader(body);
  r.bytes(2 + 32); // legacy_version, random
  r.vec8(); // legacy_session_id
  r.vec16(); // cipher_suites
  r.vec8(); // compression
  const ext = extensions(r);
  const out = { sni: null, groups: [], keyShares: [], versions: [] };
  const sni = ext.get(EXT_SNI);
  if (sni) {
    const s = new Reader(sni);
    const list = new Reader(s.vec16());
    while (list.left() >= 3) {
      const type = list.u8();
      const name = list.vec16();
      if (type === 0) out.sni = new TextDecoder().decode(name);
    }
  }
  const groups = ext.get(EXT_SUPPORTED_GROUPS);
  if (groups) out.groups = u16List(new Reader(groups).vec16()).map(groupName);
  const versions = ext.get(EXT_SUPPORTED_VERSIONS);
  if (versions) out.versions = u16List(new Reader(versions).vec8());
  const shares = ext.get(EXT_KEY_SHARE);
  if (shares) {
    const list = new Reader(new Reader(shares).vec16());
    while (list.left() >= 4) {
      out.keyShares.push(groupName(list.u16()));
      list.vec16();
    }
  }
  return out;
}

/** A ServerHello body -> { hrr, version, group } (group null when the hello does not carry one). */
export function parseServerHello(body) {
  const r = new Reader(body);
  const legacyVersion = r.u16();
  const random = r.bytes(32);
  r.vec8(); // legacy_session_id_echo
  const cipherSuite = r.u16();
  r.u8(); // compression
  const ext = extensions(r);
  const hrr = random.every((b, i) => b === HRR_RANDOM[i]);
  const sv = ext.get(EXT_SUPPORTED_VERSIONS);
  const version = sv && sv.length >= 2 ? (sv[0] << 8) | sv[1] : legacyVersion;
  const ks = ext.get(EXT_KEY_SHARE);
  const group = ks && ks.length >= 2 ? groupName((ks[0] << 8) | ks[1]) : null;
  return { hrr, version, group, cipherSuite };
}

/** TLS 1.2 suites whose ServerKeyExchange starts with ECParameters (0xC0xx, ChaCha20 ECDHE). */
export function isEcdheSuite(cipherSuite) {
  return (
    cipherSuite >> 8 === 0xc0 ||
    cipherSuite === 0xcca8 ||
    cipherSuite === 0xcca9 ||
    cipherSuite === 0xccac
  );
}

/**
 * A TLS 1.2 ServerKeyExchange -> the named curve of an ECDHE exchange, else
 * null. Only read for ECDHE suites: a DHE exchange starts with the length of
 * p, which for a 6144-bit prime also begins 0x03 and would read as a curve.
 */
export function parseServerKeyExchange(body, cipherSuite) {
  if (!isEcdheSuite(cipherSuite)) return null;
  // named_curve(3), group(2), then the point as a vec8 that must fit.
  if (body.length >= 4 && body[0] === 3 && 4 + body[3] <= body.length)
    return groupName((body[1] << 8) | body[2]);
  return null;
}

/** Splits one direction's byte stream into handshake messages, across records. */
function handshakeStream(onMessage, onRecord = () => {}) {
  let raw = new Uint8Array(0);
  let hs = new Uint8Array(0);
  let seen = 0;
  let done = false;
  const concat = (a, b) => {
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
  };
  return {
    stop() {
      done = true;
      raw = hs = new Uint8Array(0);
    },
    feed(chunk) {
      if (done) return;
      seen += chunk.length;
      if (seen > MAX_OBSERVED_BYTES) return this.stop();
      raw = concat(raw, chunk);
      while (!done && raw.length >= 5) {
        const len = (raw[3] << 8) | raw[4];
        if (raw.length < 5 + len) break;
        const type = raw[0];
        const payload = raw.subarray(5, 5 + len);
        raw = raw.slice(5 + len);
        // TLS 1.3 encrypts everything after the hellos as type 23; a
        // ChangeCipherSpec (20) between them is compatibility noise.
        onRecord(type);
        if (type !== RECORD_HANDSHAKE) continue;
        hs = concat(hs, payload);
        while (!done && hs.length >= 4) {
          const msgLen = (hs[1] << 16) | (hs[2] << 8) | hs[3];
          if (hs.length < 4 + msgLen) break;
          const msgType = hs[0];
          const body = hs.slice(4, 4 + msgLen);
          hs = hs.slice(4 + msgLen);
          onMessage(msgType, body);
        }
      }
    },
  };
}

/**
 * Watches one TLS connection. Call client(chunk) / server(chunk) with each
 * direction's bytes as they pass, then result().
 */
export function createHelloObserver() {
  const state = {
    sni: null,
    offeredGroups: [],
    /** Key shares in the first ClientHello: what the client leads with. */
    keyShares: [],
    hrr: false,
    hrrGroup: null,
    version: null,
    cipherSuite: null,
    group: null,
    errors: [],
  };
  let clientHellos = 0;
  const safely = (fn) => (type, body) => {
    try {
      fn(type, body);
    } catch (err) {
      state.errors.push(err instanceof Error ? err.message : String(err));
    }
  };
  const client = handshakeStream(
    safely((type, body) => {
      if (type !== HS_CLIENT_HELLO) return;
      const ch = parseClientHello(body);
      clientHellos += 1;
      if (clientHellos === 1) {
        state.sni = ch.sni;
        state.offeredGroups = ch.groups;
        state.keyShares = ch.keyShares;
      }
      if (clientHellos >= 2) client.stop();
    })
  );
  const server = handshakeStream(
    safely((type, body) => {
      if (type === HS_SERVER_HELLO) {
        const sh = parseServerHello(body);
        if (sh.hrr) {
          state.hrr = true;
          state.hrrGroup = sh.group;
          return;
        }
        state.version = sh.version;
        state.group = sh.group;
        state.cipherSuite = sh.cipherSuite;
        if (sh.version === 0x0304) {
          server.stop();
          client.stop();
        }
      } else if (
        type === HS_SERVER_KEY_EXCHANGE &&
        state.version !== null &&
        state.version < 0x0304
      ) {
        state.group = parseServerKeyExchange(body, state.cipherSuite);
        server.stop();
        client.stop();
      }
    }),
    // TLS 1.2: after the server's ChangeCipherSpec its Finished is encrypted
    // but still record type 22. Stop before reading it (a resumed handshake
    // has no ServerKeyExchange to stop on).
    (type) => {
      if (type === 20 && state.version !== null && state.version < 0x0304) {
        server.stop();
        client.stop();
      }
    }
  );
  return {
    client: (chunk) => client.feed(chunk),
    server: (chunk) => server.feed(chunk),
    result: () => ({
      ...state,
      tls:
        state.version === 0x0304
          ? '1.3'
          : state.version === 0x0303
            ? '1.2'
            : state.version === null
              ? null
              : `0x${state.version.toString(16)}`,
      postQuantum: state.group !== null && isPostQuantum(state.group),
    }),
  };
}
