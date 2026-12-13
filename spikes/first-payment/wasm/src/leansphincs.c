/*
 * WASM port of ../../lean/src/leansphincs.ts (key generation and signing only).
 * Same profile: Keccak-256 truncated to 16 bytes, WOTS+C w=4 v=64 target sum 128, FORS 24 x 2^10,
 * hypertree layers 8, 8, 10. Every function names the TypeScript function it mirrors.
 * TEST SIGNER: no constant-time guarantees, no signature counting, secrets live in linear memory.
 * Freestanding: no libc, one instance holds one key.
 */
typedef unsigned char u8;
typedef unsigned int u32;
typedef unsigned long long u64;

#define N 16
#define V 64
#define TARGET_SUM 128
#define TOP_HEIGHT 10
#define LOWER_HEIGHT 8
#define FORS_TREES 24
#define FORS_HEIGHT 10
#define MD_BYTES 30
#define COUNTER_LEN 4
#define LAYER_SIG(h) (COUNTER_LEN + V * N + (h) * N)
#define TREE_OPENING (N + FORS_HEIGHT * N)
#define SIG_SIZE (N + FORS_TREES * TREE_OPENING + 2 * LAYER_SIG(LOWER_HEIGHT) + LAYER_SIG(TOP_HEIGHT))
_Static_assert(SIG_SIZE == 7740, "SIG_SIZE");

enum { WOTS_HASH = 0, WOTS_PK = 1, TREE = 2, FORS_TREE = 3, FORS_ROOTS = 4, WOTS_PRF = 5, FORS_PRF = 6, WOTS_ENC = 7 };

#define EXPORT(name) __attribute__((export_name(name)))

void *memcpy(void *d, const void *s, unsigned long n) {
  u8 *dd = d;
  const u8 *ss = s;
  while (n--) *dd++ = *ss++;
  return d;
}
void *memset(void *d, int c, unsigned long n) {
  u8 *dd = d;
  while (n--) *dd++ = (u8)c;
  return d;
}
#define copy16(d, s) __builtin_memcpy((d), (s), 16)

/* ---- Keccak-256 (legacy padding 0x01, rate 136), as viem's keccak256. ---- */
static const u64 RC[24] = {
  0x0000000000000001ULL, 0x0000000000008082ULL, 0x800000000000808aULL, 0x8000000080008000ULL,
  0x000000000000808bULL, 0x0000000080000001ULL, 0x8000000080008081ULL, 0x8000000000008009ULL,
  0x000000000000008aULL, 0x0000000000000088ULL, 0x0000000080008009ULL, 0x000000008000000aULL,
  0x000000008000808bULL, 0x800000000000008bULL, 0x8000000000008089ULL, 0x8000000000008003ULL,
  0x8000000000008002ULL, 0x8000000000000080ULL, 0x000000000000800aULL, 0x800000008000000aULL,
  0x8000000080008081ULL, 0x8000000000008080ULL, 0x0000000080000001ULL, 0x8000000080008008ULL,
};
#define ROL(x, n) (((x) << (n)) | ((x) >> (64 - (n))))

