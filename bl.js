// ==================== B站登录高清 XPTV 插件 ====================
// 原理：使用你自己的 B站登录态（SESSDATA）调用 B站官方 playurl 接口，
//       按账号实际权益取最高清晰度的 MP4/FLV 完整流（fnval=0），XPTV 可直接播放。
// 说明：本插件不使用任何第三方 VIP 解析站，只访问 api.bilibili.com 官方接口；
//       清晰度完全取决于你自己的账号权限（登录 / 大会员），不绕过任何付费鉴权。
//
// 配置方法（只需改下面一行，只填 SESSDATA，不要粘整行 Cookie）：
//   1. 浏览器登录 bilibili.com
//   2. F12 → Network → 刷新页面 → 点任意一个 api.bilibili.com 请求
//   3. 在 Request Headers 的 Cookie 里只复制 SESSDATA= 开头到第一个分号前那一段
//   4. 粘贴到 BILI_SESSDATA 的引号里，保存并重新上传插件
// 为什么只填 SESSDATA：整行 Cookie 含 ' 等特殊字符会破坏 JS 字符串导致插件空白，
//   且 bili_jct / DedeUserID 等字段播放接口并不需要，填了反而增加泄露风险。
// 安全提醒：SESSDATA 等于账号登录凭证，请勿把填好它的脚本发给别人；
//           如意外泄露，请在 B站「账号安全」里退出所有设备并重新登录。
// ==============================================================
const BILI_SESSDATA = ''

// 0 = 自动选择账号可用的最高清晰度；也可固定填 112 / 80 / 74 / 64 / 32 / 16
const PREFER_QN = 0
// 是否显示会员/付费专享集：false = 全部过滤，只保留免费可看的集（默认）
const INCLUDE_VIP_EPISODES = false
// true = 预告集保留并标【预告】；false = 直接隐藏预告集
const SHOW_TRAILERS = true

const BILI_API = 'https://api.bilibili.com'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const QN_ORDER = [112, 80, 74, 64, 32, 16]
const QN_NAME = { 112: '1080P+', 80: '1080P', 74: '720P60', 64: '720P', 32: '480P', 16: '360P', 6: '240P' }

