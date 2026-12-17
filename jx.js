/**
 * 腾讯 / 爱奇艺链接解析 v20261217d
 *
 * 用法：
 *   1) 搜索框粘贴链接 → 直接解析播放
 *      腾讯:   https://v.qq.com/x/cover/{cid}/{vid}.html
 *              https://m.v.qq.com/x/m/play?cid=...&vid=...
 *      爱奇艺: https://www.iqiyi.com/v_xxx.html
 *              https://m.iqiyi.com/v_xxx.html
 *   2) 搜索框输入剧名 → 腾讯 + 爱奇艺双平台搜索 → 点开选集播放
 *
 * 解析链路（均为两步明文，无签名）：
 *   腾讯:   free.maccms.xyz/?url=<链接> → apiToken → /api/resolve.php?token= → m3u8
 *   爱奇艺: youku-ckey-service.../iqiyi/<id>/resolve?url=<链接>&sharecode=... → m3u8
 *
 * 版权限制：仅解析用户有权访问的公开免费内容；爱奇艺 VIP 集不列出、不绕过鉴权。
 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const RESOLVE_SITE = 'https://free.maccms.xyz'
const IQIYI_RELAY = 'https://youku-ckey-service.app.workbuddy.host/iqiyi/a3f7c29e51b8d640'
const IQIYI_SHARE = 'TTQUPYMAC5'
const PB_HEADERS = {
    'accept': 'application/json, text/plain, */*',
    'content-type': 'application/json',
    'user-agent': UA,
    'origin': 'https://v.qq.com',
    'referer': 'https://v.qq.com/'
}

function safeJson(str, fb) {
    try { if (str && typeof str === 'object') return str; return JSON.parse(str) } catch (e) { return fb }
}
function coverLink(cid, vid) { return 'https://v.qq.com/x/cover/' + cid + '/' + vid + '.html' }
function iqiyiLink(vid) { return 'https://www.iqiyi.com/v_' + vid + '.html' }

// 从查询串取参数（不依赖 URL/URLSearchParams，兼容纯 JS 引擎）
function queryParam(qs, key) {
    const m = String(qs || '').match(new RegExp('(?:^|&)' + key + '=([^&#]*)', 'i'))
    if (!m) return ''
    try { return decodeURIComponent(m[1]) } catch (e) { return m[1] }
}
const isId = (s) => /^[A-Za-z0-9]+$/.test(String(s || ''))