static void keccakf(u64 *s) {
  u64 a00 = s[0], a01 = s[1], a02 = s[2], a03 = s[3], a04 = s[4];
  u64 a05 = s[5], a06 = s[6], a07 = s[7], a08 = s[8], a09 = s[9];
  u64 a10 = s[10], a11 = s[11], a12 = s[12], a13 = s[13], a14 = s[14];
  u64 a15 = s[15], a16 = s[16], a17 = s[17], a18 = s[18], a19 = s[19];
  u64 a20 = s[20], a21 = s[21], a22 = s[22], a23 = s[23], a24 = s[24];
  for (int r = 0; r < 24; r++) {
    u64 c0 = a00 ^ a05 ^ a10 ^ a15 ^ a20, c1 = a01 ^ a06 ^ a11 ^ a16 ^ a21, c2 = a02 ^ a07 ^ a12 ^ a17 ^ a22;
    u64 c3 = a03 ^ a08 ^ a13 ^ a18 ^ a23, c4 = a04 ^ a09 ^ a14 ^ a19 ^ a24;
    u64 d0 = c4 ^ ROL(c1, 1), d1 = c0 ^ ROL(c2, 1), d2 = c1 ^ ROL(c3, 1), d3 = c2 ^ ROL(c4, 1), d4 = c3 ^ ROL(c0, 1);
    /* theta, then rho and pi: b[y][2x+3y] = rot(a[x][y]) with lane index x + 5y. */
    u64 b00 = a00 ^ d0;
    u64 b10 = ROL(a01 ^ d1, 1);
    u64 b20 = ROL(a02 ^ d2, 62);
    u64 b05 = ROL(a03 ^ d3, 28);
    u64 b15 = ROL(a04 ^ d4, 27);
    u64 b16 = ROL(a05 ^ d0, 36);
    u64 b01 = ROL(a06 ^ d1, 44);
    u64 b11 = ROL(a07 ^ d2, 6);
    u64 b21 = ROL(a08 ^ d3, 55);
    u64 b06 = ROL(a09 ^ d4, 20);
    u64 b07 = ROL(a10 ^ d0, 3);
    u64 b17 = ROL(a11 ^ d1, 10);
    u64 b02 = ROL(a12 ^ d2, 43);
    u64 b12 = ROL(a13 ^ d3, 25);
    u64 b22 = ROL(a14 ^ d4, 39);
    u64 b23 = ROL(a15 ^ d0, 41);
    u64 b08 = ROL(a16 ^ d1, 45);
    u64 b18 = ROL(a17 ^ d2, 15);
    u64 b03 = ROL(a18 ^ d3, 21);
    u64 b13 = ROL(a19 ^ d4, 8);
    u64 b14 = ROL(a20 ^ d0, 18);
    u64 b24 = ROL(a21 ^ d1, 2);
    u64 b09 = ROL(a22 ^ d2, 61);
    u64 b19 = ROL(a23 ^ d3, 56);
    u64 b04 = ROL(a24 ^ d4, 14);
    a00 = b00 ^ (~b01 & b02) ^ RC[r]; a01 = b01 ^ (~b02 & b03); a02 = b02 ^ (~b03 & b04); a03 = b03 ^ (~b04 & b00); a04 = b04 ^ (~b00 & b01);
    a05 = b05 ^ (~b06 & b07); a06 = b06 ^ (~b07 & b08); a07 = b07 ^ (~b08 & b09); a08 = b08 ^ (~b09 & b05); a09 = b09 ^ (~b05 & b06);
    a10 = b10 ^ (~b11 & b12); a11 = b11 ^ (~b12 & b13); a12 = b12 ^ (~b13 & b14); a13 = b13 ^ (~b14 & b10); a14 = b14 ^ (~b10 & b11);
    a15 = b15 ^ (~b16 & b17); a16 = b16 ^ (~b17 & b18); a17 = b17 ^ (~b18 & b19); a18 = b18 ^ (~b19 & b15); a19 = b19 ^ (~b15 & b16);
    a20 = b20 ^ (~b21 & b22); a21 = b21 ^ (~b22 & b23); a22 = b22 ^ (~b23 & b24); a23 = b23 ^ (~b24 & b20); a24 = b24 ^ (~b20 & b21);
  }
  s[0] = a00; s[1] = a01; s[2] = a02; s[3] = a03; s[4] = a04;
  s[5] = a05; s[6] = a06; s[7] = a07; s[8] = a08; s[9] = a09;
  s[10] = a10; s[11] = a11; s[12] = a12; s[13] = a13; s[14] = a14;
  s[15] = a15; s[16] = a16; s[17] = a17; s[18] = a18; s[19] = a19;
  s[20] = a20; s[21] = a21; s[22] = a22; s[23] = a23; s[24] = a24;
}

#define RATE 136
/* keccak: writes `outLen` (<= 32) bytes of Keccak-256(in). WASM is little-endian, so lanes load directly. */
static void keccak(const u8 *in, u32 len, u8 *out, u32 outLen) {
  u64 s[25] = {0};
  while (len >= RATE) {
    for (int i = 0; i < RATE / 8; i++) {
      u64 lane;
      __builtin_memcpy(&lane, in + 8 * i, 8);
      s[i] ^= lane;
    }
    keccakf(s);
    in += RATE;
    len -= RATE;
  }
  u8 block[RATE];
  __builtin_memset(block, 0, RATE);
  __builtin_memcpy(block, in, len);
  block[len] ^= 0x01;
  block[RATE - 1] ^= 0x80;
  for (int i = 0; i < RATE / 8; i++) {
    u64 lane;
    __builtin_memcpy(&lane, block + 8 * i, 8);
    s[i] ^= lane;
  }
  keccakf(s);
  __builtin_memcpy(out, s, outLen);
}

