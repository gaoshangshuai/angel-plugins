/**
 * 全网链接解析 v20270102-xptv（Apple TV / XPTV 协议适配：ext.url + urls/headers 无 parse）
 *
 * 架构参考：github.com/88lin/video_vip 的多源回退 + 智能标题
 *
 * 用法：
 *   1) 搜索框粘贴腾讯链接 → 自动解析播放（抓真实标题）
 *   2) 搜索框输入剧名 → 腾讯搜索 → 点开选集 → 解析播放
 *      可加前缀单独搜：tx: / qq:
 *
 * 解析链路（全部为 H.264，XPTV 可播优先）：
 *   腾讯 → BFQ 安全隧道（art.txnp.cn：RSA-OAEP + AES-256-GCM → H.264 m3u8）
 *          凡人修仙传额外优先 937 片库；随后腾讯官方 getinfo 免费直源（MP4）
 *          再退 789（HEVC/H.265，XPTV 可能无声画）、麒麟（图片伪装分片）
 *
 * 版权限制：仅解析用户有权访问的公开免费内容，不绕过 VIP/鉴权。
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const JIEXI789 = 'https://api-api.789jiexi.net'
const QILIN = 'https://free.maccms.xyz'
const PB_HEADERS = {
    'accept': 'application/json, text/plain, */*',
    'content-type': 'application/json',
    'user-agent': UA,
    'origin': 'https://v.qq.com',
    'referer': 'https://v.qq.com/'
}
const PAGE_URL = 'https://pbaccess.video.qq.com/trpc.vector_layout.page_view.PageService/getPage?vdevice_guid=8a43d522df123dd1&video_appid=3000010&vversion_name=8.5.96&vversion_platform=2'

// ===== AES-128-CBC 纯JS解密（789解析用，无外部依赖）=====
const AES = (function () {
  // 构造 S-box / INV_SBOX / SUB_MIX / INV_SUB_MIX 表（与 crypto-js 完全一致）
  const SBOX = [], INV_SBOX = [], SUB_MIX_0=[], SUB_MIX_1=[], SUB_MIX_2=[], SUB_MIX_3=[]
  const INV_SUB_MIX_0=[], INV_SUB_MIX_1=[], INV_SUB_MIX_2=[], INV_SUB_MIX_3=[]
  ;(function () {
    const d = []
    for (let i = 0; i < 256; i++) d[i] = i < 128 ? (i << 1) : ((i << 1) ^ 0x11b)
    let x = 0, xi = 0
    for (let i = 0; i < 256; i++) {
      let sx = xi ^ (xi << 1) ^ (xi << 2) ^ (xi << 3) ^ (xi << 4)
      sx = (sx >>> 8) ^ (sx & 0xff) ^ 0x63
      SBOX[x] = sx; INV_SBOX[sx] = x
      const x2 = d[x], x4 = d[x2], x8 = d[x4]
      let t = (d[sx] * 0x101) ^ (sx * 0x1010100)
      SUB_MIX_0[x] = (t << 24) | (t >>> 8)
      SUB_MIX_1[x] = (t << 16) | (t >>> 16)
      SUB_MIX_2[x] = (t << 8) | (t >>> 24)
      SUB_MIX_3[x] = t
      t = (x8 * 0x1010101) ^ (x4 * 0x10001) ^ (x2 * 0x101) ^ (x * 0x1010100)
      INV_SUB_MIX_0[sx] = (t << 24) | (t >>> 8)
      INV_SUB_MIX_1[sx] = (t << 16) | (t >>> 16)
      INV_SUB_MIX_2[sx] = (t << 8) | (t >>> 24)
      INV_SUB_MIX_3[sx] = t
      if (x === 0) { x = xi = 1 }
      else {
        x = x2 ^ d[d[d[x8 ^ x2]]]
        xi ^= d[d[xi]]
      }
    }
  })()

  // 逆向 key schedule（照抄 crypto-js _doReset 的算法）
  function makeInvKeySchedule(keySchedule) {
    const ksRows = 44 // (nRounds+1)*4 = 11*4
    const invKs = []
    for (let invKsRow = 0; invKsRow < ksRows; invKsRow++) {
      const ksRow = ksRows - invKsRow
      let t
      if (invKsRow % 4) t = keySchedule[ksRow]
      else t = keySchedule[ksRow - 4]
      if (invKsRow < 4 || ksRow <= 4) {
        invKs[invKsRow] = t
      } else {
        invKs[invKsRow] = INV_SUB_MIX_0[SBOX[t >>> 24]] ^ INV_SUB_MIX_1[SBOX[(t >>> 16) & 0xff]] ^
                          INV_SUB_MIX_2[SBOX[(t >>> 8) & 0xff]] ^ INV_SUB_MIX_3[SBOX[t & 0xff]]
      }
    }
    return invKs
  }
  // 正向 key schedule（44 字）
  function makeKeySchedule(keyWords) {
    const W = keyWords.slice()
    const RCON = [0x00,0x01,0x02,0x04,0x08,0x10,0x20,0x40,0x80,0x1b,0x36]
    let rcon = 1
    for (let i = 4; i < 44; i++) {
      let t = W[i-1]
      if (i % 4 === 0) {
        t = ((SBOX[(t >>> 16) & 0xff] << 24) | (SBOX[(t >>> 8) & 0xff] << 16) |
             (SBOX[t & 0xff] << 8) | SBOX[(t >>> 24) & 0xff]) ^ (RCON[rcon] << 24)
        rcon++
      }
      W[i] = W[i-4] ^ t
    }
    return W
  }
  function doCryptBlock(M, ks, SM0, SM1, SM2, SM3, SB) {
    let s0 = M[0] ^ ks[0], s1 = M[1] ^ ks[1], s2 = M[2] ^ ks[2], s3 = M[3] ^ ks[3]
    let k = 4
    for (let round = 1; round < 10; round++) {
      const t0 = SM0[s0 >>> 24] ^ SM1[(s1 >>> 16) & 0xff] ^ SM2[(s2 >>> 8) & 0xff] ^ SM3[s3 & 0xff] ^ ks[k++]
      const t1 = SM0[s1 >>> 24] ^ SM1[(s2 >>> 16) & 0xff] ^ SM2[(s3 >>> 8) & 0xff] ^ SM3[s0 & 0xff] ^ ks[k++]
      const t2 = SM0[s2 >>> 24] ^ SM1[(s3 >>> 16) & 0xff] ^ SM2[(s0 >>> 8) & 0xff] ^ SM3[s1 & 0xff] ^ ks[k++]
      const t3 = SM0[s3 >>> 24] ^ SM1[(s0 >>> 16) & 0xff] ^ SM2[(s1 >>> 8) & 0xff] ^ SM3[s2 & 0xff] ^ ks[k++]
      s0=t0; s1=t1; s2=t2; s3=t3
    }
    const f0 = ((SB[s0 >>> 24] << 24) | (SB[(s1 >>> 16) & 0xff] << 16) | (SB[(s2 >>> 8) & 0xff] << 8) | SB[s3 & 0xff]) ^ ks[k++]
    const f1 = ((SB[s1 >>> 24] << 24) | (SB[(s2 >>> 16) & 0xff] << 16) | (SB[(s3 >>> 8) & 0xff] << 8) | SB[s0 & 0xff]) ^ ks[k++]
    const f2 = ((SB[s2 >>> 24] << 24) | (SB[(s3 >>> 16) & 0xff] << 16) | (SB[(s0 >>> 8) & 0xff] << 8) | SB[s1 & 0xff]) ^ ks[k++]
    const f3 = ((SB[s3 >>> 24] << 24) | (SB[(s0 >>> 16) & 0xff] << 16) | (SB[(s1 >>> 8) & 0xff] << 8) | SB[s2 & 0xff]) ^ ks[k++]
    return [f0, f1, f2, f3]
  }
  function decryptBlock(M, invKs) {
    const t = M[1]; M[1] = M[3]; M[3] = t
    const R = doCryptBlock(M, invKs, INV_SUB_MIX_0, INV_SUB_MIX_1, INV_SUB_MIX_2, INV_SUB_MIX_3, INV_SBOX)
    const t2 = R[1]; const r = R.slice(); r[1] = r[3]; r[3] = t2
    return r
  }
  function b64decode(s) {
    const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    s = String(s).replace(/[^A-Za-z0-9+/=]/g, '')
    const out = []
    for (let i = 0; i < s.length; i += 4) {
      const c1 = T.indexOf(s[i]), c2 = T.indexOf(s[i+1])
      const c3 = s[i+2] === '=' ? 0 : T.indexOf(s[i+2])
      const c4 = s[i+3] === '=' ? 0 : T.indexOf(s[i+3])
      out.push((c1<<2)|(c2>>4), ((c2&15)<<4)|(c3>>2), ((c3&3)<<6)|c4)
    }
    return out
  }
  function decrypt(b64, keyStr, ivStr) {
    // key/iv 字符串 -> 4 个字（大端）
    const kw = []
    for (let i = 0; i < 4; i++) kw.push((keyStr.charCodeAt(4*i)<<24)|(keyStr.charCodeAt(4*i+1)<<16)|(keyStr.charCodeAt(4*i+2)<<8)|keyStr.charCodeAt(4*i+3))
    const ivw = []
    for (let i = 0; i < 4; i++) ivw.push((ivStr.charCodeAt(4*i)<<24)|(ivStr.charCodeAt(4*i+1)<<16)|(ivStr.charCodeAt(4*i+2)<<8)|ivStr.charCodeAt(4*i+3))
    const ks = makeKeySchedule(kw), invKs = makeInvKeySchedule(ks)
    const ct = b64decode(b64), out = []
    let prev = ivw
    for (let off = 0; off + 16 <= ct.length; off += 16) {
      const M = [
        (ct[off]<<24)|(ct[off+1]<<16)|(ct[off+2]<<8)|ct[off+3],
        (ct[off+4]<<24)|(ct[off+5]<<16)|(ct[off+6]<<8)|ct[off+7],
        (ct[off+8]<<24)|(ct[off+9]<<16)|(ct[off+10]<<8)|ct[off+11],
        (ct[off+12]<<24)|(ct[off+13]<<16)|(ct[off+14]<<8)|ct[off+15]
      ]
      const origM = M.slice() // decryptBlock 会原地改动 M，先保存原始密文
      const D = decryptBlock(M, invKs)
      for (let w = 0; w < 4; w++) {
        const x = D[w] ^ prev[w]
        out.push((x >>> 24) & 0xff, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff)
      }
      prev = origM
    }
    const pad = out[out.length - 1]
    if (pad > 0 && pad <= 16) out.length = out.length - pad
    let s = ''
    for (let i = 0; i < out.length; i++) s += String.fromCharCode(out[i])
    return s
  }
  return { decrypt }
})()

