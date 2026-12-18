/**
 * 腾讯链接解析 v20261218b
 *
 * 用法：
 *   1) 搜索框粘贴腾讯链接 → 解析播放（自动抓取真实标题，如"西游记 第01集"）
 *      PC:   https://v.qq.com/x/cover/{cid}/{vid}.html
 *      手机: https://m.v.qq.com/x/m/play?cid=...&vid=...
 *   2) 搜索框输入剧名 → 官网搜索出结果 → 点开选集 → 解析播放（带海报）
 *
 * 解析链路（两步明文，无签名）：
 *   Step1 GET free.maccms.xyz/?url=<链接> → 页面内嵌 playerConfig.apiToken
 *   Step2 GET free.maccms.xyz/api/resolve.php?token=<token> → {"code":200,"url":"...m3u8"}
 *   m3u8 分片裸连可播，无需 header。
 *
 * 标题来源：官网 getPage 接口，按 vid 精确匹配 play_title；失败回退通用名。
 * 版权限制：仅解析用户有权访问的公开免费内容，不绕过 VIP/鉴权。
 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const RESOLVE_SITE = 'https://free.maccms.xyz'
const PB_HEADERS = {
    'accept': 'application/json, text/plain, */*',
    'content-type': 'application/json',
    'user-agent': UA,
    'origin': 'https://v.qq.com',
    'referer': 'https://v.qq.com/'
}
const PAGE_URL = 'https://pbaccess.video.qq.com/trpc.vector_layout.page_view.PageService/getPage?vdevice_guid=8a43d522df123dd1&video_appid=3000010&vversion_name=8.5.96&vversion_platform=2'

function safeJson(str, fb) {
    try { if (str && typeof str === 'object') return str; return JSON.parse(str) } catch (e) { return fb }
}
function coverLink(cid, vid) { return 'https://v.qq.com/x/cover/' + cid + '/' + vid + '.html' }

// 从查询串取参数（不依赖 URL/URLSearchParams，兼容纯 JS 引擎）
function queryParam(qs, key) {
    const m = String(qs || '').match(new RegExp('(?:^|&)' + key + '=([^&#]*)', 'i'))
    if (!m) return ''
    try { return decodeURIComponent(m[1]) } catch (e) { return m[1] }
}
const isId = (s) => /^[A-Za-z0-9]+$/.test(String(s || ''))

// 从任意文本提取并规范化腾讯链接
// 支持：PC cover、手机 m.v.qq.com 的 ?cid=&vid= 链接、仅 vid 的手机链接
function extractLink(text) {
    const s = String(text || '')
    // 1) PC / 移动 cover 标准路径
    let m = s.match(/https?:\/\/(?:m\.)?v\.qq\.com\/x\/cover\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)\.html/i)
    if (m) return coverLink(m[1], m[2])
    // 2) m.v.qq.com 播放页（或其带 query 的腾讯链接），取 cid/vid
    m = s.match(/https?:\/\/(?:m\.)?v\.qq\.com\/[^\s"'<>]*\?([^\s"'<>#]+)/i)
    if (m) {
        const cid = queryParam(m[1], 'cid')
        const vid = queryParam(m[1], 'vid')
        if (isId(cid) && isId(vid)) return coverLink(cid, vid)
        if (isId(vid)) return 'https://m.v.qq.com/x/m/play?vid=' + vid
    }
    return ''
}
function parseCidVid(link) {
    const s = String(link || '')
    let m = s.match(/\/x\/cover\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)\.html/i)
    if (m) return { cid: m[1], vid: m[2] }
    const qs = s.split('?')[1]
    const cid = queryParam(qs, 'cid')
    const vid = queryParam(qs, 'vid')
    return (isId(cid) || isId(vid)) ? { cid, vid } : null
}