function safeJson(s, def) {
    try { return JSON.parse(typeof s === 'string' ? s : String(s || '')) } catch (e) { return def }
}
function cleanTitle(s) {
    return String(s || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim()
}
function normalizePic(u) {
    const s = String(u || '')
    if (/^https?:\/\//i.test(s)) return s.startsWith('//') ? 'https:' + s : s
    if (s.startsWith('//')) return 'https:' + s
    return ''
}
function numOf(s) {
    const t = String(s || '')
    let m = t.match(/第\s*(\d+)\s*集/)
    if (m) return parseInt(m[1], 10)
    m = t.match(/(?:^|\D)(\d{1,4})\s*(?:集|话|期)/)
    if (m) return parseInt(m[1], 10)
    m = t.match(/^P(\d+)/i)
    if (m) return parseInt(m[1], 10)
    const cn = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
    m = t.match(/第\s*([一二三四五六七八九十零]+)\s*集/)
    if (m) {
        const x = m[1]
        if (x === '十') return 10
        if (x.indexOf('十') >= 0) {
            const p = x.split('十')
            return (p[0] ? cn[p[0]] : 1) * 10 + (p[1] ? cn[p[1]] : 0)
        }
        return cn[x] || 0
    }
    return 0
}

// --------------------- 登录态与清晰度 ---------------------
let _navCache = null
function apiHeaders(referer) {
    const h = { 'User-Agent': UA, 'Referer': referer || 'https://www.bilibili.com/' }
    const c = String(BILI_SESSDATA || '').trim()
    const m = c.match(/(?:SESSDATA=)?([A-Za-z0-9%*.,_-]{10,})/i)
    if (m) h['Cookie'] = 'SESSDATA=' + m[1]
    return h
}
async function biliNav() {
    if (_navCache) return _navCache
    try {
        const r = await $fetch.get(BILI_API + '/x/web-interface/nav', { headers: apiHeaders() })
        const j = safeJson(r.data, {})
        // 匿名时 nav 返回 code=-101（账号未登录），但 data.wbi_img 仍有效，需照常取出
        if (j.data && (j.code === 0 || j.data.wbi_img)) {
            _navCache = {
                isLogin: !!j.data.isLogin,
                vipStatus: Number(j.data.vipStatus || 0),
                uname: String(j.data.uname || ''),
                wbiImg: j.data.wbi_img || {}
            }
            return _navCache
        }
    } catch (e) { $print('nav error: ' + e) }
    return { isLogin: false, vipStatus: 0, uname: '', wbiImg: {} }
}
function isVipUser(nav) {
    return !!(nav && nav.isLogin && (nav.vipStatus === 1 || /大会员/.test(String(nav.vipStatus) || '')))
}
// 会员/付费集标记：badge 与标题双重判断，避免漏过滤
const VIP_MARK = /会员|付费|预售|大会员|VIP|点播/i
function isVipEpisode(e, allowVip) {
    if (allowVip) return false
    const badge = String(e && e.badge || '')
    const title = String(e && e.title || '') + ' ' + String(e && e.long_title || '')
    return VIP_MARK.test(badge) || VIP_MARK.test(title)
}

// 只请求 fnval=0（MP4/FLV 完整流），XPTV 单 URL 播放器可直接播；
// 带登录态时 B站会按账号权益返回 720P/1080P/1080P+，不返回需要合流的 DASH 分离轨。
async function biliBestDurl(makeUrl, referer) {
    const headers = apiHeaders(referer)
    const first = await $fetch.get(makeUrl(112), { headers })
    const j = safeJson(first.data, {})
    if (j.code !== 0) throw new Error('B站播放接口：' + (j.message || ('code=' + j.code)))
    const d = j.data || j.result || {}
    const accept = Array.isArray(d.accept_quality) ? d.accept_quality : []
    const maxAccept = accept.length ? Math.max.apply(null, accept) : Number(d.quality || 64)
    const target = PREFER_QN > 0 ? Math.min(PREFER_QN, maxAccept) : maxAccept
    let chosen = d
    if (target > Number(d.quality || 0)) {
        const r2 = await $fetch.get(makeUrl(target), { headers })
        const j2 = safeJson(r2.data, {})
        if (j2.code === 0) chosen = (j2.data || j2.result || d)
    }
    const durl = (chosen.durl || [])[0]
    if (!durl || !durl.url) throw new Error('B站未返回可播直链（可能需要登录或该集无权限）')
    const q = Number(chosen.quality || durl.quality || 0)
    const desc = QN_NAME[q] || (q ? q + '档' : '默认档')
    const nav = await biliNav().catch(() => ({}))
    $print('B站清晰度：' + desc + (nav.isLogin ? (' · 账号 ' + nav.uname + (isVipUser(nav) ? '（大会员）' : '')) : ' · 未登录，仅免费档'))
    return durl.url
}

// --------------------- 纯 JS MD5 + WBI 签名（搜索用） ---------------------
// 纯 JS MD5（RFC 1321 参考实现，用于 B站 WBI 签名）
function md5(str) {
    const enc = encodeURIComponent(String(str))
    const bytes = []
    for (let i = 0; i < enc.length; i++) {
        if (enc.charCodeAt(i) === 37) { bytes.push(parseInt(enc.substr(i + 1, 2), 16)); i += 2 }
        else bytes.push(enc.charCodeAt(i) & 0xFF)
    }
    const x = []
    const len = bytes.length * 8
    for (let i = 0; i < bytes.length; i++) x[i >> 2] |= (bytes[i] & 0xFF) << ((i % 4) * 8)
    x[len >> 5] |= 0x80 << (len % 32)
    x[(((len + 64) >>> 9) << 4) + 14] = len
    function safeAdd(a, b) {
        const lsw = (a & 0xFFFF) + (b & 0xFFFF)
        const msw = (a >> 16) + (b >> 16) + (lsw >> 16)
        return (msw << 16) | (lsw & 0xFFFF)
    }
    function rol(a, n) { return (a << n) | (a >>> (32 - n)) }
    function cmn(q, a, b, xi, s, t) { return safeAdd(rol(safeAdd(safeAdd(a, q), safeAdd(xi, t)), s), b) }
    function ff(a, b, c, d, xi, s, t) { return cmn((b & c) | (~b & d), a, b, xi, s, t) }
    function gg(a, b, c, d, xi, s, t) { return cmn((b & d) | (c & ~d), a, b, xi, s, t) }
    function hh(a, b, c, d, xi, s, t) { return cmn(b ^ c ^ d, a, b, xi, s, t) }
    function ii(a, b, c, d, xi, s, t) { return cmn(c ^ (b | ~d), a, b, xi, s, t) }
    let a = 1732584193, b = -271733879, c = -1732584194, d = 271733878
    for (let i = 0; i < x.length; i += 16) {
        const oa = a, ob = b, oc = c, od = d
        a = ff(a, b, c, d, x[i + 0], 7, -680876936); d = ff(d, a, b, c, x[i + 1], 12, -389564586)
        c = ff(c, d, a, b, x[i + 2], 17, 606105819); b = ff(b, c, d, a, x[i + 3], 22, -1044525330)
        a = ff(a, b, c, d, x[i + 4], 7, -176418897); d = ff(d, a, b, c, x[i + 5], 12, 1200080426)
        c = ff(c, d, a, b, x[i + 6], 17, -1473231341); b = ff(b, c, d, a, x[i + 7], 22, -45705983)
        a = ff(a, b, c, d, x[i + 8], 7, 1770035416); d = ff(d, a, b, c, x[i + 9], 12, -1958414417)
        c = ff(c, d, a, b, x[i + 10], 17, -42063); b = ff(b, c, d, a, x[i + 11], 22, -1990404162)
        a = ff(a, b, c, d, x[i + 12], 7, 1804603682); d = ff(d, a, b, c, x[i + 13], 12, -40341101)
        c = ff(c, d, a, b, x[i + 14], 17, -1502002290); b = ff(b, c, d, a, x[i + 15], 22, 1236535329)
        a = gg(a, b, c, d, x[i + 1], 5, -165796510); d = gg(d, a, b, c, x[i + 6], 9, -1069501632)
        c = gg(c, d, a, b, x[i + 11], 14, 643717713); b = gg(b, c, d, a, x[i + 0], 20, -373897302)
        a = gg(a, b, c, d, x[i + 5], 5, -701558691); d = gg(d, a, b, c, x[i + 10], 9, 38016083)
        c = gg(c, d, a, b, x[i + 15], 14, -660478335); b = gg(b, c, d, a, x[i + 4], 20, -405537848)
        a = gg(a, b, c, d, x[i + 9], 5, 568446438); d = gg(d, a, b, c, x[i + 14], 9, -1019803690)
        c = gg(c, d, a, b, x[i + 3], 14, -187363961); b = gg(b, c, d, a, x[i + 8], 20, 1163531501)
        a = gg(a, b, c, d, x[i + 13], 5, -1444681467); d = gg(d, a, b, c, x[i + 2], 9, -51403784)
        c = gg(c, d, a, b, x[i + 7], 14, 1735328473); b = gg(b, c, d, a, x[i + 12], 20, -1926607734)
        a = hh(a, b, c, d, x[i + 5], 4, -378558); d = hh(d, a, b, c, x[i + 8], 11, -2022574463)
        c = hh(c, d, a, b, x[i + 11], 16, 1839030562); b = hh(b, c, d, a, x[i + 14], 23, -35309556)
        a = hh(a, b, c, d, x[i + 1], 4, -1530992060); d = hh(d, a, b, c, x[i + 4], 11, 1272893353)
        c = hh(c, d, a, b, x[i + 7], 16, -155497632); b = hh(b, c, d, a, x[i + 10], 23, -1094730640)
        a = hh(a, b, c, d, x[i + 13], 4, 681279174); d = hh(d, a, b, c, x[i + 0], 11, -358537222)
        c = hh(c, d, a, b, x[i + 3], 16, -722521979); b = hh(b, c, d, a, x[i + 6], 23, 76029189)
        a = hh(a, b, c, d, x[i + 9], 4, -640364487); d = hh(d, a, b, c, x[i + 12], 11, -421815835)
        c = hh(c, d, a, b, x[i + 15], 16, 530742520); b = hh(b, c, d, a, x[i + 2], 23, -995338651)
        a = ii(a, b, c, d, x[i + 0], 6, -198630844); d = ii(d, a, b, c, x[i + 7], 10, 1126891415)
        c = ii(c, d, a, b, x[i + 14], 15, -1416354905); b = ii(b, c, d, a, x[i + 5], 21, -57434055)
        a = ii(a, b, c, d, x[i + 12], 6, 1700485571); d = ii(d, a, b, c, x[i + 3], 10, -1894986606)
        c = ii(c, d, a, b, x[i + 10], 15, -1051523); b = ii(b, c, d, a, x[i + 1], 21, -2054922799)
        a = ii(a, b, c, d, x[i + 8], 6, 1873313359); d = ii(d, a, b, c, x[i + 15], 10, -30611744)
        c = ii(c, d, a, b, x[i + 6], 15, -1560198380); b = ii(b, c, d, a, x[i + 13], 21, 1309151649)
        a = ii(a, b, c, d, x[i + 4], 6, -145523070); d = ii(d, a, b, c, x[i + 11], 10, -1120210379)
        c = ii(c, d, a, b, x[i + 2], 15, 718787259); b = ii(b, c, d, a, x[i + 9], 21, -343485551)
        a = safeAdd(a, oa); b = safeAdd(b, ob); c = safeAdd(c, oc); d = safeAdd(d, od)
    }
    const hex = "0123456789abcdef"
    let out = ""
    ;[a, b, c, d].forEach(v => {
        for (let j = 0; j < 4; j++) {
            const byte = (v >>> (j * 8)) & 0xFF
            out += hex.charAt(byte >> 4) + hex.charAt(byte & 0xF)
        }
    })
    return out
}
function wbiSign(params, nav) {
    const img = String((nav.wbiImg || {}).img_url || '').split('/').pop().replace(/\.png$/i, '')
    const sub = String((nav.wbiImg || {}).sub_url || '').split('/').pop().replace(/\.png$/i, '')
    if (img.length !== 32 || sub.length !== 32) return null
    const raw = img + sub
    const mixin = [2, 10, 16, 22, 28].map((p, i) => raw.slice(p, p + (i === 4 ? 4 : 6))).join('')
    const p = Object.assign({}, params, { wts: Math.floor(Date.now() / 1000) })
    const keys = Object.keys(p).sort()
    const enc = v => encodeURIComponent(String(v)).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    const query = keys.map(k => enc(k) + '=' + enc(p[k])).join('&')
    p.w_rid = md5(query + mixin)
    return keys.concat('w_rid').map(k => enc(k) + '=' + enc(p[k])).join('&')
}
async function biliWbiGet(path, params) {
    const nav = await biliNav()
    const qs = wbiSign(params, nav)
    if (!qs) throw new Error('B站 WBI 密钥获取失败')
    const r = await $fetch.get(BILI_API + path + '?' + qs, { headers: apiHeaders('https://search.bilibili.com/') })
    const raw = String(r.data || '')
    if (raw.charAt(0) !== '{') throw new Error('B站风控拦截')
    return safeJson(raw, {})
}

// --------------------- 链接归一化 ---------------------
function normalizeLink(text) {
    const s = String(text || '').trim()
    let m = s.match(/https?:\/\/(?:www\.|m\.)?bilibili\.com\/bangumi\/play\/(ss|ep)(\d+)/i)
    if (m) {
        const k = m[1].toLowerCase()
        return { p: 'bili', kind: 'pgc', season_id: k === 'ss' ? m[2] : '', ep_id: k === 'ep' ? m[2] : '',
                 link: 'https://www.bilibili.com/bangumi/play/' + k + m[2] }
    }
    m = s.match(/https?:\/\/(?:www\.|m\.)?bilibili\.com\/video\/(BV[A-Za-z0-9]+|av\d+)/i)
    if (m) return { p: 'bili', bvid: m[1], link: 'https://www.bilibili.com/video/' + m[1] }
    m = s.match(/\b(BV[A-Za-z0-9]{10})\b/i)
    if (m) return { p: 'bili', bvid: m[1], link: 'https://www.bilibili.com/video/' + m[1] }
    m = s.match(/\bav(\d+)\b/i)
    if (m) return { p: 'bili', bvid: 'av' + m[1], link: 'https://www.bilibili.com/video/av' + m[1] }
    m = s.match(/b23\.tv\/[A-Za-z0-9]+/i)
    if (m) return { p: 'bili', short: m[0], link: 'https://' + m[0] }
    return null
}

// --------------------- UGC ---------------------
async function biliView(bvid) {
    const key = /^av\d+/i.test(bvid) ? 'aid=' + bvid.slice(2) : 'bvid=' + encodeURIComponent(bvid)
    const r = await $fetch.get(BILI_API + '/x/web-interface/view?' + key, { headers: apiHeaders() })
    const j = safeJson(r.data, {})
    if (j.code !== 0) throw new Error('B站视频信息：' + (j.message || ('code=' + j.code)))
    return j.data
}
async function biliUgcResolve(bvid, cid) {
    if (!cid) {
        const d = await biliView(bvid)
        cid = d && d.cid
    }
    if (!cid) throw new Error('B站分P cid 获取失败')
    const key = /^av\d+/i.test(bvid) ? 'aid=' + bvid.slice(2) : 'bvid=' + encodeURIComponent(bvid)
    return biliBestDurl(qn => BILI_API + '/x/player/playurl?' + key + '&cid=' + encodeURIComponent(cid) +
        '&qn=' + qn + '&fnval=0&fourk=0', 'https://www.bilibili.com/video/' + bvid)
}

// --------------------- 番剧 PGC ---------------------
async function biliSeason(seasonId, epId) {
    const q = seasonId ? ('season_id=' + encodeURIComponent(seasonId)) : ('ep_id=' + encodeURIComponent(epId))
    const r = await $fetch.get(BILI_API + '/pgc/view/web/season?' + q, { headers: apiHeaders() })
    const j = safeJson(r.data, {})
    if (j.code !== 0 || !j.result) throw new Error('B站番剧信息：' + (j.message || ('code=' + j.code)))
    return j.result
}
async function biliPgcTracks(seasonId, epId, seasonName) {
    const info = await biliSeason(seasonId, epId)
    const sid = String(info.season_id || seasonId || '')
    const nav = await biliNav()
    const vip = INCLUDE_VIP_EPISODES && isVipUser(nav)
    const tracks = []
    ;(info.episodes || []).forEach(e => {
        if (isVipEpisode(e, vip)) return
        if (!e.id || !e.aid || !e.cid) return
        const title = cleanTitle(e.long_title || e.title) || ('第' + (e.title || '') + '集')
        // 标注预告/限免，避免点进去才发现不是正片；会员集已在上方过滤
        const badge = String(e.badge || '')
        const mark = (/预告|花絮|访谈|幕后|PV/.test(title) || /预告/.test(badge)) ? '预告'
            : (/限免/.test(badge) ? '限免' : '')
        if (!SHOW_TRAILERS && mark === '预告') return
        const name = mark ? ('【' + mark + '】' + title) : title
        tracks.push({ name, _num: numOf(String(e.title || '') + ' ' + title),
            ext: { t: 'play', p: 'bili', kind: 'pgc',
                season_id: sid, ep_id: e.id, aid: e.aid, cid: e.cid,
                name, link: 'https://www.bilibili.com/bangumi/play/ep' + e.id } })
    })
    tracks.sort((a, b) => a._num - b._num)
    tracks.forEach(t => { delete t._num })
    return { title: cleanTitle(info.title || seasonName || 'B站番剧'), tracks, sid }
}
async function biliPgcResolve(epId, aid, cid) {
    if (!epId || !aid || !cid) throw new Error('B站番剧播放参数不完整')
    return biliBestDurl(qn => BILI_API + '/pgc/player/web/playurl?aid=' + encodeURIComponent(aid) +
        '&cid=' + encodeURIComponent(cid) + '&ep_id=' + encodeURIComponent(epId) +
        '&qn=' + qn + '&fnval=0&fourk=0', 'https://www.bilibili.com/bangumi/play/ep' + epId)
}

// --------------------- 解析分发 ---------------------
async function resolveUrl(info) {
    if (info.short) {
        const r = await $fetch.get(info.link, { headers: apiHeaders() })
        const final = String(r.url || r.data && r.data.url || '')
        const n = normalizeLink(final)
        if (n) info = Object.assign(info, n)
    }
    if (info.kind === 'pgc') return biliPgcResolve(info.ep_id, info.aid, info.cid)
    return biliUgcResolve(info.bvid, info.cid)
}
function friendlyMsg(e) {
    const m = String(e && e.message || e)
    if (/风控/.test(m)) return 'B站触发风控，请稍等片刻再试，或检查 Cookie 是否有效'
    if (/账号|登录|权限/.test(m)) return m
    return m
}

// ===================== XPTV 接口 =====================
const appConfig = {
    ver: 1,
    title: 'B站登录高清',
    site: 'https://www.bilibili.com',
    tabs: [{ name: 'B站', ext: { t: 'home' } }],
}
async function getConfig() { return JSON.stringify(appConfig) }

async function getCards(ext) {
    const nav = await biliNav().catch(() => ({ isLogin: false, vipStatus: 0 }))
    const state = !BILI_SESSDATA ? '未填 SESSDATA · 免费档'
        : (nav.isLogin ? ('已登录 ' + nav.uname + (isVipUser(nav) ? ' · 大会员' : ' · 非大会员')) : 'Cookie 无效或未登录')
    const list = [
        { vod_id: 'bili_state', vod_name: '🔑 ' + state, vod_pic: '',
          vod_remarks: (PREFER_QN ? ('固定 ' + (QN_NAME[PREFER_QN] || PREFER_QN)) : '自动最高清晰度') + ' · 已过滤会员集', ext: { t: 'tip' } },
        { vod_id: 'bili_demo', vod_name: '示例① B站视频（多P自动展开）', vod_pic: '',
          vod_remarks: 'bilibili.com/video/BV', ext: { t: 'play', p: 'bili', bvid: 'BV1xx411c7mD',
              link: 'https://www.bilibili.com/video/BV1xx411c7mD', name: 'B站示例' } },
        { vod_id: 'bili_demo2', vod_name: '示例② B站番剧（仅免费集）', vod_pic: '',
          vod_remarks: 'bilibili.com/bangumi/play/ss', ext: { t: 'play', p: 'bili', kind: 'pgc',
              season_id: '28894', name: 'B站番剧示例' } }
    ]
    return JSON.stringify({ list, filter: [] })
}

async function getTracks(ext) {
    ext = safeJson(ext, {})
    if (ext.p === 'bili' && (ext.kind === 'pgc' || /bangumi\/play/i.test(ext.link || ''))) {
        try {
            const r = await biliPgcTracks(ext.season_id, ext.ep_id, ext.name)
            if (r.tracks.length) return JSON.stringify({ list: [{ title: r.title, tracks: r.tracks }] })
        } catch (e) { $print('pgc tracks error: ' + e) }
        return JSON.stringify({ list: [] })
    }
    if (ext.bvid || ext.link) {
        const bvid = ext.bvid || (normalizeLink(ext.link) || {}).bvid
        if (bvid) {
            try {
                const d = await biliView(bvid)
                const eps = (d.pages || []).map(p => ({ name: 'P' + p.page + ' ' + (p.part || ''), cid: String(p.cid) }))
                const tracks = (eps.length > 1 ? eps : [{ name: cleanTitle(d.title) || '正片', cid: String(d.cid) }])
                    .map(e => ({ name: e.name, ext: { t: 'play', p: 'bili', bvid,
                        link: 'https://www.bilibili.com/video/' + bvid, cid: e.cid, name: e.name } }))
                return JSON.stringify({ list: [{ title: cleanTitle(d.title) || ext.name || '选集', tracks }] })
            } catch (e) { $print('ugc tracks error: ' + e) }
        }
    }
    if (ext.name) {
        return JSON.stringify({ list: [{ title: ext.name,
            tracks: [{ name: ext.name + '（点此播放）', ext }] }] })
    }
    return JSON.stringify({ list: [] })
}

async function getPlayinfo(ext) {
    ext = safeJson(ext, {})
    let info = normalizeLink(ext.link || ext.vod_id || '')
    if (!info && ext.p === 'bili') info = { p: 'bili', bvid: ext.bvid, kind: ext.kind,
        season_id: ext.season_id, ep_id: ext.ep_id, aid: ext.aid, cid: ext.cid, link: ext.link }
    if (!info) return JSON.stringify({ urls: [], msg: '链接格式不对：请粘贴 B站视频 / 番剧链接' })
    if (ext.bvid) info.bvid = ext.bvid
    if (ext.cid) info.cid = ext.cid
    if (info.kind === 'pgc' || ext.kind === 'pgc') {
        info.kind = 'pgc'
        info.season_id = info.season_id || ext.season_id
        info.ep_id = info.ep_id || ext.ep_id
        info.aid = info.aid || ext.aid
        info.cid = info.cid || ext.cid
        info.season_id = info.season_id || ext.season_id
        if (!info.ep_id && info.season_id) {
            try {
                const t = await biliPgcTracks(info.season_id, '', '')
                if (t.tracks.length) info = Object.assign(info, t.tracks[0].ext)
            } catch (e) { return JSON.stringify({ urls: [], msg: friendlyMsg(e) }) }
        }
        if (!info.ep_id && info.season_id) {
            try {
                const s = await biliSeason(info.season_id, '')
                // 只取第一集免费正片，跳过会员集和预告集
                const eps = s.episodes || []
                const ep = eps.find(e => !isVipEpisode(e, false) && !/预告/.test(String(e.badge || '')))
                    || eps.find(e => !isVipEpisode(e, false))
                if (ep) { info.ep_id = ep.id; info.aid = ep.aid; info.cid = ep.cid }
            } catch (e) {}
        }
    }
    try {
        const url = await resolveUrl(info)
        // 只把 UA/Referer 交给播放器；Cookie 仅用于 api.bilibili.com，不外泄给 CDN
        return JSON.stringify({ urls: [url],
            headers: [{ 'User-Agent': UA, 'Referer': 'https://www.bilibili.com/' }], parse: 1 })
    } catch (e) {
        return JSON.stringify({ urls: [], msg: friendlyMsg(e) })
    }
}

// --------------------- 搜索 ---------------------
// 通用搜索策略：多页召回 + 版本词归一化 + 标题归一化匹配 + 免费正片优先排序
// media_ft = 影视剧（如 86 版西游记），media_bangumi = 番剧/国创，video = UGC 视频
const SEARCH_PLAN = [
    { stype: 'media_ft', pages: 2 },
    { stype: 'media_bangumi', pages: 2 },
    { stype: 'video', pages: 3 }
]
const SEARCH_MAX = 60
function isNoiseTitle(t) {
    const s = String(t || '')
    return /(预告|花絮|速看|解说|幕后|原著解读|深度解析|一口气|一次看完|盘点|混剪|直播录屏|教程|鬼畜|吐槽|联名|联动|官宣|有声小说|有声书|广播剧|主题曲|片尾曲|片头曲|BGM|OST|配乐|MV|周边|手办|抽奖|测评|reaction|×)/i.test(s)
        || /【[^】]{0,14}[xX][^】]{0,14}】/.test(s) || /#/.test(s)
}
function normTitle(t) {
    return cleanTitle(t).replace(/[\s〈〉《》【】\[\]()（）·•:：,，。.!！?？'"“”‘’\-_|/\\]+/g, '')
}
function freeScore(t) {
    const s = String(t || '')
    let score = 0
    if (/全集|全\d+集|全\d+话|完整版|合集/.test(s)) score += 3
    if (/1080P|720P|蓝光|超清|高清/i.test(s)) score += 1
    if (/正片|电视剧|动画/.test(s)) score += 1
    return score
}
function stripVersionWords(s) {
    return String(s || '').replace(/(86版|八六版|1986版|央视版|老版|经典版|86|1986|央视)/g, '').trim()
}
async function search(ext) {
    ext = safeJson(ext, {})
    const raw = String(ext.text || '').trim()
    if (!raw) return JSON.stringify({ list: [] })
    const link = normalizeLink(raw)
    if (link) {
        let name = ''
        try {
            if (link.kind === 'pgc') name = (await biliSeason(link.season_id, link.ep_id)).title || ''
            else if (link.bvid) name = (await biliView(link.bvid)).title || ''
        } catch (e) { $print('link meta error: ' + e) }
        return JSON.stringify({ list: [{ vod_id: 'bili_link', vod_name: cleanTitle(name) || raw,
            vod_pic: '', vod_remarks: 'B站', ext: Object.assign({ t: 'play', name: cleanTitle(name) || '正片' }, link) }] })
    }
    const cards = []
    const seen = {}
    const delays = [800, 1600, 2800]
    const coreRaw = stripVersionWords(raw)
    const queries = coreRaw && coreRaw !== raw ? [raw, coreRaw] : [raw]
    for (const q of queries) {
        const nq = normTitle(q)
        for (const item of SEARCH_PLAN) {
            for (let page = 1; page <= item.pages; page++) {
                let got = -1
                for (let attempt = 0; attempt < 3; attempt++) {
                    try {
                        const j = await biliWbiGet('/x/web-interface/wbi/search/type',
                            { search_type: item.stype, keyword: q, page })
                        if (j.code !== 0) throw new Error('code=' + j.code)
                        const arr = ((j.data || {}).result || [])
                        got = arr.length
                        arr.forEach(it => {
                            if (item.stype !== 'video') {
                                const sid = String(it.season_id || it.pgc_season_id || '')
                                const title = cleanTitle(it.title)
                                if (!sid || !title || seen['s' + sid]) return
                                const nt = normTitle(title)
                                if (nt.indexOf(nq) < 0 && nq.indexOf(nt) < 0) return
                                seen['s' + sid] = 1
                                cards.push({ _rank: 0, _score: 0, _len: title.length,
                                    vod_id: 'bili_pgc_' + sid, vod_name: title,
                                    vod_pic: normalizePic(it.cover),
                                    vod_remarks: item.stype === 'media_ft' ? 'B站影视' : 'B站番剧',
                                    ext: { t: 'play', p: 'bili', kind: 'pgc', season_id: sid, name: title } })
                            } else {
                                const bvid = it.bvid
                                const title = cleanTitle(it.title)
                                if (!bvid || !title || seen[bvid] || isNoiseTitle(title)) return
                                const nt = normTitle(title)
                                if (nt.indexOf(nq) < 0 && nq.indexOf(nt) < 0) return
                                seen[bvid] = 1
                                cards.push({ _rank: 1, _score: freeScore(title), _len: title.length,
                                    vod_id: 'bili_' + bvid, vod_name: title,
                                    vod_pic: normalizePic(it.pic), vod_remarks: 'B站',
                                    ext: { t: 'play', p: 'bili', bvid, link: 'https://www.bilibili.com/video/' + bvid, name: title } })
                            }
                        })
                        break
                    } catch (e) {
                        if (attempt === 2) $print('bili search ' + item.stype + ' p' + page + ': ' + e)
                        if (attempt < 2) await new Promise(res => setTimeout(res, delays[attempt]))
                    }
                }
                if (got <= 0) break
            }
        }
    }
    cards.sort((a, b) => (a._rank - b._rank) || (b._score - a._score) || (a._len - b._len))
    return JSON.stringify({ list: cards.slice(0, SEARCH_MAX).map(c => {
        delete c._rank; delete c._score; delete c._len
        return c
    }) })
}