// ===== BFQ 安全隧道加密（RSA-OAEP + AES-256-GCM 纯JS，无 WebCrypto 依赖）=====
const BFQCRYPTO = (function () {
// 纯 JS 实现 bfq 加密链路：RSA-OAEP(SHA-1) + AES-256-GCM，无 WebCrypto 依赖
// 依赖：BigInt（现代 JS 引擎均支持）

// ---------- base64 ----------
const _B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function b642bytes(b64) {
  const s = String(b64).replace(/[^A-Za-z0-9+/=]/g, '')
  const out = []
  for (let i = 0; i < s.length; i += 4) {
    const c1 = _B64.indexOf(s[i]), c2 = _B64.indexOf(s[i + 1])
    const c3 = s[i + 2] === '=' ? 0 : _B64.indexOf(s[i + 2])
    const c4 = s[i + 3] === '=' ? 0 : _B64.indexOf(s[i + 3])
    out.push((c1 << 2) | (c2 >> 4), ((c2 & 15) << 4) | (c3 >> 2), ((c3 & 3) << 6) | c4)
  }
  return new Uint8Array(out)
}
function bytes2b64(bytes) {
  // 纯 JS base64 编码（不依赖 btoa，兼容 XPTV 无 Web API 的环境）
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2]
    out += _B64[b0 >> 2]
    out += _B64[((b0 & 3) << 4) | ((b1 === undefined ? 0 : b1) >> 4)]
    out += (b1 === undefined) ? '=' : _B64[((b1 & 15) << 2) | ((b2 === undefined ? 0 : b2) >> 6)]
    out += (b2 === undefined) ? '=' : _B64[b2 & 63]
  }
  return out
}

// ---------- SHA-1 ----------
function rotl(x, n) { return ((x << n) | (x >>> (32 - n))) >>> 0 }
function utf8Bytes(s) {
  const out = []
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) out.push(c)
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63))
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
  }
  return new Uint8Array(out)
}
function concat(a, b) { const r = new Uint8Array(a.length + b.length); r.set(a); r.set(b, a.length); return r }
function sha1(msg) {
  const bytes = typeof msg === 'string' ? utf8Bytes(msg) : new Uint8Array(msg)
  const ml = bytes.length * 8
  const withOne = bytes.length + 1
  const zeroPad = (withOne % 64 <= 56) ? (56 - withOne % 64) : (64 + 56 - withOne % 64)
  const total = withOne + zeroPad + 8
  const buf = new Uint8Array(total)
  buf.set(bytes); buf[bytes.length] = 0x80
  const dv = new DataView(buf.buffer)
  dv.setUint32(total - 8, Math.floor(ml / 0x100000000), false)
  dv.setUint32(total - 4, ml >>> 0, false)
  let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0
  const w = new Uint32Array(80)
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false)
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1)
    let a = h0, b = h1, c = h2, d = h3, e = h4
    for (let i = 0; i < 80; i++) {
      let f, k
      if (i < 20) { f = (b & c) | ((~b) & d); k = 0x5A827999 }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1 }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC }
      else { f = b ^ c ^ d; k = 0xCA62C1D6 }
      const tmp = (rotl(a, 5) + f + e + k + w[i]) >>> 0
      e = d; d = c; c = rotl(b, 30); b = a; a = tmp
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0
  }
  const out = new Uint8Array(20); const odv = new DataView(out.buffer)
  odv.setUint32(0, h0, false); odv.setUint32(4, h1, false); odv.setUint32(8, h2, false); odv.setUint32(12, h3, false); odv.setUint32(16, h4, false)
  return out
}
function mgf1(seed, len) {
  const out = new Uint8Array(len); let off = 0, counter = 0
  while (off < len) {
    const c = new Uint8Array(4); new DataView(c.buffer).setUint32(0, counter, false)
    const h = sha1(concat(seed, c))
    const n = Math.min(20, len - off); out.set(h.subarray(0, n), off); off += n; counter++
  }
  return out
}

// ---------- RSA-OAEP encrypt (SHA-1) ----------
function parseSPKI(pemB64) {
  const der = b642bytes(pemB64)
  function readLen(arr, pos) { let l = arr[pos++]; if (l & 0x80) { const n = l & 0x7f; l = 0; for (let i = 0; i < n; i++) l = (l << 8) | arr[pos++] } return { len: l, pos } }
  // outer SEQUENCE
  let p = 0; p++ // tag
  let r = readLen(der, p); p = r.pos
  // AlgorithmIdentifier SEQUENCE
  p++ // tag
  r = readLen(der, p); p = r.pos + r.len
  // BIT STRING
  p++ // tag 0x03
  r = readLen(der, p); p = r.pos
  p++ // unused bits
  // inner SEQUENCE (RSAPublicKey)
  p++ // tag 0x30
  r = readLen(der, p); p = r.pos
  // INTEGER n
  p++ // tag 0x02
  r = readLen(der, p); p = r.pos
  let nRaw = der.subarray(p, p + r.len); p += r.len
  if (nRaw.length > 1 && nRaw[0] === 0) nRaw = nRaw.subarray(1)
  // INTEGER e
  p++ // tag 0x02
  r = readLen(der, p); p = r.pos
  const eRaw = der.subarray(p, p + r.len)
  function toBig(arr) { let x = 0n; for (let i = 0; i < arr.length; i++) x = (x << 8n) | BigInt(arr[i]); return x }
  return { n: toBig(nRaw), e: toBig(eRaw), k: nRaw.length }
}
function i2osp(x, len) { const out = new Uint8Array(len); for (let i = len - 1; i >= 0; i--) { out[i] = Number(x & 0xffn); x >>= 8n } return out }
function os2ip(arr) { let x = 0n; for (let i = 0; i < arr.length; i++) x = (x << 8n) | BigInt(arr[i]); return x }
function modpow(b, e, m) { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n } return r }
function rsaOaepEncrypt(pemB64, msgBytes) {
  const { n, e, k } = parseSPKI(pemB64)
  const hLen = 20, lHash = sha1('')
  const pLen = k - msgBytes.length - 2 * hLen - 2
  if (pLen < 0) throw new Error('RSA message too long')
  const db = concat(concat(lHash, new Uint8Array(pLen)), concat(new Uint8Array([1]), msgBytes))
  const seed = new Uint8Array(hLen); for (let i = 0; i < hLen; i++) seed[i] = Math.floor(Math.random() * 256)
  const dbMask = mgf1(seed, k - hLen - 1)
  const maskedDB = new Uint8Array(db.length); for (let i = 0; i < db.length; i++) maskedDB[i] = db[i] ^ dbMask[i]
  const seedMask = mgf1(maskedDB, hLen)
  const maskedSeed = new Uint8Array(hLen); for (let i = 0; i < hLen; i++) maskedSeed[i] = seed[i] ^ seedMask[i]
  const em = concat(concat(new Uint8Array([0]), maskedSeed), maskedDB)
  return i2osp(modpow(os2ip(em), e, n), k)
}