// 从任意文本提取并规范化链接（腾讯 / 爱奇艺）
function extractLink(text) {
    const s = String(text || '')
    // 1) 爱奇艺 v_xxx.html（www / m / 裸域 / http 均支持；统一成 www 并去掉参数）
    let m = s.match(/https?:\/\/(?:www\.|m\.)?iqiyi\.com\/v_([A-Za-z0-9]+)\.html/i)
    if (m) return iqiyiLink(m[1])
    // 2) 腾讯 PC / 移动 cover 标准路径
    m = s.match(/https?:\/\/(?:m\.)?v\.qq\.com\/x\/cover\/([A-Za-z0-9]+)\/([A-Za-z0-9]+)\.html/i)
    if (m) return coverLink(m[1], m[2])
    // 3) 腾讯手机播放页 ?cid=&vid=
    m = s.match(/https?:\/\/(?:m\.)?v\.qq\.com\/[^\s"'<>]*\?([^\s"'<>#]+)/i)
    if (m) {
        const cid = queryParam(m[1], 'cid')
        const vid = queryParam(m[1], 'vid')
        if (isId(cid) && isId(vid)) return coverLink(cid, vid)
        if (isId(vid)) return 'https://m.v.qq.com/x/m/play?vid=' + vid
    }
    return ''
}
function detectPlatform(link) {
    return /iqiyi\.com/i.test(String(link || '')) ? 'iqiyi' : 'tencent'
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

const appConfig = {
    ver: 1,
    title: '腾讯/爱奇艺链接解析',
    site: 'https://v.qq.com',
    tabs: [{ name: '链接解析', ext: { t: 'home' } }],
}
async function getConfig() { return JSON.stringify(appConfig) }

async function getCards(ext) {
    const demoTx = 'https://v.qq.com/x/cover/mzc002006266llu/c410321r8hs.html'
    const demoIq = 'https://www.iqiyi.com/v_c9e8c9c713ae4e56bc30d2ec8bf21d10.html'
    const list = [
        { vod_id: 'howto', vod_name: '📌 搜索框粘贴腾讯/爱奇艺链接即可播放', vod_pic: '',
          vod_remarks: '支持 v.qq.com 与 iqiyi.com，也可搜剧名', ext: { t: 'tip' } },
        { vod_id: 'demo_tx', vod_name: '示例：腾讯视频', vod_pic: '',
          vod_remarks: '点击直接解析', ext: { t: 'link', link: demoTx, name: '腾讯示例' } },
        { vod_id: 'demo_iq', vod_name: '示例：爱奇艺（西游记）', vod_pic: '',
          vod_remarks: '点击直接解析', ext: { t: 'link', link: demoIq, name: '爱奇艺示例' } }
    ]
    return JSON.stringify({ list, filter: [] })
}

// 腾讯：从 cid 展开分集（官网 getPage 接口），每集拼 cover 链接
async function expandEpisodes(cid, vid, name) {
    let tracks = []
    if (vid) tracks.push({ name: '正片', ext: { t: 'play', link: coverLink(cid, vid), name: name } })
    const postData = {
        page_params: {
            req_from: 'web_vsite', new_mark_label_enabled: '1', cid: cid, vid: vid || '',
            is_pc_new_detail_page: '0', is_from_web_flyflow: '1', lid: ''
        },
        page_bypass_params: {
            params: { caller_id: '3000010', platform_id: '2' }, scene: 'desk_detail',
            app_version: '', abtest_bypass_id: '8a43d522df123dd1'
        },
        page_context: {}
    }
    try {
        const url = 'https://pbaccess.video.qq.com/trpc.vector_layout.page_view.PageService/getPage?vdevice_guid=8a43d522df123dd1&video_appid=3000010&vversion_name=8.5.96&vversion_platform=2'
        const resp = await $fetch.post(url, JSON.stringify(postData), { headers: PB_HEADERS })
        const json = safeJson(resp.data, {})
        const cardList = (json || {}).data?.CardList || []
        const ep = cardList.find(c => c.type === 'pc_web_episode_list')
        if (ep && ep.children_list) {
            let list = [], seen = new Set()
            for (const key in ep.children_list) {
                const node = ep.children_list[key]
                if (!node.cards || !Array.isArray(node.cards)) continue
                node.cards.forEach(c => {
                    const p = c.params
                    if (!p || !p.vid || !p.play_title || seen.has(p.vid)) return
                    if (String(p.is_trailer) === '1') return
                    if (/(预告|花絮|彩蛋|速看|幕后|独家策划|会员专享)/.test(p.play_title)) return
                    seen.add(p.vid)
                    list.push({ name: p.play_title, ext: { t: 'play', link: coverLink(cid, p.vid), name: p.play_title } })
                })
            }
            if (list.length) tracks = list
        }
    } catch (e) {}
    return tracks
}

// 爱奇艺：从 albumId 展开分集（miniapp avlist），只列 payMark=0 免费集
async function expandIqiyiEpisodes(album, name) {
    let tracks = []
    try {
        const url = 'https://miniapp.iqiyi.com/h5/mina/avlist/1/' + album + '/'
        const resp = await $fetch.get(url, {
            headers: { 'User-Agent': UA, 'Referer': 'https://www.iqiyi.com/' }
        })
        const j = safeJson(resp.data, {})
        const vs = (((j.data || {}).videoList || {}).videos) || []
        for (const e of vs) {
            if (!e.vid) continue
            if (Number(e.payMark || 0) !== 0) continue
            const t = String(e.shortTitle || e.title || '正片')
            tracks.push({ name: t, ext: { t: 'play', link: iqiyiLink(e.vid), name: t } })
        }
    } catch (e) {}
    return tracks
}

async function getTracks(ext) {
    ext = safeJson(ext, {})
    // 链接直连：单条正片
    if (ext.link) {
        return JSON.stringify({ list: [{ title: ext.name || '解析播放',
            tracks: [{ name: '正片（点此播放）', ext: { t: 'play', link: ext.link } }] }] })
    }
    // 腾讯剧名搜索来的 cid：展开分集
    if (ext.cid) {
        const tracks = await expandEpisodes(ext.cid, ext.vid || '', ext.name || '')
        return JSON.stringify({ list: [{ title: ext.name || '选集', tracks }] })
    }
    // 爱奇艺剧名搜索来的 album：展开免费分集
    if (ext.album) {
        const tracks = await expandIqiyiEpisodes(ext.album, ext.name || '')
        return JSON.stringify({ list: [{ title: ext.name || '选集', tracks }] })
    }
    if (ext.t === 'tip') return JSON.stringify({ list: [] })
    return JSON.stringify({ list: [] })
}

// 腾讯两步解析
async function resolveM3u8Once(link) {
    const pageUrl = RESOLVE_SITE + '/?url=' + encodeURIComponent(link)
    const r1 = await $fetch.get(pageUrl, { headers: { 'User-Agent': UA } })
    const mm = String(r1.data || '').match(/apiToken:\s*"([^"]+)"/)
    if (!mm) throw new Error('无法获取解析令牌（站点结构可能已变更）')
    const apiUrl = RESOLVE_SITE + '/api/resolve.php?token=' + encodeURIComponent(mm[1])
    const r2 = await $fetch.get(apiUrl, { headers: { 'User-Agent': UA, 'Referer': RESOLVE_SITE + '/' } })
    const j = safeJson(r2.data, {})
    if (j.code === 200 && j.url) return j.url
    throw new Error('解析失败：' + (j.msg || ('code=' + j.code)))
}

// 爱奇艺中转解析
async function resolveIqiyiOnce(link) {
    const u = IQIYI_RELAY + '/resolve?url=' + encodeURIComponent(link) + '&sharecode=' + IQIYI_SHARE
    const r = await $fetch.get(u, { headers: { 'User-Agent': UA, 'Referer': 'https://www.iqiyi.com/' } })
    const j = safeJson(r.data, {})
    if (j.url) return j.url
    throw new Error('解析失败：' + (j.err || j.msg || ('code=' + j.code)))
}

// 上游偶发失败，自动重试（共3次）
async function withRetry(fn) {
    let last = null
    for (let i = 0; i < 3; i++) {
        try { return await fn() } catch (e) { last = e }
    }
    throw last
}

async function getPlayinfo(ext) {
    ext = safeJson(ext, {})
    const link = extractLink(ext.link || ext.vod_id || '')
    if (!link) return JSON.stringify({ urls: [], msg: '链接格式不对：需腾讯 cover 链接或爱奇艺 v_ 链接' })
    try {
        const url = detectPlatform(link) === 'iqiyi'
            ? await withRetry(() => resolveIqiyiOnce(link))
            : await withRetry(() => resolveM3u8Once(link))
        return JSON.stringify({ urls: [url], parse: 1 })
    } catch (e) {
        return JSON.stringify({ urls: [], msg: String(e && e.message || e) })
    }
}

// 剧名搜索：腾讯官网 MbSearch
async function searchTencent(text, page, cards, seen) {
    const body = {
        version: '26022601', clientType: 1, filterValue: '', uuid: '8a43d522df123dd1',
        retry: 0, query: text, queryFrom: page > 1 ? 3 : 0, pagenum: page - 1, pageIndex: page - 1,
        featureList: ['DEFAULT_FEFEATURE', 'PC_SHORT_VIDEOS_WATERFALL', 'PC_WANT_EPISODE_V2', 'PC_WANT_EPISODE', 'RECOMMEND_AI_QUERY']
    }
    const url = 'https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vversion_platform=2'
    const resp = await $fetch.post(url, JSON.stringify(body), {
        headers: Object.assign({}, PB_HEADERS, { referer: 'https://v.qq.com/x/search/?q=' + encodeURIComponent(text) })
    })
    const data = (safeJson(resp.data, {}) || {}).data || {}
    const push = (it) => {
        if (!it || !it.doc) return
        const cid = it.doc.id || ''
        if (!cid || seen.has('tx_' + cid) || cid === 'MainNeed') return
        const vi = it.videoInfo || {}
        const s = JSON.stringify(it)
        if (/"text":"\s*(VIP|VIP会员|会员专享)"/.test(s)) return
        const title = String(vi.title || '').replace(/<[^>]+>/g, '')
        if (!title || /(预告|花絮|速看|解说|幕后)/.test(title)) return
        seen.add('tx_' + cid)
        let pic = String(s.match(/"img":"(\/\/[^"]+|https?:\/\/[^"]+)"/)?.[1] || '')
        if (pic.startsWith('//')) pic = 'https:' + pic
        const firstVid = vi.videoDoc?.vid || ''
        cards.push({ vod_id: 'tx_' + cid, vod_name: title, vod_pic: pic,
            vod_remarks: '腾讯·点开选集', ext: { platform: 'tencent', cid: cid, vid: firstVid, name: title } })
    }
    ;(data.areaBoxList || []).forEach(b => (b.itemList || []).forEach(push))
    ;((data.normalList || {}).itemList || []).forEach(push)
}

// 剧名搜索：爱奇艺 mesh 搜索（albumId = qipuId）
async function searchIqiyi(text, cards, seen) {
    const url = 'https://mesh.if.iqiyi.com/portal/lw/search/homePageV3?key=' + encodeURIComponent(text) +
        '&pageNum=1&pageSize=10&current_page=1&mode=1&source=input&version=13.014.21150&pu=&scale=150&token=&userVip=0&vipType=-1'
    const resp = await $fetch.get(url, { headers: { 'User-Agent': UA, 'Referer': 'https://www.iqiyi.com/' } })
    const j = safeJson(resp.data, {})
    const tpls = ((j.data || {}).templates) || []
    for (const t of tpls) {
        const e = t.albumInfo || {}
        const album = String(e.qipuId || e.playQipuId || '')
        if (!/^[0-9]+$/.test(album) || seen.has('iq_' + album)) continue
        const title = String(e.title || e.name || '').replace(/<[^>]+>/g, '')
        if (!title || /(预告|花絮|速看|解说|幕后)/.test(title)) continue
        seen.add('iq_' + album)
        const vip = e.firstVideoIsVip === true || String(e.firstVideoIsVip) === '1'
        const pic = String(e.imageUrl || e.img || e.coverImg || '')
        cards.push({ vod_id: 'iq_' + album, vod_name: title, vod_pic: pic,
            vod_remarks: vip ? '爱奇艺·部分需VIP' : '爱奇艺·点开选集',
            ext: { platform: 'iqiyi', album: album, name: title } })
    }
}

async function search(ext) {
    ext = safeJson(ext, {})
    const text = String(ext.text || '').trim()
    const cards = []
    if (!text) return JSON.stringify({ list: cards })

    // 粘贴的是链接
    const link = extractLink(text)
    if (link) {
        const plat = detectPlatform(link) === 'iqiyi' ? '爱奇艺' : '腾讯'
        const nm = '解析播放 ' + plat
        cards.push({ vod_id: 'link_' + link, vod_name: nm, vod_pic: '',
            vod_remarks: '点击解析播放', ext: { t: 'link', link: link, name: nm } })
        return JSON.stringify({ list: cards })
    }

    // 剧名 → 双平台搜索
    const seen = new Set()
    try { await searchTencent(text, ext.page || 1, cards, seen) } catch (e) { $print('tx search error: ' + e) }
    try { await searchIqiyi(text, cards, seen) } catch (e) { $print('iqiyi search error: ' + e) }
    return JSON.stringify({ list: cards })
}