/* ---- Key state and exchange buffers (one key per instance). ---- */
static const u8 SEED_TAG[11] = {'l', 'e', 'a', 'n', 'S', 'P', 'H', 'I', 'N', 'C', 'S'};
static u8 seed[32];     /* SK.seed, the input of every PRF */
static u8 pkSeed[N];
static u8 skPrf[32];
static u8 io_seed[32], io_msg[32], io_pk[2 * N], io_sig[SIG_SIZE];
static u8 top[(2 * (1 << TOP_HEIGHT) - 1) * N];   /* Tree.buildTree levels, leaves first */
static u8 lower[(2 * (1 << LOWER_HEIGHT) - 1) * N];
static u8 fors[(2 * (1 << FORS_HEIGHT) - 1) * N];
/* th scratch: PK.seed | ADRS | payload. The largest payload is V*N (Ots leaf). */
static u8 buf[N + 32 + V * N];
#define ADRS (buf + N)
#define PAYLOAD (buf + N + 32)

EXPORT("seedPtr") u8 *seedPtr(void) { return io_seed; }
EXPORT("msgPtr") u8 *msgPtr(void) { return io_msg; }
EXPORT("pkPtr") u8 *pkPtr(void) { return io_pk; }
EXPORT("sigPtr") u8 *sigPtr(void) { return io_sig; }

static inline void be32(u8 *p, u32 v) {
  p[0] = (u8)(v >> 24); p[1] = (u8)(v >> 16); p[2] = (u8)(v >> 8); p[3] = (u8)v;
}
/* encodeAdrs into the scratch buffer: layer(4) | tree(12, high 4 zero) | type(4) | keyPair(4) | word2(4) | word3(4). */
static inline void adrs(u32 type, u32 layer, u32 tree, u32 keyPair, u32 w2, u32 w3) {
  be32(ADRS, layer);
  be32(ADRS + 4, 0);
  be32(ADRS + 8, 0);
  be32(ADRS + 12, tree);
  be32(ADRS + 16, type);
  be32(ADRS + 20, keyPair);
  be32(ADRS + 24, w2);
  be32(ADRS + 28, w3);
}
/* Ctx.th over the scratch buffer with a payload of `len` bytes already in place. */
static inline void th(u32 len, u8 *out) { keccak(buf, N + 32 + len, out, N); }
/* Ctx.prf: the ADRS is already in place. */
static inline void prf(u8 *out) {
  __builtin_memcpy(PAYLOAD, seed, 32);
  th(32, out);
}

/* layers counted from the bottom */
static const u32 HEIGHT_OF[3] = {LOWER_HEIGHT, LOWER_HEIGHT, TOP_HEIGHT};
static const u32 BELOW_OF[3] = {0, LOWER_HEIGHT, 2 * LOWER_HEIGHT};
typedef struct { u32 layer, tree, leaf; } OtsKey;
static OtsKey ofIndex(u32 layer, u32 idx) {
  OtsKey k = {layer, idx >> (BELOW_OF[layer] + HEIGHT_OF[layer]), (idx >> BELOW_OF[layer]) & ((1u << HEIGHT_OF[layer]) - 1)};
  return k;
}