// ---------- AES block cipher (支持 128/192/256) ----------
const AES = (function () {
  const SBOX = [], INV_SBOX = [], SUB_MIX_0=[], SUB_MIX_1=[], SUB_MIX_2=[], SUB_MIX_3=[]
  ;(function () {
    const d = []
    for (let i = 0; i < 256; i++) d[i] = i < 128 ? (i << 1) : ((i << 1) ^ 0x11b)
    let x = 0, xi = 0
    for (let i = 0; i < 256; i++) {
      let sx = xi ^ (xi << 1) ^ (xi << 2) ^ (xi << 3) ^ (xi << 4)
      sx = (sx >>> 8) ^ (sx & 0xff) ^ 0x63
      SBOX[x] = sx; INV_SBOX[sx] = x
      const x2 = d[x], x4 = d[x2], x8 = d[x4]
      let t = (d[sx] * 0x101) ^ (sx * 0x1010100)
      SUB_MIX_0[x] = (t << 24) | (t >>> 8); SUB_MIX_1[x] = (t << 16) | (t >>> 16)
      SUB_MIX_2[x] = (t << 8) | (t >>> 24); SUB_MIX_3[x] = t
      if (x === 0) { x = xi = 1 } else { x = x2 ^ d[d[d[x8 ^ x2]]]; xi ^= d[d[xi]] }
    }
  })()
  const RCON = [0x00,0x01,0x02,0x04,0x08,0x10,0x20,0x40,0x80,0x1b,0x36,0x6c,0xd8,0xab,0x4d]
  function keySchedule(key) {
    const Nc = 4, Nk = key.length / 4, Nr = Nk + 6
    const W = []
    for (let i = 0; i < Nk; i++) W[i] = (key[4*i]<<24)|(key[4*i+1]<<16)|(key[4*i+2]<<8)|key[4*i+3]
    for (let i = Nk; i < Nc*(Nr+1); i++) {
      let t = W[i-1]
      if (i % Nk === 0) {
        t = ((SBOX[(t>>>16)&255]<<24)|(SBOX[(t>>>8)&255]<<16)|(SBOX[t&255]<<8)|SBOX[t>>>24]) ^ (RCON[i/Nk]<<24)
      } else if (Nk > 6 && i % Nk === 4) {
        t = ((SBOX[t>>>24]<<24)|(SBOX[(t>>>16)&255]<<16)|(SBOX[(t>>>8)&255]<<8)|SBOX[t&255])
      }
      W[i] = (W[i-Nk] ^ t) >>> 0
    }
    return { W, Nr }
  }
  function encryptBlock(block, ks) {
    const { W, Nr } = ks
    let s0 = block[0]^W[0], s1 = block[1]^W[1], s2 = block[2]^W[2], s3 = block[3]^W[3]
    let k = 4
    for (let round = 1; round < Nr; round++) {
      const t0 = SUB_MIX_0[s0>>>24]^SUB_MIX_1[(s1>>>16)&255]^SUB_MIX_2[(s2>>>8)&255]^SUB_MIX_3[s3&255]^W[k++]
      const t1 = SUB_MIX_0[s1>>>24]^SUB_MIX_1[(s2>>>16)&255]^SUB_MIX_2[(s3>>>8)&255]^SUB_MIX_3[s0&255]^W[k++]
      const t2 = SUB_MIX_0[s2>>>24]^SUB_MIX_1[(s3>>>16)&255]^SUB_MIX_2[(s0>>>8)&255]^SUB_MIX_3[s1&255]^W[k++]
      const t3 = SUB_MIX_0[s3>>>24]^SUB_MIX_1[(s0>>>16)&255]^SUB_MIX_2[(s1>>>8)&255]^SUB_MIX_3[s2&255]^W[k++]
      s0=t0;s1=t1;s2=t2;s3=t3
    }
    const f0=((SBOX[s0>>>24]<<24)|(SBOX[(s1>>>16)&255]<<16)|(SBOX[(s2>>>8)&255]<<8)|SBOX[s3&255])^W[k++]
    const f1=((SBOX[s1>>>24]<<24)|(SBOX[(s2>>>16)&255]<<16)|(SBOX[(s3>>>8)&255]<<8)|SBOX[s0&255])^W[k++]
    const f2=((SBOX[s2>>>24]<<24)|(SBOX[(s3>>>16)&255]<<16)|(SBOX[(s0>>>8)&255]<<8)|SBOX[s1&255])^W[k++]
    const f3=((SBOX[s3>>>24]<<24)|(SBOX[(s0>>>16)&255]<<16)|(SBOX[(s1>>>8)&255]<<8)|SBOX[s2&255])^W[k++]
    return [f0,f1,f2,f3]
  }
  function wordsToBlock(w){const o=new Uint8Array(16);for(let i=0;i<4;i++){o[4*i]=(w[i]>>>24)&255;o[4*i+1]=(w[i]>>>16)&255;o[4*i+2]=(w[i]>>>8)&255;o[4*i+3]=w[i]&255}return o}
  function blockToWords(b){const w=[];for(let i=0;i<4;i++)w.push((b[4*i]<<24)|(b[4*i+1]<<16)|(b[4*i+2]<<8)|b[4*i+3]);return w}
  return { keySchedule, encryptBlock, wordsToBlock, blockToWords }
})()

// ---------- GCM ----------
function gfMul(x, y) {
  let z = 0n, v = y
  for (let i = 0; i < 128; i++) {
    if ((x >> BigInt(127 - i)) & 1n) z ^= v
    if (v & 1n) v = (v >> 1n) ^ 0xe1000000000000000000000000000000n
    else v >>= 1n
  }
  return z
}
function ghash(H, data) {
  let y = 0n
  for (let i = 0; i < data.length; i += 16) {
    const blk = new Uint8Array(16); blk.set(data.subarray(i, i + 16))
    y = gfMul(y ^ os2ip(blk), H)
  }
  return i2osp(y, 16)
}
function aesGcmEncrypt(key, iv, plaintext, aad) {
  const ks = AES.keySchedule(key)
  const H = os2ip(AES.wordsToBlock(AES.encryptBlock([0,0,0,0], ks)))
  // J0 = IV(12) || 0x00000001
  const J0 = new Uint8Array(16); J0.set(iv); J0[15] = 1
  // CTR 加密：从 inc32(J0) 开始
  const ct = new Uint8Array(plaintext.length)
  let counter = new Uint8Array(J0)
  for (let off = 0; off < plaintext.length; off += 16) {
    inc32(counter)
    const s = AES.wordsToBlock(AES.encryptBlock(AES.blockToWords(counter), ks))
    const n = Math.min(16, plaintext.length - off)
    for (let i = 0; i < n; i++) ct[off + i] = plaintext[off + i] ^ s[i]
  }
  // GHASH(AAD || pad || CT || pad || [len(AAD)]64 || [len(CT)]64)
  const aadPad = new Uint8Array(Math.ceil(aad.length / 16) * 16); aadPad.set(aad)
  const ctPad = new Uint8Array(Math.ceil(ct.length / 16) * 16); ctPad.set(ct)
  const lens = new Uint8Array(16); const dv = new DataView(lens.buffer)
  dv.setUint32(0, Math.floor(aad.length * 8 / 0x100000000), false); dv.setUint32(4, (aad.length * 8) >>> 0, false)
  dv.setUint32(8, Math.floor(ct.length * 8 / 0x100000000), false); dv.setUint32(12, (ct.length * 8) >>> 0, false)
  const S = ghash(H, concat(concat(concat(aadPad, ctPad), lens), new Uint8Array(0)))
  const ej0 = AES.wordsToBlock(AES.encryptBlock(AES.blockToWords(J0), ks))
  const tag = new Uint8Array(16); for (let i = 0; i < 16; i++) tag[i] = S[i] ^ ej0[i]
  return { ct, tag }
}
function aesGcmDecrypt(key, iv, ctWithTag, aad) {
  const tag = ctWithTag.subarray(ctWithTag.length - 16)
  const ct = ctWithTag.subarray(0, ctWithTag.length - 16)
  const ks = AES.keySchedule(key)
  const H = os2ip(AES.wordsToBlock(AES.encryptBlock([0,0,0,0], ks)))
  const J0 = new Uint8Array(16); J0.set(iv); J0[15] = 1
  const pt = new Uint8Array(ct.length)
  let counter = new Uint8Array(J0)
  for (let off = 0; off < ct.length; off += 16) {
    inc32(counter)
    const s = AES.wordsToBlock(AES.encryptBlock(AES.blockToWords(counter), ks))
    const n = Math.min(16, ct.length - off)
    for (let i = 0; i < n; i++) pt[off + i] = ct[off + i] ^ s[i]
  }
  const aadPad = new Uint8Array(Math.ceil(aad.length / 16) * 16); aadPad.set(aad)
  const ctPad = new Uint8Array(Math.ceil(ct.length / 16) * 16); ctPad.set(ct)
  const lens = new Uint8Array(16); const dv = new DataView(lens.buffer)
  dv.setUint32(0, Math.floor(aad.length * 8 / 0x100000000), false); dv.setUint32(4, (aad.length * 8) >>> 0, false)
  dv.setUint32(8, Math.floor(ct.length * 8 / 0x100000000), false); dv.setUint32(12, (ct.length * 8) >>> 0, false)
  const S = ghash(H, concat(concat(aadPad, ctPad), lens))
  const ej0 = AES.wordsToBlock(AES.encryptBlock(AES.blockToWords(J0), ks))
  const calctag = new Uint8Array(16); for (let i = 0; i < 16; i++) calctag[i] = S[i] ^ ej0[i]
  for (let i = 0; i < 16; i++) if (calctag[i] !== tag[i]) throw new Error('GCM tag mismatch')
  return pt
}
function inc32(counter) {
  const dv = new DataView(counter.buffer, counter.byteOffset, counter.byteLength)
  let v = dv.getUint32(12, false); v = (v + 1) >>> 0; dv.setUint32(12, v, false)
}