// getPage 请求体（标题抓取与分集展开共用）
// extra：tab 的 page_context（query string），用于切换分集分段（如仙逆 1-30/31-60/...）
function qsObj(qs) {
    const out = {}
    String(qs || '').split('&').forEach(kv => {
        const i = kv.indexOf('=')
        if (i > 0) out[kv.slice(0, i)] = kv.slice(i + 1)
    })
    return out
}
function pagePostData(cid, vid, extraQs) {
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
async function fetchPageCards(cid, vid, extraQs) {
    try {
        const resp = await $fetch.post(PAGE_URL, JSON.stringify(pagePostData(cid, vid, extraQs)), { headers: PB_HEADERS })
        return (safeJson(resp.data, {}).data || {}).CardList || []
    } catch (e) { return [] }
}
// 取 episode 卡片（支持指定 tab 的 page_context）
function findEpisodeCard(cards) {
    return (cards || []).find(c => c.type === 'pc_web_episode_list') || null
}
// 从 episode 卡片的 children_list 抽取 {name, vid}，过滤预告/花絮
function collectEpisodes(ep) {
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
// 从 episode 卡片拿到全部分段 tabs（每30集一段）
function episodeTabs(ep) {
    if (!ep || !ep.params || !ep.params.tabs) return []
    try {
        const t = (typeof ep.params.tabs === 'string') ? JSON.parse(ep.params.tabs) : ep.params.tabs
        return (t || []).map(x => x.page_context).filter(Boolean)
    } catch (e) { return [] }
}

// 按 vid 精确抓取分集标题（如"西游记 第01集"），失败返回空串
async function fetchTitle(cid, vid) {
    if (!vid) return ''
    const cards = await fetchPageCards(cid, vid)
    const eps = collectEpisodes(findEpisodeCard(cards))
    const hit = eps.find(e => e.vid === vid)
    return hit ? hit.name : ''
}

const appConfig = {
    ver: 1,
    title: '腾讯链接解析',
    site: 'https://v.qq.com',
    tabs: [{ name: '链接解析', ext: { t: 'home' } }],
}
async function getConfig() { return JSON.stringify(appConfig) }

async function getCards(ext) {
    const demo = 'https://v.qq.com/x/cover/mzc002006266llu/c410321r8hs.html'
    const list = [
        { vod_id: 'howto', vod_name: '📌 搜索框粘贴腾讯链接即可播放', vod_pic: '',
          vod_remarks: '支持电脑/手机腾讯链接，也可搜剧名', ext: { t: 'tip' } },
        { vod_id: 'demo_c410321r8hs', vod_name: '示例：点击直接播放', vod_pic: '',
          vod_remarks: 'mzc002006266llu / c410321r8hs', ext: { t: 'link', link: demo, name: '示例视频' } }
    ]
    return JSON.stringify({ list, filter: [] })
}

// 从 cid 展开分集（官网 getPage 接口），遍历所有 tab 分段拿全季
// 每集拼成 cover 链接供解析
async function expandEpisodes(cid, vid, name) {
    const firstCards = await fetchPageCards(cid, vid)
    const ep0 = findEpisodeCard(firstCards)
    let eps = collectEpisodes(ep0)
    const tabs = episodeTabs(ep0)
    // 逐段拉取后续分集并去重（仙逆这类长剧分 1-30/31-60/... 多段）
    if (tabs.length > 1) {
        const seen = {}
        eps.forEach(e => { seen[e.vid] = 1 })
        for (const qs of tabs) {
            const cards = await fetchPageCards(cid, vid, qs)
            const more = collectEpisodes(findEpisodeCard(cards))
            let added = 0
            for (const e of more) {
                if (seen[e.vid]) continue
                seen[e.vid] = 1; eps.push(e); added++
            }
            if (!added && eps.length > 30) break // 连续空段可提前结束
        }
    }
    // 按标题里的数字排序，保证 1→2→... 顺序
    const numOf = (s) => { const m = String(s).match(/(\d+)\s*话|(\d+)\s*集|第\s*(\d+)/); const n = m && (m[1] || m[2] || m[3]); return n ? parseInt(n, 10) : 99999 }
    eps.sort((a, b) => numOf(a.name) - numOf(b.name))
    const tracks = eps.map(e => ({ name: e.name, ext: { t: 'play', link: coverLink(cid, e.vid), name: e.name } }))
    // 展开失败时保留传入的 vid 作为兜底
    if (!tracks.length && vid) tracks.push({ name: name || '正片', ext: { t: 'play', link: coverLink(cid, vid), name: name || '正片' } })
    return tracks
}

async function getTracks(ext) {
    ext = safeJson(ext, {})
    // 链接直连：单条正片，track 名用抓到的真实标题
    if (ext.link) {
        const nm = ext.name || '正片'
        return JSON.stringify({ list: [{ title: nm,
            tracks: [{ name: nm + '（点此播放）', ext: { t: 'play', link: ext.link, name: nm } }] }] })
    }
    // 剧名搜索来的 cid：展开分集
    if (ext.cid) {
        const tracks = await expandEpisodes(ext.cid, ext.vid || '', ext.name || '')
        return JSON.stringify({ list: [{ title: ext.name || '选集', tracks }] })
    }
    if (ext.t === 'tip') return JSON.stringify({ list: [] })
    return JSON.stringify({ list: [] })
}

// 两步解析：cover 链接 → apiToken → m3u8 直链
// 抛出的错误带 .kind：ratelimit(限流) / unsupported(未收录) / structure(站点变更)
async function resolveM3u8Once(link) {
    const pageUrl = RESOLVE_SITE + '/?url=' + encodeURIComponent(link)
    const r1 = await $fetch.get(pageUrl, { headers: { 'User-Agent': UA } })
    const body1 = String(r1.data || '')
    const mm = body1.match(/apiToken:\s*"([^"]+)"/)
    if (!mm) {
        // 访问频繁页 = 限流，可重试；否则是站点结构变更
        const rate = /访问频繁|too many|429|频率/i.test(body1)
        const e = new Error(rate ? '解析站限流，稍后重试' : '无法获取解析令牌（站点结构可能已变更）')
        e.kind = rate ? 'ratelimit' : 'structure'
        throw e
    }
    const apiUrl = RESOLVE_SITE + '/api/resolve.php?token=' + encodeURIComponent(mm[1])
    const r2 = await $fetch.get(apiUrl, { headers: { 'User-Agent': UA, 'Referer': RESOLVE_SITE + '/' } })
    const j = safeJson(r2.data, {})
    if (j.code === 200 && j.url) return j.url
    const e = new Error('解析失败：' + (j.msg || ('code=' + j.code)))
    // 404/403 多为上游后端轮换时的临时未命中（同一vid时好时坏），值得重试
    e.kind = (j.code === 404 || j.code === 403) ? 'transient' : 'transient'
    throw e
}

// 上游解析后端轮换 + 限流：同一 vid 时好时坏，需多轮重试。
// 每轮都重新取 token（换一次上游调度），命中率比同一 token 反复 resolve 更高。
async function resolveM3u8(link) {
    let last = null
    const delays = [600, 1200, 2000, 3000, 4000] // 累计约 10.8s，覆盖限流窗口
    for (let i = 0; i < 6; i++) {
        try { return await resolveM3u8Once(link) } catch (e) {
            last = e
            if (i < delays.length) await new Promise(r => setTimeout(r, delays[i]))
        }
    }
    throw last
}

// 把解析错误转成对用户有意义的提示
function friendlyMsg(e) {
    const k = e && e.kind
    const m = String(e && e.message || e)
    if (k === 'structure') return '解析站结构已变更，暂不可用'
    if (k === 'ratelimit') return '解析站访问频繁，请稍等几秒再点播放'
    // 重试多轮后仍是 404/403：基本可判定上游未收录该版本
    if (/解析失败|换播放源/.test(m)) return '该版本解析站暂未收录，试试搜其他版本（如经典版/正片）'
    return m
}

async function getPlayinfo(ext) {
    ext = safeJson(ext, {})
    const link = extractLink(ext.link || ext.vod_id || '')
    if (!link) return JSON.stringify({ urls: [], msg: '链接格式不对，需带 cid+vid 的腾讯链接（电脑或手机均可）' })
    try {
        return JSON.stringify({ urls: [await resolveM3u8(link)], parse: 1 })
    } catch (e) {
        return JSON.stringify({ urls: [], msg: friendlyMsg(e) })
    }
}

async function search(ext) {
    ext = safeJson(ext, {})
    const text = String(ext.text || '').trim()
    const cards = []
    if (!text) return JSON.stringify({ list: cards })

    // 粘贴的是链接：抓真实标题作卡片名
    const link = extractLink(text)
    if (link) {
        const pv = parseCidVid(link) || {}
        let nm = await fetchTitle(pv.cid || '', pv.vid || '')
        if (!nm) nm = pv.vid ? '解析播放 ' + pv.vid : '解析播放'
        cards.push({ vod_id: 'link_' + (pv.vid || link), vod_name: nm, vod_pic: '',
            vod_remarks: '点击解析播放', ext: { t: 'link', link: link, name: nm } })
        return JSON.stringify({ list: cards })
    }

    // 剧名 → 官网 MbSearch
    const page = ext.page || 1
    const body = {
        version: '26022601', clientType: 1, filterValue: '', uuid: '8a43d522df123dd1',
        retry: 0, query: text, queryFrom: page > 1 ? 3 : 0, pagenum: page - 1, pageIndex: page - 1,
        featureList: ['DEFAULT_FEFEATURE', 'PC_SHORT_VIDEOS_WATERFALL', 'PC_WANT_EPISODE_V2', 'PC_WANT_EPISODE', 'RECOMMEND_AI_QUERY']
    }
    try {
        const url = 'https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vversion_platform=2'
        const resp = await $fetch.post(url, JSON.stringify(body), {
            headers: Object.assign({}, PB_HEADERS, { referer: 'https://v.qq.com/x/search/?q=' + encodeURIComponent(text) })
        })
        const data = (safeJson(resp.data, {}) || {}).data || {}
        const seen = new Set()
        const push = (it) => {
            if (!it || !it.doc) return
            const cid = it.doc.id || ''
            if (!cid || seen.has(cid) || cid === 'MainNeed') return
            const vi = it.videoInfo || {}
            const s = JSON.stringify(it)
            if (/"text":"\s*(VIP|VIP会员|会员专享)"/.test(s)) return
            const title = String(vi.title || '').replace(/<[^>]+>/g, '')
            if (!title || /(预告|花絮|速看|解说|幕后)/.test(title)) return
            seen.add(cid)
            // 海报：官网字段 imgUrl / playCover / coverDoc.imgUrl
            let pic = String(vi.imgUrl || vi.playCover || (vi.coverDoc || {}).imgUrl || '')
            if (pic.startsWith('//')) pic = 'https:' + pic
            else if (/^http:/.test(pic)) pic = 'https:' + pic.slice(5)
            const firstVid = vi.videoDoc?.vid || ''
            cards.push({ vod_id: cid, vod_name: title, vod_pic: pic,
                vod_remarks: '点开选集', ext: { cid: cid, vid: firstVid, name: title } })
        }
        ;(data.areaBoxList || []).forEach(b => (b.itemList || []).forEach(push))
        ;((data.normalList || {}).itemList || []).forEach(push)
    } catch (e) { $print('search error: ' + e) }
    // 排序：解析站对"正片"收录率远高于"短剧/续集/剧场版/解读"。
    // 按标题纯度打分，把最可能可播的排前面（不删卡，次级卡加备注提示）。
    const badge = (t) => {
        if (/(解读|揭秘|赏析|真相|趣味|解说|盘点|排行|混剪|同名|幕后)/.test(t)) return { score: 0, tip: '非正片，可能无源' }
        if (/(短剧|小剧|速看|动态漫|真人漫)/.test(t)) return { score: 1, tip: '短剧版，部分无源' }
        if (/(剧场版|院线|电影|大电影)/.test(t)) return { score: 1, tip: '剧场版，部分无源' }
        if (/(续集|第[二三四五六]部|[（(][二三四五六][）)]|\d{2}版|动画版|普通话版|合集篇|速览版)/.test(t)) return { score: 2, tip: '衍生版，部分无源' }
        return { score: 3, tip: '' } // 纯剧名正片，收录率最高
    }
    cards.forEach(c => {
        const b = badge(c.vod_name)
        c._score = b.score
        if (b.tip) c.vod_remarks = b.tip
    })
    cards.sort((a, b) => b._score - a._score)
    cards.forEach(c => { delete c._score })
    return JSON.stringify({ list: cards })
}