/* Ctx.chain: `steps` applications of Th from position `start`, in place on v. */
static void chain(OtsKey k, u32 i, u32 start, u32 steps, u8 *v) {
  for (u32 s = 0; s < steps; s++) {
    adrs(WOTS_HASH, k.layer, k.tree, k.leaf, i, start + s);
    copy16(PAYLOAD, v);
    th(N, v);
  }
}
static void chainStart(OtsKey k, u32 i, u8 *out) {
  adrs(WOTS_PRF, k.layer, k.tree, k.leaf, i, 0);
  prf(out);
}
/* Ctx.otsPublicLeaf */
static void otsPublicLeaf(OtsKey k, u8 *out) {
  u8 ends[V * N];
  for (u32 i = 0; i < V; i++) {
    chainStart(k, i, ends + i * N);
    chain(k, i, 0, 3, ends + i * N);
  }
  adrs(WOTS_PK, k.layer, k.tree, k.leaf, 0, 0);
  __builtin_memcpy(PAYLOAD, ends, V * N);
  th(V * N, out);
}
/* Ctx.encode: digits of Th(ADRS_enc(K), M | BE32(c)) if they sum to 128. */
static int encode(OtsKey k, const u8 *msg, u32 counter, u8 *x) {
  u8 d[N];
  adrs(WOTS_ENC, k.layer, k.tree, k.leaf, 0, 0);
  copy16(PAYLOAD, msg);
  be32(PAYLOAD + N, counter);
  th(N + 4, d);
  u32 sum = 0;
  for (u32 i = 0; i < V; i++) {
    x[i] = (d[i >> 2] >> (6 - 2 * (i & 3))) & 3;
    sum += x[i];
  }
  return sum == TARGET_SUM;
}
/* Ctx.otsSign, written straight into the signature: BE32(counter) | 64 chain values. */
static int otsSign(OtsKey k, const u8 *msg, u8 *out) {
  u8 m[N], x[V];
  copy16(m, msg);
  for (u64 c = 0; c < (1ULL << 32); c++) {
    if (!encode(k, m, (u32)c, x)) continue;
    be32(out, (u32)c);
    for (u32 i = 0; i < V; i++) {
      u8 *v = out + COUNTER_LEN + i * N;
      chainStart(k, i, v);
      chain(k, i, 0, x[i], v);
    }
    return 1;
  }
  return 0;
}

/* Ctx.buildTree into `levels`: level z starts at node offset 2^(h+1) - 2^(h+1-z). */
#define LEVEL(levels, h, z) ((levels) + ((2u << (h)) - (2u << ((h) - (z)))) * N)
static void buildTree(u32 layer, u32 tree, u8 *levels) {
  u32 h = HEIGHT_OF[layer];
  for (u32 e = 0; e < (1u << h); e++) {
    OtsKey k = {layer, tree, e};
    otsPublicLeaf(k, levels + e * N);
  }
  for (u32 z = 1; z <= h; z++) {
    u8 *below = LEVEL(levels, h, z - 1), *level = LEVEL(levels, h, z);
    for (u32 j = 0; j < (1u << (h - z)); j++) {
      adrs(TREE, layer, tree, 0, z, j);
      __builtin_memcpy(PAYLOAD, below + 2 * j * N, 2 * N);
      th(2 * N, level + j * N);
    }
  }
}

/* Ctx.forsAdrs: ADRS of the bottom-layer key at idx. */
static inline void forsAdrs(u32 idx, u32 type, u32 z, u32 j) {
  OtsKey k = ofIndex(0, idx);
  adrs(type, k.layer, k.tree, k.leaf, z, j);
}
static void forsSecret(u32 idx, u32 kappa, u32 s, u8 *out) {
  forsAdrs(idx, FORS_PRF, 0, (kappa << FORS_HEIGHT) + s);
  prf(out);
}
/* Ctx.forsSign: openings into `out`, the FORS public key into `pk`. */
static void forsSign(u32 idx, const u32 *leaves, u8 *out, u8 *pk) {
  u8 roots[FORS_TREES * N];
  for (u32 kappa = 0; kappa < FORS_TREES; kappa++) {
    for (u32 s = 0; s < (1u << FORS_HEIGHT); s++) {
      u8 secret[N];
      forsSecret(idx, kappa, s, secret);
      forsAdrs(idx, FORS_TREE, 0, (kappa << FORS_HEIGHT) + s);
      copy16(PAYLOAD, secret);
      th(N, fors + s * N);
    }
    u8 *opening = out + kappa * TREE_OPENING;
    for (u32 z = 1; z <= FORS_HEIGHT; z++) {
      u8 *below = LEVEL(fors, FORS_HEIGHT, z - 1), *level = LEVEL(fors, FORS_HEIGHT, z);
      copy16(opening + z * N, below + ((leaves[kappa] >> (z - 1)) ^ 1) * N);
      for (u32 j = 0; j < (1u << (FORS_HEIGHT - z)); j++) {
        forsAdrs(idx, FORS_TREE, z, (kappa << (FORS_HEIGHT - z)) + j);
        __builtin_memcpy(PAYLOAD, below + 2 * j * N, 2 * N);
        th(2 * N, level + j * N);
      }
    }
    forsSecret(idx, kappa, leaves[kappa], opening);
    copy16(roots + kappa * N, LEVEL(fors, FORS_HEIGHT, FORS_HEIGHT));
  }
  forsAdrs(idx, FORS_ROOTS, 0, 0);
  __builtin_memcpy(PAYLOAD, roots, FORS_TREES * N);
  th(FORS_TREES * N, pk);
}