return { sha1, rsaOaepEncrypt, aesGcmEncrypt, aesGcmDecrypt, b642bytes, bytes2b64, concat, utf8Bytes };
})()



// ===================== 通用工具 =====================
function safeJson(str, fb) {
    try { if (str && typeof str === 'object') return str; return JSON.parse(str) } catch (e) { return fb }
}
function queryParam(qs, key) {
    const m = String(qs || '').match(new RegExp('(?:^|&)' + key + '=([^&#]*)', 'i'))
    if (!m) return ''
    try { return decodeURIComponent(m[1]) } catch (e) { return m[1] }
}
function qsObj(qs) {
    const out = {}
    String(qs || '').split('&').forEach(kv => {
        const i = kv.indexOf('=')
        if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1)
    })
    return out
}
function normalizePic(p) {
    p = String(p || '')
    if (p.indexOf('//') === 0) return 'https:' + p
    if (/^http:/.test(p)) return 'https:' + p.slice(5)
    return p
}
function cleanTitle(t) {
    return String(t || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim()
}
const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
function cnNum(s) {
    if (!s) return NaN
    if (/^\d+$/.test(s)) return parseInt(s, 10)
    let total = 0, cur = 0
    for (let i = 0; i < s.length; i++) {
        const ch = s.charAt(i)
        if (CN_DIGITS[ch] !== undefined) cur = CN_DIGITS[ch]
        else if (ch === '十' || ch === '廿') { total += (cur || 1) * 10; cur = 0 }
        else if (ch === '百') { total += (cur || 1) * 100; cur = 0 }
        else return NaN
    }
    return total + cur
}
function numOf(s) {
    const t = String(s || '').replace(/^\s+|\s+$/g, '').replace(/[《》【】()（）]/g, '')
    const CN = '[0-9零〇一二两三四五六七八九十百廿]+'
    let m = t.match(new RegExp('第\\s*(' + CN + ')\\s*[集话极回部]'))
    if (m) { const n = cnNum(m[1]); if (!isNaN(n)) return n }
    m = t.match(new RegExp('(' + CN + ')\\s*[集话]'))
    if (m) { const n = cnNum(m[1]); if (!isNaN(n)) return n }
    m = t.match(new RegExp('第\\s*(' + CN + ')'))
    if (m) { const n = cnNum(m[1]); if (!isNaN(n)) return n }
    m = t.match(/\d+/)
    return m ? parseInt(m[0], 10) : 99999
}
const isId = (s) => /^[A-Za-z0-9]+$/.test(String(s || ''))

// 从各种响应形态里抽真实媒体直链；抽不到返回空串（绝不返回 HTML）
function pickDirectUrl(data) {
    if (!data) return ''
    const s = (typeof data === 'string') ? data : JSON.stringify(data)
    if (/^\s*https?:\/\//i.test(s) && /\.(m3u8|mp4)(?:\?|$)/i.test(s)) return s.trim()
    let m = s.match(/https?:\/\/[^\\"'<>\s]+?\.(?:m3u8|mp4)(?:\\?[^\\"'<>\s]*)?/i)
    if (m) return m[0].replace(/\\\//g, '/').replace(/&amp;/g, '&')
    try {
        const j = typeof data === 'object' ? data : JSON.parse(s)
        const cand = [j.url, j.m3u8, j.playUrl, j.data && j.data.url, j.data && j.data.m3u8]
        for (const c of cand) if (c && /^https?:\/\//i.test(c) && /\.(m3u8|mp4)(?:\?|$)/i.test(c)) return c
    } catch (e) { }
    return ''
}

// ===================== 平台识别与链接规范化 =====================
function detectPlatform(text) {
    const s = String(text || '')
    return /v\.qq\.com|qq\.com\/x\/cover/i.test(s) ? 'tx' : ''
}

// 统一入口：从任意文本（含分享文案）提取规范化腾讯链接
function normalizeLink(text) {
    const s = String(text || '')
    return detectPlatform(s) === 'tx' ? txNormalize(s) : null
}

// --------------------- 腾讯 ---------------------
function txCoverLink(cid, vid) { return vid ? 'https://v.qq.com/x/cover/' + cid + '/' + vid + '.html' : 'https://v.qq.com/x/cover/' + cid + '/' }
function txNormalize(text) {
    const s = String(text || '')
    let m = s.match(/https?:\/\/(?:m\.)?v\.qq\.com\/x\/cover\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)\.html/i)
    if (m) return { p: 'tx', link: txCoverLink(m[1], m[2]), cid: m[1], vid: m[2] }
    // 单集分享页：https://v.qq.com/x/page/{vid}.html （只有 vid，可反查 cid）
    m = s.match(/https?:\/\/(?:m\.)?v\.qq\.com\/x\/page\/([A-Za-z0-9]+)\.html/i)
    if (m) return { p: 'tx', link: 'https://m.v.qq.com/x/m/play?vid=' + m[1], cid: '', vid: m[1] }
    // 只有 cid 的剧集页
    m = s.match(/https?:\/\/(?:m\.)?v\.qq\.com\/x\/cover\/([A-Za-z0-9]+)(?:\/?\.html|\/|$|\?)/i)
    if (m) return { p: 'tx', link: 'https://v.qq.com/x/cover/' + m[1] + '/', cid: m[1], vid: '' }
    m = s.match(/https?:\/\/(?:m\.)?v\.qq\.com\/[^\s"'<>]*\?([^\s"'<>#]+)/i)
    if (m) {
        const cid = queryParam(m[1], 'cid'), vid = queryParam(m[1], 'vid')
        if (isId(cid) && isId(vid)) return { p: 'tx', link: txCoverLink(cid, vid), cid, vid }
        if (isId(cid)) return { p: 'tx', link: 'https://v.qq.com/x/cover/' + cid + '/', cid, vid: '' }
        if (isId(vid)) return { p: 'tx', link: 'https://m.v.qq.com/x/m/play?vid=' + vid, cid: '', vid }
    }
    return null
}
function txParseIds(link) {
    const s = String(link || '')
    let m = s.match(/\/x\/cover\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)\.html/i)
    if (m) return { cid: m[1], vid: m[2] }
    m = s.match(/\/x\/cover\/([A-Za-z0-9]+)\/(?:\.html|$|\?)/i)
    if (m) return { cid: m[1], vid: '' }
    const qs = s.split('?')[1]
    const cid = queryParam(qs, 'cid'), vid = queryParam(qs, 'vid')
    return (isId(cid) || isId(vid)) ? { cid, vid } : { cid: '', vid: '' }
}
function txPagePostData(cid, vid, extraQs) {
    const pp = {
        req_from: 'web_vsite', new_mark_label_enabled: '1', cid: cid, vid: vid || '',
        is_pc_new_detail_page: '0', is_from_web_flyflow: '1', lid: ''
    }
    if (extraQs) {
        const q = typeof extraQs === 'string' ? qsObj(extraQs) : extraQs
        for (const k in q) pp[k] = q[k]
    }
    return {
        page_params: pp,
        page_bypass_params: {
            params: { caller_id: '3000010', platform_id: '2' }, scene: 'desk_detail',
            app_version: '', abtest_bypass_id: '8a43d522df123dd1'
        },
        page_context: {}
    }
}
async function txFetchCards(cid, vid, extraQs) {
    try {
        const resp = await $fetch.post(PAGE_URL, JSON.stringify(txPagePostData(cid, vid, extraQs)), { headers: PB_HEADERS })
        return (safeJson(resp.data, {}).data || {}).CardList || []
    } catch (e) { return [] }
}
function txEpisodeCard(cards) {
    return (cards || []).find(c => c.type === 'pc_web_episode_list') || null
}
function txCollectEpisodes(ep) {
    const list = [], seen = {}
    if (!ep || !ep.children_list) return list
    for (const key in ep.children_list) {
        const node = ep.children_list[key]
        if (!node.cards || !Array.isArray(node.cards)) continue
        node.cards.forEach(c => {
            const p = c.params || {}
            if (!p.vid || !p.play_title || seen[p.vid]) return
            if (String(p.is_trailer) === '1') return
            if (/(预告|花絮|彩蛋|速看|幕后|独家策划|会员专享)/.test(p.play_title)) return
            seen[p.vid] = 1
            list.push({ name: String(p.play_title), vid: p.vid })
        })
    }
    return list
}
function txEpisodeTabs(ep) {
    if (!ep || !ep.params || !ep.params.tabs) return []
    try {
        const t = (typeof ep.params.tabs === 'string') ? JSON.parse(ep.params.tabs) : ep.params.tabs
        return (t || []).map(x => x.page_context).filter(Boolean)
    } catch (e) { return [] }
}
// 从详情页卡片抽剧名（优先 pc_introduction，其次选集标题去集数）
function txCardTitle(cards, vid) {
    const intro = (cards || []).find(c => c.type === 'pc_introduction')
    const children = (intro && intro.children_list) || {}
    for (const k in children) {
        const cc = (children[k] && children[k].cards) || []
        for (const c of cc) {
            const p = c.params || {}
            if (p.title) return String(p.title).trim()
        }
    }
    if (intro && intro.params && intro.params.mod_title) return String(intro.params.mod_title).trim()
    const eps = txCollectEpisodes(txEpisodeCard(cards))
    const hit = eps.find(e => e.vid === vid) || eps[0]
    return hit ? String(hit.name).replace(/\s*第\s*\d+\s*集.*$/, '').trim() : ''
}
function txCidFromCards(cards) {
    const tabs = txEpisodeTabs(txEpisodeCard(cards))
    for (const qs of tabs) {
        const cid = queryParam(qs, 'cid')
        if (isId(cid)) return cid
    }
    return ''
}
// 只有 vid 的链接 → 反查剧集 cid 与剧名（用于粘贴第1集链接展开全剧集）
async function txCidFromVid(vid) {
    if (!vid) return { cid: '', name: '' }
    const cards = await txFetchCards('', vid)
    const name = txCardTitle(cards, vid)
    let cid = txCidFromCards(cards)
    if (!cid) {
        try {
            const r = await $fetch.get('https://vv.video.qq.com/getinfo?vids=' + encodeURIComponent(vid) +
                '&platform=101001&charge=0&otype=json', { headers: { 'User-Agent': UA, 'Referer': 'https://v.qq.com/' } })
            const m = String(r.data || '').match(/"cid"\s*:\s*"([A-Za-z0-9]+)"/)
            if (m) cid = m[1]
        } catch (e) { }
    }
    return { cid, name }
}
// 校验 cid 是否真有剧集列表：true=有剧集，false=确认无剧集（切片/UGC），null=网络不确定
async function txSeriesCheck(cid, vid) {
    try {
        const resp = await $fetch.post(PAGE_URL, JSON.stringify(txPagePostData(cid, vid || '')), { headers: PB_HEADERS })
        const j = safeJson(resp.data, null)
        // 无效 cid 返回 {"ret":0,"msg":""} 无 data；限流返回 ret!=0 则不误删
        if (!j || !j.data) return (j && j.ret === 0) ? false : null
        const list = j.data.CardList
        if (!Array.isArray(list)) return false
        return txCollectEpisodes(txEpisodeCard(list)).length > 0 ? true : false
    } catch (e) { return null }
}
async function txMeta(cid, vid) {
    if (!cid && !vid) return { name: '', eps: [] }
    const cards = await txFetchCards(cid, vid)
    const eps = txCollectEpisodes(txEpisodeCard(cards))
    return { name: txCardTitle(cards, vid), cid: txCidFromCards(cards) || cid, eps }
}
async function txEpisodes(cid, vid, fallbackName) {
    const firstCards = await txFetchCards(cid, vid)
    const ep0 = txEpisodeCard(firstCards)
    let eps = txCollectEpisodes(ep0)
    const tabs = txEpisodeTabs(ep0)
    if (tabs.length > 1) {
        const seen = {}
        eps.forEach(e => { seen[e.vid] = 1 })
        for (const qs of tabs) {
            const cards = await txFetchCards(cid, vid, qs)
            const more = txCollectEpisodes(txEpisodeCard(cards))
            let added = 0
            for (const e of more) {
                if (seen[e.vid]) continue
                seen[e.vid] = 1; eps.push(e); added++
            }
            if (!added && eps.length > 30) break
        }
    }
    // 腾讯偶发标题错写（如第29集写成「第2集-神通对决」，夹在第28、30集之间）：
    // 仅当某项与前后邻居均差 >5 且两个邻居连续时，按邻居均值纠正，不触碰正常番外
    if (eps.length >= 10) {
        for (let i = 1; i < eps.length - 1; i++) {
            const a = numOf(eps[i - 1].name), b = numOf(eps[i].name), c = numOf(eps[i + 1].name)
            if (a > 90000 || b > 90000 || c > 90000) continue
            if (Math.abs(b - a) > 5 && Math.abs(b - c) > 5 && Math.abs(a - c) <= 3) {
                eps[i] = Object.assign({}, eps[i], { _fix: Math.round((a + c) / 2) })
            }
        }
    }
    const epNum = e => e._fix || numOf(e.name)
    eps.sort((a, b) => epNum(a) - epNum(b))
    const tracks = eps.map(e => ({ name: e.name,
        ext: { t: 'play', p: 'tx', url: txCoverLink(cid, e.vid), link: txCoverLink(cid, e.vid), name: e.name } }))
    if (!tracks.length && vid) tracks.push({ name: fallbackName || '正片',
        ext: { t: 'play', p: 'tx', url: txCoverLink(cid, vid), link: txCoverLink(cid, vid), name: fallbackName || '正片' } })
    return tracks
}

// 腾讯：麒麟两步解析，每轮重新取 token 应对上游轮换/限流
async function txResolveOnce(link) {
    const r1 = await $fetch.get(QILIN + '/?url=' + encodeURIComponent(link), { headers: { 'User-Agent': UA } })
    const body1 = String(r1.data || '')
    const mm = body1.match(/apiToken:\s*"([^"]+)"/)
    if (!mm) {
        const rate = /访问频繁|too many|429|频率/i.test(body1)
        const e = new Error(rate ? '解析站限流，稍后重试' : '无法获取解析令牌（站点结构可能已变更）')
        e.kind = rate ? 'ratelimit' : 'structure'
        throw e
    }
    const r2 = await $fetch.get(QILIN + '/api/resolve.php?token=' + encodeURIComponent(mm[1]),
        { headers: { 'User-Agent': UA, 'Referer': QILIN + '/' } })
    const j = safeJson(r2.data, {})
    if (j.code === 200 && j.url) return j.url
    const e = new Error('解析失败：' + (j.msg || ('code=' + j.code)))
    e.kind = 'transient'
    throw e
}
async function txResolve(link) {
    let last = null
    const delays = [600, 1200, 2000, 3000, 4000]
    for (let i = 0; i < 6; i++) {
        try { return await txResolveOnce(link) } catch (e) {
            last = e
            if (i < delays.length) await new Promise(r => setTimeout(r, delays[i]))
        }
    }
    throw last
}

// 789 解析：返回真正 TS 视频流 m3u8（麒麟返回的是图片伪装分片，无画面）
// 链路：GET jiexi.php 取 config(url/time/key) → POST api.php 取 AES 密文 → 解密
async function txResolve789Once(link) {
    const r1 = await $fetch.get(JIEXI789 + '/jiexi.php?url=' + encodeURIComponent(link),
        { headers: { 'User-Agent': UA } })
    const html = String(r1.data || '')
    const getCfg = (k) => { const m = html.match(new RegExp('"' + k + '":"([^"]*)"')); return m ? m[1] : '' }
    const cfg = { url: getCfg('url'), time: getCfg('time'), key: getCfg('key') }
    if (!cfg.url || !cfg.time || !cfg.key) {
        const e = new Error('789 未返回解析参数（链接可能未收录）'); e.kind = 'unsupported'; throw e
    }
    // POST api.php（form-urlencoded）
    const form = 'url=' + encodeURIComponent(cfg.url) + '&time=' + encodeURIComponent(cfg.time) + '&key=' + encodeURIComponent(cfg.key)
    const r2 = await $fetch.post(JIEXI789 + '/api.php', form,
        { headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded', 'Referer': JIEXI789 + '/' } })
    const j = safeJson(r2.data, {})
    if (String(j.code) !== '200' || !j.url) {
        const e = new Error('789 解析失败：' + (j.msg || ('code=' + j.code))); e.kind = 'transient'; throw e
    }
    // AES-CBC 解密（key/iv 固定）
    let m3u8 = ''
    try {
        m3u8 = AES.decrypt(j.url, 'ARTPLAYERliUlanG', 'ArtplayerliUlanG')
    } catch (e) { }
    if (!/^https?:\/\//i.test(m3u8)) {
        const e = new Error('789 解密失败'); e.kind = 'structure'; throw e
    }
    return m3u8.replace(/http:\/\//g, 'https://')
}
async function txResolve789(link) {
    let last = null
    for (let i = 0; i < 4; i++) {
        try { return await txResolve789Once(link) } catch (e) {
            last = e
            if (e.kind === 'unsupported') break // 未收录不重试
            if (i < 3) await new Promise(r => setTimeout(r, 500 * (i + 1)))
        }
    }
    throw last
}


// --------------------- BFQ 安全隧道（H.264，XPTV 可播）---------------------
const BFQ_BASE = 'https://art.txnp.cn'
function bfqRandBytes(n) {
    const a = new Uint8Array(n)
    for (let i = 0; i < n; i++) a[i] = Math.floor(Math.random() * 256)
    return a
}
function bfqNonce32() {
    const a = bfqRandBytes(16), s = []
    for (let i = 0; i < a.length; i++) s.push(a[i].toString(16).padStart(2, '0'))
    return s.join('')
}
// 稳健 base64 解码（去空白/换行，兼容 URL-safe）
const BFQ_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function bfqB64ToBytes(str) {
    // 纯 JS base64 解码（不依赖 atob），逐 4 字符一组，按填充裁剪输出
    let s = String(str || '').replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/')
    while (s.length % 4) s += '='
    const out = []
    for (let i = 0; i < s.length; i += 4) {
        const c1 = BFQ_B64.indexOf(s[i]), c2 = BFQ_B64.indexOf(s[i + 1])
        const c3 = s[i + 2] === '=' ? -1 : BFQ_B64.indexOf(s[i + 2])
        const c4 = s[i + 3] === '=' ? -1 : BFQ_B64.indexOf(s[i + 3])
        if (c1 < 0 || c2 < 0) break
        out.push((c1 << 2) | (c2 >> 4))
        if (c3 >= 0) out.push(((c2 & 15) << 4) | (c3 >> 2))
        if (c4 >= 0) out.push(((c3 & 3) << 6) | c4)
    }
    return new Uint8Array(out)
}
function bfqBytesToB64(bytes) {
    return BFQCRYPTO.bytes2b64(bytes)
}
// 把 master playlist 展开为绝对地址的 media playlist（XPTV 内核对相对路径支持不一）
async function bfqExpandM3u8(master) {
    const r = await $fetch.get(master, { headers: { 'User-Agent': UA } })
    const text = String(r.data || '')
    if (!/^#EXTM3U/.test(text)) return master
    const lines = text.split(/\r?\n/)
    const hasVariant = lines.some(l => /^#EXT-X-STREAM-INF/.test(l))
    if (!hasVariant) return master // 已是 media playlist
    const base = master.slice(0, master.lastIndexOf('/') + 1)
    const out = []
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i]
        if (/^#EXT-X-STREAM-INF/.test(l)) {
            // 下一条非注释行是变体地址，转成绝对
            for (let j = i + 1; j < lines.length; j++) {
                const v = lines[j].trim()
                if (v && v[0] !== '#') { out.push(l); out.push(new URL(v, base).href); i = j; break }
            }
        } else if (l.trim() && l.trim()[0] !== '#') {
            out.push(new URL(l.trim(), base).href)
        } else out.push(l)
    }
    return out.join('\n')
}
async function txResolveBfqOnce(link, route) {
    const entrance = BFQ_BASE + '/?url=' + encodeURIComponent(link)
    const r1 = await $fetch.get(entrance, { headers: { 'User-Agent': UA } })
    const html = String(r1.data || '')
    const sess = (html.match(/playerSessionToken\s*=\s*"([^"]+)"/) || [])[1] || ''
    const rsaPubEsc = (html.match(/playerRsaPub\s*=\s*"([\s\S]*?)"/) || [])[1] || ''
    const ts = (html.match(/playerApiTs\s*=\s*([0-9]+)/) || [])[1] || '0'
    const sign = (html.match(/playerApiSign\s*=\s*"([^"]+)"/) || [])[1] || ''
    if (!sess || !rsaPubEsc || !sign) {
        const e = new Error('BFQ 页面参数缺失'); e.kind = 'structure'; throw e
    }
    const pem = rsaPubEsc.replace(/\\n/g, '').replace(/-----BEGIN PUBLIC KEY-----/g, '')
        .replace(/-----END PUBLIC KEY-----/g, '').replace(/\s+/g, '')
    const nonce = bfqNonce32()
    const params = {
        referrer: '', referrer_state: 'missing', in_iframe: '0',
        parent_origin: '', parent_origin_state: 'top_level',
        ancestor_origin: '', ancestor_origin_state: 'top_level',
        entrance: entrance, url: link, load_sequence: 1,
        player_session: sess, request_nonce: nonce,
        _ts: parseInt(ts, 10), _sign: sign
    }
    // BFQ 播放器支持线路切换（默认 / 4K / 4K2），默认线路降级时可换线路取稳定源
    if (route) params.route = route
    const aesKey = bfqRandBytes(32), iv = bfqRandBytes(12)
    const keyIv = new Uint8Array(44); keyIv.set(aesKey, 0); keyIv.set(iv, 32)
    const ekey = BFQCRYPTO.rsaOaepEncrypt(pem, keyIv)
    const pb = BFQCRYPTO.utf8Bytes(JSON.stringify(params))
    const g = BFQCRYPTO.aesGcmEncrypt(aesKey, iv, pb, new Uint8Array(0))
    const payload = new Uint8Array(g.ct.length + g.tag.length)
    payload.set(g.ct, 0); payload.set(g.tag, g.ct.length)
    const form = 'player_session=' + encodeURIComponent(sess) +
        '&request_nonce=' + encodeURIComponent(nonce) +
        '&ekey=' + encodeURIComponent(bfqBytesToB64(ekey)) +
        '&payload=' + encodeURIComponent(bfqBytesToB64(payload))
    const r2 = await $fetch.post(BFQ_BASE + '/index.php?action=parse_video', form,
        { headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'Referer': '' } })
    const respText = String(r2.data || '')
    let j
    if (respText.trim()[0] === '{') j = safeJson(respText, {})
    else {
        const rb = bfqB64ToBytes(respText)
        if (rb.length <= 28) { const e = new Error('BFQ 响应异常'); e.kind = 'structure'; throw e }
        const dec = BFQCRYPTO.aesGcmDecrypt(aesKey, rb.subarray(0, 12), rb.subarray(12), new Uint8Array(0))
        let ds = ''; for (let i = 0; i < dec.length; i++) ds += String.fromCharCode(dec[i])
        j = safeJson(ds, {})
    }
    if (String(j.code) !== '200' || !j.url || !/^https?:\/\//i.test(j.url)) {
        const e = new Error('BFQ 线路[' + (route || '默认') + ']解析失败：' + (j.msg || j.code)); e.kind = 'route_retry'; throw e
    }
    let m3u8 = j.url.replace(/http:\/\//g, 'https://')
    // 注：omts.tc.qq.com / defaultts.tc.qq.com 是腾讯官方 H.264 直源（非 HEVC），XPTV 可播；
    // 4K / 4K2 线路反而常返回 HEVC，故默认线路优先，仅在解析失败时才切线路。
    // v20270102 修复：master 含 #EXT-X-STREAM-INF + 相对路径，部分 XPTV 内核跟随相对路径会加载异常；
    // txFinalM3u8 会尝试展开为绝对 media playlist URL，沙箱无法 GET 该 CDN 时自动回退原 master。
    // 仅 master（index.m3u8）才 GET 展开为绝对 media playlist，避免对已是 media 的地址多发一次请求；
    // 沙箱访问该 CDN 失败时 txFinalM3u8 自动回退原 master
    return /\/index\.m3u8(?:\?|$)/i.test(m3u8) ? await txFinalM3u8(m3u8) : m3u8
}
async function txResolveBfq(link) {
    let last = null
    const routes = ['', '4K', '4K2']
    for (let ri = 0; ri < routes.length; ri++) {
        const route = routes[ri]
        for (let i = 0; i < 3; i++) {
            try { return await txResolveBfqOnce(link, route) } catch (e) {
                last = e
                // v20270102: 单次页面参数结构异常不再直接放弃，继续尝试 4K / 4K2 线路
                if (i < 2) await new Promise(r => setTimeout(r, 250 * (i + 1)))
            }
        }
    }
    throw last
}

// --------------------- 仅凡人修仙传：937 片库 H.264 兜底 ---------------------
// 该剧中大量腾讯 vid 未被 BFQ 收录、789 首分片约 80% 超时，PC 端臻享解析按剧名+集数取片库所以每次可播。
// 这里只为凡人修仙传启用等价的公开片库兜底，其他剧集完全保持原有 BFQ → 789 → 麒麟链路。
const JX937 = 'https://jx.937937.online'
function tx937Name(s) { return String(s || '').replace(/^[《\s]+|[》\s]+$/g, '').replace(/\s+/g, '') }
function tx937Pick(cands, want) {
    const w = tx937Name(want)
    if (!w || !Array.isArray(cands)) return null
    let best = null, bestScore = -1
    for (let i = 0; i < cands.length; i++) {
        const c = cands[i]
        const t = tx937Name(c && c.title)
        if (!t) continue
        let sc = 0
        if (t === w) sc = 100
        else if (t.indexOf(w) === 0 && t.length <= w.length + 4) sc = 70
        else if (w.indexOf(t) === 0) sc = 60
        else if (t.indexOf(w) >= 0) sc = 30
        if (sc <= 0) continue
        if (/动漫|动画/.test(c.categoryName || '')) sc += 3
        if (c.matches_source) sc += 2
        if (sc > bestScore) { bestScore = sc; best = c }
    }
    return best
}
// master → media 展开仅为尽力而为；XPTV 沙箱若无法 GET 该 CDN，必须原样返回 master URL
async function txFinalM3u8(u) {
    const safe = String(u || '').replace(/http:\/\//g, 'https://')
    if (!/^https?:\/\//i.test(safe)) throw new Error('播放地址无效')
    try {
        const r = await $fetch.get(safe, { headers: { 'User-Agent': UA } })
        const text = String(r.data || '')
        if (!/^\s*#EXTM3U/.test(text)) return safe
        const lines = text.split(/\r?\n/)
        if (!lines.some(l => /^#EXT-X-STREAM-INF/.test(l))) return safe
        for (let i = 0; i < lines.length; i++) {
            if (!/^#EXT-X-STREAM-INF/.test(lines[i])) continue
            for (let j = i + 1; j < lines.length; j++) {
                const v = lines[j].trim()
                if (!v || v[0] === '#') continue
                return /^https?:\/\//i.test(v) ? v.replace(/http:\/\//g, 'https://')
                    : safe.slice(0, safe.lastIndexOf('/') + 1) + v
            }
        }
    } catch (e) { }
    return safe
}
async function txResolve937Once(link, wantName, epNum) {
    let name = tx937Name(wantName)
    let ep = Math.max(1, parseInt(epNum, 10) || 1)
    const info = normalizeLink(link)
    let meta = null
    if (!name || ep <= 1) {
        meta = await txMeta((info && info.cid) || '', (info && info.vid) || '')
        if (!name) name = tx937Name(meta.name)
        if (ep <= 1 && meta.eps && meta.eps.length && info && info.vid) {
            const hit = meta.eps.findIndex(e => e.vid === info.vid)
            if (hit >= 0) ep = hit + 1
        }
    }
    if (!name) throw new Error('937 未获取到剧名')
    const hdr = { 'User-Agent': UA, 'Accept': 'application/json', 'Referer': JX937 + '/' }
    const fetchCands = async (title) => {
        const q = 'action=resolve&url=' + encodeURIComponent(link) + '&title=' + encodeURIComponent(title)
        const r = await $fetch.get(JX937 + '/api.php?' + q, { headers: hdr })
        return { j: safeJson(r.data, {}), q }
    }
    let { j: j1, q: q1 } = await fetchCands(name)
    let pick = tx937Pick(j1.candidates, name)
    if (!pick) {
        // 选集标题常带集号/副标题（如「凡人修仙传元婴开始第一集」），改回标准剧名匹配
        meta = meta || await txMeta((info && info.cid) || '', (info && info.vid) || '')
        const alt = tx937Name(meta.name)
        if (alt && alt !== name) {
            name = alt
            const retry = await fetchCands(name)
            j1 = retry.j; q1 = retry.q
            pick = tx937Pick(j1.candidates, name)
            if (pick && (!epNum || epNum === 99999) && meta.eps && meta.eps.length && info && info.vid) {
                const hit = meta.eps.findIndex(e => e.vid === info.vid)
                if (hit >= 0) ep = hit + 1
            }
        }
    }
    if (!pick) throw new Error('937 片库未找到：' + name)
    const tryEp = async (n) => {
        const q = q1 + '&content_id=' + encodeURIComponent(pick.contentId) + '&episode=' + n
        const r = await $fetch.get(JX937 + '/api.php?' + q, { headers: hdr })
        const j = safeJson(r.data, {})
        return j.stream_url || j.source_url || ''
    }
    let stream = await tryEp(ep)
    if (!/^https?:\/\//i.test(stream) && ep !== 1) stream = await tryEp(1)
    if (!/^https?:\/\//i.test(stream)) throw new Error('937 片库未返回播放地址')
    return txFinalM3u8(stream)
}
async function txResolve937(link, name, ep) {
    let last = null
    for (let i = 0; i < 2; i++) {
        try { return await txResolve937Once(link, name, ep) } catch (e) {
            last = e
            if (i < 1) await new Promise(r => setTimeout(r, 350))
        }
    }
    throw last
}
// 仅识别凡人修仙传（按标题或 cid），不触碰其他剧集
function txIsFanren(info) {
    return /凡人修仙传/.test(String(info && info.name || '')) ||
        /mzc003onbddtsyr/i.test(String((info && info.cid) || '') + ' ' + String((info && info.link) || ''))
}

// --------------------- 腾讯官方免费直源（H.264 MP4，不绕过鉴权）---------------------
// 仅当 getinfo 返回 fvkey（用户有权访问的公开免费内容）时才可拼出直链；VIP 集无 fvkey 直接失败
async function txResolveOfficial(link) {
    const info = txParseIds(link)
    const vid = info && info.vid
    if (!vid) { const e = new Error('官方直源缺少 vid'); e.kind = 'unsupported'; throw e }
    const u = 'https://vv.video.qq.com/getinfo?vids=' + encodeURIComponent(vid) +
        '&platform=101001&charge=0&otype=json&defn=shd'
    const r = await $fetch.get(u, { headers: { 'User-Agent': UA, 'Referer': 'https://v.qq.com/' } })
    const s = String(r.data || '')
    const m = s.match(/QZOutputJson=([\s\S]*);?$/)
    if (!m) { const e = new Error('官方直源响应异常'); e.kind = 'structure'; throw e }
    const j = safeJson(m[1].replace(/;$/, ''), {})
    const vi = ((j.vl || {}).vi || [])[0]
    if (!vi || !vi.fn || !vi.fvkey || !((vi.ul || {}).ui || []).length) {
        const e = new Error('该集无免费官方直源（VIP/付费或已下架）')
        e.kind = 'unsupported'; throw e
    }
    const ui = vi.ul.ui.find(x => /^https?:\/\//i.test(x.url || '')) || vi.ul.ui[0]
    return String(ui.url).replace(/\/$/, '') + '/' + vi.fn.replace(/^\//, '') +
        '?vkey=' + encodeURIComponent(vi.fvkey)
}

// ===================== 解析分发 =====================
async function resolveUrl(info) {
    if (!info || info.p !== 'tx') throw new Error('该版本仅支持腾讯视频链接')
    // 凡人修仙传：BFQ 默认线路单次尝试 → 937 片库 → 官方免费直源 → 789 → 麒麟
    if (txIsFanren(info)) {
        try { return await txResolveBfqOnce(info.link, '') } catch (e) { $print('BFQ失败，退937: ' + e.message) }
        try { return await txResolve937(info.link, info.name, info.ep) } catch (e) { $print('937失败，退官方直源: ' + e.message) }
        try { return await txResolveOfficial(info.link) } catch (e) { $print('官方直源失败，退789: ' + e.message) }
        try { return await txResolve789(info.link) } catch (e) { $print('789失败，退麒麟: ' + e.message) }
        return txResolve(info.link)
    }
    // 其他剧集：BFQ 全线路 → 官方免费直源 → 789 → 麒麟
    try { return await txResolveBfq(info.link) } catch (e) { $print('BFQ失败，退官方直源: ' + e.message) }
    try { return await txResolveOfficial(info.link) } catch (e) { $print('官方直源失败，退789: ' + e.message) }
    try { return await txResolve789(info.link) } catch (e) { $print('789失败，退麒麟: ' + e.message) }
    return txResolve(info.link)
}
function friendlyMsg(e) {
    const k = e && e.kind
    const m = String(e && e.message || e)
    if (k === 'structure') return '解析站结构已变更，暂不可用'
    if (k === 'ratelimit') return '解析站访问频繁，请稍等几秒再点播放'
    if (/无法解析视频|换一个播放源|解析失败/.test(m))
        return '该集解析站未收录，VIP/超前点播集通常无免费源；可点上一集验证，或换其他版本'
    if (/解析失败|换播放源/.test(m)) return '该版本解析站暂未收录，试试搜其他版本（如经典版/正片）'
    return m
}

// ===================== XPTV 接口 =====================
const appConfig = {
    ver: 2,
    title: '全网链接解析',
    site: 'https://v.qq.com',
    tabs: [{ name: '链接解析', ext: { t: 'home' } }],
}
async function getConfig() { return JSON.stringify(appConfig) }

async function getCards(ext) {
    const list = [
        { vod_id: 'howto', vod_name: '📌 搜索剧名=腾讯搜索；粘贴链接=直接播放', vod_pic: '',
          vod_remarks: '仅腾讯 · bfq/官方直源多线路', ext: { t: 'tip' } },
        { vod_id: 'demo_tx', vod_name: '示例 腾讯视频', vod_pic: '',
          vod_remarks: 'v.qq.com/x/cover', ext: { t: 'link', p: 'tx', url: 'https://v.qq.com/x/cover/mzc002006266llu/c410321r8hs.html', link: 'https://v.qq.com/x/cover/mzc002006266llu/c410321r8hs.html', name: '腾讯示例' } }
    ]
    return JSON.stringify({ list, filter: [] })
}

async function getTracks(ext) {
    ext = safeJson(ext, {})
    // 腾讯：只要有剧集 cid 就展开全剧集
    const inUrl = ext.url || ext.link || ext.vod_id || ''
    if ((!ext.p || ext.p === 'tx') && (ext.cid || (inUrl && /v\.qq\.com/i.test(inUrl)))) {
        let cid = ext.cid || '', vid = ext.vid || ''
        if (!cid && inUrl) {
            const info = txNormalize(inUrl)
            if (info) { cid = info.cid; vid = vid || info.vid }
            if (!cid && vid) cid = (await txCidFromVid(vid)).cid
        }
        if (cid) {
            const tracks = await txEpisodes(cid, vid, ext.name || '')
            if (tracks.length) return JSON.stringify({ list: [{ title: ext.name || '选集', tracks }] })
        }
    }
    if (inUrl) {
        const nm = ext.name || '正片'
        return JSON.stringify({ list: [{ title: nm,
            tracks: [{ name: nm + '（点此播放）', ext: { t: 'play', p: 'tx', url: inUrl, link: inUrl, name: nm } }] }] })
    }
    if (ext.t === 'tip') return JSON.stringify({ list: [] })
    return JSON.stringify({ list: [] })
}

async function getPlayinfo(ext) {
    ext = safeJson(ext, {})
    // XPTV Spider 约定 getTracks → getPlayinfo 用 ext.url 传递地址（同时兼容旧版 link / vod_id）
    const raw = ext.url || ext.playurl || ext.link || ext.vod_id || ''
    const info = normalizeLink(raw)
    if (!info) { $print('[v20270102-xptv] getPlayinfo 未识别链接: ' + String(raw).slice(0, 160)); return JSON.stringify({ urls: [] }) }
    try {
        if (!info.cid && info.vid) {
            const r = await txCidFromVid(info.vid)
            if (r.cid) { info.cid = r.cid; info.link = txCoverLink(r.cid, info.vid) }
        }
        const url = await resolveUrl(info)
        // XPTV 规范：只返回 urls + headers，不返回 parse（多余字段会被部分版本当作二次解析）
        $print('[v20270102-xptv] 解析成功 ' + info.vid + ' -> ' + url.slice(0, 120))
        return JSON.stringify({ urls: [url], headers: [{ 'User-Agent': UA }] })
    } catch (e) {
        return JSON.stringify({ urls: [], msg: friendlyMsg(e) })
    }
}

// --------------------- 搜索 ---------------------
function searchPlatform(text) {
    const m = String(text).match(/^(tx|qq)\s*[:：]\s*(.+)$/i)
    if (!m) return { p: 'tx', q: String(text).trim(), explicit: false }
    return { p: 'tx', q: m[2].trim(), explicit: true }
}
// 搜索结果噪声：短视频切片/解说/原著解读等（点开只有播放按钮、无剧集）
function isNoiseTitle(title) {
    const t = String(title || '')
    if (/(预告|花絮|速看|解说|幕后|原著详解|原著解读|深度解析|深度解读|最狠的|一口气|一次看完|盘点|混剪|直播录屏|检测|教程|渗透测试)/.test(t)) return true
    if (/#/.test(t)) return true
    if (/第\s*\d+\s*集\s*[0-9一二三四五六七八九十]+\s*[:：]/.test(t)) return true
    if (/第[一二三四五六七八九十]+节/.test(t)) return true
    return false
}
function titleScore(title, q) {
    const t = String(title || '').replace(/[《》【】\[\]]/g, '').trim()
    const k = String(q || '').replace(/[《》【】\[\]]/g, '').trim()
    if (!t || !k) return 0
    if (t === k) return 100
    if (t.indexOf(k) === 0) return 70
    if (t.indexOf(k) > 0 && k.length >= 2) return 50
    if (k.indexOf(t) > 0 && t.length >= 2) return 40
    return 10
}
async function searchTx(text, page) {
    const cards = []
    const body = {
        version: '26022601', clientType: 1, filterValue: '', uuid: '8a43d522df123dd1',
        retry: 0, query: text, queryFrom: page > 1 ? 3 : 0, pagenum: page - 1, pageIndex: page - 1,
        featureList: ['DEFAULT_FEFEATURE', 'PC_SHORT_VIDEOS_WATERFALL', 'PC_WANT_EPISODE_V2', 'PC_WANT_EPISODE', 'RECOMMEND_AI_QUERY']
    }
    // 腾讯搜索偶发 ret=20607（短时限流），退避重试避免搜出空列表
    const delays = [700, 1600]
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const url = 'https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vversion_platform=2'
            const resp = await $fetch.post(url, JSON.stringify(body), {
                headers: Object.assign({}, PB_HEADERS, { referer: 'https://v.qq.com/x/search/?q=' + encodeURIComponent(text) })
            })
            const j = safeJson(resp.data, {}) || {}
            const data = j.data || {}
            const items = (data.areaBoxList || []).reduce((n, b) => n + ((b.itemList || []).length), 0) +
                ((data.normalList || {}).itemList || []).length
            if (!items) {
                if (attempt < 2) { await new Promise(r => setTimeout(r, delays[attempt])); continue }
                $print('tx search empty: ret=' + j.ret)
                break
            }
            const seen = {}
            const push = (it) => {
                if (!it || !it.doc) return
                const cid = it.doc.id || ''
                if (!cid || seen[cid] || cid === 'MainNeed') return
                const vi = it.videoInfo || {}
                if (/"text":"\s*(VIP|VIP会员|会员专享)"/.test(JSON.stringify(it))) return
                const title = cleanTitle(vi.title)
                if (!title || isNoiseTitle(title)) return
                seen[cid] = 1
                cards.push({ vod_id: 'tx_' + cid, vod_name: title, vod_pic: normalizePic(vi.imgUrl || vi.playCover || (vi.coverDoc || {}).imgUrl),
                    vod_remarks: '腾讯', _score: titleScore(title, text),
                    ext: { p: 'tx', cid, vid: vi.videoDoc && vi.videoDoc.vid || '',
                           url: txCoverLink(cid, vi.videoDoc && vi.videoDoc.vid || ''), name: title } })
            }
            ;(data.areaBoxList || []).forEach(b => (b.itemList || []).forEach(push))
            ;((data.normalList || {}).itemList || []).forEach(push)
            break
        } catch (e) {
            if (attempt === 2) $print('tx search error: ' + e)
            if (attempt < 2) await new Promise(r => setTimeout(r, delays[attempt]))
        }
    }
    cards.sort((a, b) => (b._score - a._score))
    return cards.slice(0, 24)
}
function playableCard(c) {
    const e = c && c.ext || {}
    return e.p === 'tx' && !!e.cid
}

async function search(ext) {
    ext = safeJson(ext, {})
    const raw = String(ext.text || ext.wd || '').trim()
    if (!raw) return JSON.stringify({ list: [] })

    // 粘贴链接：直接出卡片，标题尽量抓真实的；自动反查剧集 cid 以展开全剧
    const info = normalizeLink(raw)
    if (info) {
        let cid = info.cid || '', vid = info.vid || '', nm = ''
        if (!cid && vid) {
            const r = await txCidFromVid(vid)
            cid = r.cid
            nm = r.name
        }
        const meta = await txMeta(cid, vid)
        if (!cid) cid = meta.cid
        nm = nm || meta.name
        if (!vid && meta.eps && meta.eps.length) vid = meta.eps[0].vid
        info.cid = cid
        info.vid = vid
        if (cid) info.link = txCoverLink(cid, vid)
        nm = nm || ('腾讯 解析播放 ' + (info.vid || ''))
        const card = { vod_id: 'tx_' + (info.vid || info.cid || 'link'), vod_name: nm,
            vod_pic: '', vod_remarks: '腾讯',
            ext: { t: info.cid ? 'series' : 'link', p: 'tx', url: info.link, link: info.link,
                   cid: info.cid, vid: info.vid, name: nm } }
        return JSON.stringify({ list: [card] })
    }

    const sp = searchPlatform(raw)
    const page = ext.page || 1
    let all = await searchTx(sp.q, page).catch(() => [])
    all.forEach(c => { c.vod_remarks = '腾讯' })
    // 去掉结构不完整、点开必然没有播放按钮的卡片
    all = all.filter(playableCard)
    // 实测详情页是否有剧集列表：切片/UGC 会返回空 CardList，直接剔除
    const txCand = all.filter(c => c.ext && c.ext.p === 'tx' && c.ext.cid).slice(0, 16)
    const flags = await poolMap(txCand, 3, c => txSeriesCheck(c.ext.cid, c.ext.vid || ''))
    const bad = {}
    txCand.forEach((c, i) => { if (flags[i] === false) bad[c.vod_id] = 1 })
    all = all.filter(c => !bad[c.vod_id])
    return JSON.stringify({ list: all })
}
async function poolMap(arr, limit, fn) {
    const out = new Array(arr.length)
    let i = 0
    const n = Math.min(limit, arr.length)
    const workers = []
    for (let w = 0; w < n; w++) workers.push((async () => {
        while (i < arr.length) { const k = i++; out[k] = await fn(arr[k]) }
    })())
    await Promise.all(workers)
    return out
}