/* expandKey, then the top tree. Reads io_seed, writes io_pk. LeanSphincsSigner's constructor. */
EXPORT("setup") void setup(void) {
  u8 in[11 + 32 + 1];
  __builtin_memcpy(seed, io_seed, 32);
  __builtin_memcpy(in, SEED_TAG, 11);
  __builtin_memcpy(in + 11, seed, 32);
  in[43] = 0;
  keccak(in, sizeof in, pkSeed, N);
  in[43] = 1;
  keccak(in, sizeof in, skPrf, 32);
  __builtin_memcpy(buf, pkSeed, N);
  buildTree(2, 0, top);
  copy16(io_pk, pkSeed);
  copy16(io_pk + N, LEVEL(top, TOP_HEIGHT, TOP_HEIGHT));
}

/* LeanSphincsSigner.sign: reads io_msg, writes io_sig. Returns 1 on success. */
EXPORT("sign") int sign(void) {
  const u8 *root = LEVEL(top, TOP_HEIGHT, TOP_HEIGHT);
  u8 msg[32], r[N], d[64];
  __builtin_memcpy(msg, io_msg, 32);
  /* prfMsg(SK.prf, PK.seed, M) */
  u8 pin[32 + N + 2 + 11 + 32];
  __builtin_memcpy(pin, skPrf, 32);
  copy16(pin + 32, pkSeed);
  pin[48] = 0;
  pin[49] = 11;
  __builtin_memcpy(pin + 50, SEED_TAG, 11);
  __builtin_memcpy(pin + 61, msg, 32);
  keccak(pin, sizeof pin, r, N);
  /* hMsg(R, PK.seed, PK.root, M) */
  u8 z[N + N + N + 32 + 4];
  copy16(z, r);
  copy16(z + N, pkSeed);
  copy16(z + 2 * N, root);
  __builtin_memcpy(z + 3 * N, msg, 32);
  be32(z + 80, 0);
  keccak(z, sizeof z, d, 32);
  be32(z + 80, 1);
  keccak(z, sizeof z, d + 32, 32);
  /* digestFields */
  u32 tree = (((u32)d[MD_BYTES] << 16) | ((u32)d[MD_BYTES + 1] << 8) | d[MD_BYTES + 2]) & ((1u << (TOP_HEIGHT + LOWER_HEIGHT)) - 1);
  u32 leaf = d[MD_BYTES + 3] & ((1u << LOWER_HEIGHT) - 1);
  u32 idx = (tree << LOWER_HEIGHT) + leaf;
  u32 leaves[FORS_TREES];
  for (u32 kappa = 0; kappa < FORS_TREES; kappa++) {
    u32 v = 0;
    for (u32 j = 0; j < FORS_HEIGHT; j++) {
      u32 p = FORS_HEIGHT * kappa + j;
      v = 2 * v + ((d[p >> 3] >> (7 - (p & 7))) & 1);
    }
    leaves[kappa] = v;
  }
  __builtin_memcpy(buf, pkSeed, N);
  copy16(io_sig, r);
  u8 signed_[N];
  forsSign(idx, leaves, io_sig + N, signed_);
  u8 *out = io_sig + N + FORS_TREES * TREE_OPENING;
  for (u32 layer = 0; layer < 3; layer++) {
    u32 h = HEIGHT_OF[layer];
    OtsKey k = ofIndex(layer, idx);
    u8 *levels = layer == 2 ? top : lower;
    if (layer != 2) buildTree(layer, k.tree, lower);
    if (!otsSign(k, signed_, out)) return 0;
    for (u32 zz = 0; zz < h; zz++) copy16(out + COUNTER_LEN + V * N + zz * N, LEVEL(levels, h, zz) + ((k.leaf >> zz) ^ 1) * N);
    copy16(signed_, LEVEL(levels, h, h));
    out += LAYER_SIG(h);
  }
  return 1;
}
