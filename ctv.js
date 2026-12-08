/**
 * CCTV 节目官网 · 片库  插件  V20261209少儿动画版
 *
 * 目标页面：https://tv.cctv.cn/yxg/index.shtml（片库）
 *           https://tv.cctv.com/lm/index.shtml（栏目大全）
 * 六个 tab：电视剧 / 动画片 / 纪录片 / 特别节目 / 少儿 / 动画
 *
 * ── 逆向链路（均为官方公开、无签名、无鉴权） ─────────────────────────────
 * 1) 列表（游标按页）
 *    GET https://zy.api.cntv.cn/list/getVideoAlbumList
 *        ?channelid=<CHAL>&area=&sc=&fc=<分类>&year=&letter=&p=<页>&n=24
 *        &serviceId=tvcctv&topv=1
 *    → data.list[] / data.total
 *      字段：title / image2(海报) / count(集数) / year / actors / brief / id(VIDA…)
 *            video.image 内含 32 位 hex guid（fmspic/<guid>-1.jpg）
 *    channelid：电视剧 CHAL1460955853485115、动画片 CHAL1460955899450127、
 *                纪录片 CHAL1460955924871139、特别节目 CHAL1460955953877151
 *
 * 2) 剧集（一次拿全，带 guid）
 *    GET https://api.cntv.cn/NewVideo/getVideoListByAlbumIdNew
 *        ?id=<VIDA…>&serviceId=tvcctv&p=<页>&n=100&sort=asc&pub=1
 *    → data.list[]: title / guid / id(VIDE…) / part
 *
 * 3) 取流（清晰度结论 · 2026-12-08 实测修订，务必先读）
 *
 *    【明文真高清档：850 —— 本插件默认使用】
 *      https://hls.cntv.lxdns.com/asp/hls/850/0303000a/3/default/<guid>/850.m3u8
 *      → 明文档、可解码、无加密、无鉴权。抽样 8 部剧实测：850 首片一律明显大于
 *        450 档（791K~1231K vs 591~624K），即 850 是真实的高一档码率，不是别名。
 *      实际分辨率随片源母版不同：老剧 960x540（如武林外传），新剧 640x360（如爱在山海间），
 *        但都高于同片的 450 档（分别 640x360 / 480x270）。
 *      备用明文域名 newcntv.qcloudcdn.com 的 850 档同样有效，用于线路容灾。
 *
 *    【为什么不用 1200/2000】
 *      明文 asp/hls/1200、asp/hls/2000 目录在任何 CDN 上都是回落成 450 分片
 *      —— 首片大小与 450 完全一致（抽样 8 部剧 + 老剧无一例外）。是假高清壳。
 *
 *    【为什么不用 enc / h5e / enc2】
 *      asp/h5e/hls/ · asp/enc/hls/ · asp/enc2/hls/（及 dh5wswx01|02 同名路径）
 *      视频层加密、音频层明文，靠 HTML5_VOD_DRM_PLAYER 解密。第三方播放器拿到
 *      就是「有声音没画面」。实测 enc/2000 虽 SPS 标 1280x720、首片 867KB，
 *      但抽帧是纯灰屏（解码满屏 top block unavailable for requested intra mode），
 *      分片含大量私有 NALU(type 24) 与 SEI，视频层被搅码，是白帧诱饵。
 *      第三方播放器无法解码，故刻意不碰。
 *
 *    结论：央视免费公开源在第三方播放器里的可用上限 = 明文 850 档。
 *          真 1080p 只存在于加密源，需专属解密，不属本插件范围。
 *
 * 4) 栏目（少儿/动画 tab，2026-12-09 新增）：
 *    GET https://api.cntv.cn/lanmu/columnSearch?fl=&fc=<少儿|动画>&cid=&p=<页>&n=20&serviceId=tvcctv
 *    → response.docs[]: column_name / column_logo / column_website / column_brief /
 *      lastVIDE.videoUrl / lastVIDE.videoSharedCode(=guid，兜底单集用)
 *    取该栏目往期视频：
 *      栏目官网 column_website (如 /lm/zhs/) 页面 JS 内嵌 TOPC id，
 *      GET https://api.cntv.cn/NewVideo/getVideoListByColumn?id=<TOPC>&serviceId=tvcctv&mode=<0|1>&n=<12|16>&p=<页>
 *      → data.list[]: title / guid / id(VIDE…) / time —— guid 直接拼 850 明文高清流。
 *      ★ mode=0 是新节目(2026→2022，约84页)、mode=1 是老节目存档(2020→2010，约63页)，
 *        动画城等老动画只在 mode=1 里！两种 mode 都并发抓全，按 time 年份分组返回，
 *        XPTV 切换年份分组即筛选。第一动画乐园实测 2000 集/12 年份，含 2010 年 [动画城] 353 条。
 *        抓取结果缓存，二次点开秒开。
 *      若栏目页无 TOPC（个别老栏目），退回 lastVIDE.videoSharedCode 单集播放。
 *
 * 合规：仅处理央视官网公开免费内容，不涉及任何鉴权/DRM 绕过。
 */

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
const UA_MEDIA = 'AppleCoreMedia/1.0.0.22F76 (iPhone; U; CPU OS 18_5 like Mac OS X; zh_cn)';

const LIST_API = 'https://zy.api.cntv.cn/list/getVideoAlbumList';
const EP_API = 'https://api.cntv.cn/NewVideo/getVideoListByAlbumIdNew';
const PLAY_API = 'http://vdn.apps.cntv.cn/api/getHttpVideoInfo.do';
// 栏目大全（少儿/动画 tab）
const LM_API = 'https://api.cntv.cn/lanmu/columnSearch';
const LM_COL_API = 'https://api.cntv.cn/NewVideo/getVideoListByColumn';
// 栏目往期抓取结果缓存（2000条抓取较重，同一栏目二次点开直接命中）
const LM_CACHE = {};

// 明文链路：唯一可用的高清档（850）。450 为低清回退。
const HLS_BASE = 'https://hls.cntv.lxdns.com/asp/hls/';
// 同内容的备用明文域名（850 档同样有效，用于线路容灾）
const HLS_ALT = 'https://newcntv.qcloudcdn.com/asp/hls/';
const HLS_MASTER = 'https://hls.cntv.lxdns.com/asp/hls/main/0303000a/3/default/';
const REFERER = 'https://tv.cctv.cn/';
const PAGE_SIZE = 24;
// 明文最高可用档：850（真高清）。若个别片源异常，可用 setLowQuality 回退 450。
const BR = 850;
const BR_FALLBACK = 450;

const TABS = {
    dsj:  { cid: 'CHAL1460955853485115', fc: '电视剧',  name: '电视剧' },
    dhp:  { cid: 'CHAL1460955899450127', fc: '动画片',  name: '动画片' },
    jlp:  { cid: 'CHAL1460955924871139', fc: '纪录片',  name: '纪录片' },
    tbjm: { cid: 'CHAL1460955953877151', fc: '特别节目', name: '特别节目' },
};
// 栏目 tab（走 columnSearch，与片库是两套接口）
const LM_TABS = {
    sha: { fc: '少儿', name: '少儿' },
    dh:  { fc: '动画', name: '动画' },
};
const isLm = (src) => !!LM_TABS[src];

let appConfig = {
    ver: 1,
    title: 'CCTV片库',
    site: 'https://tv.cctv.cn/yxg/',
    tabs: [
        { name: '少儿',     ext: { src: 'sha' },ui:1 },
        { name: '动画',     ext: { src: 'dh' },ui:1 },
        { name: '电视剧',   ext: { src: 'dsj' } },
        { name: '动画片',   ext: { src: 'dhp' } },
        { name: '纪录片',   ext: { src: 'jlp' } },
        { name: '特别节目', ext: { src: 'tbjm' } },
        
    ],
};

async function getConfig() { return JSON.stringify(appConfig); }

function safeJson(s, fb) {
    try {
        if (s && typeof s === 'object') return s;
        return JSON.parse(s);
    } catch (e) { return fb; }
}

// 从 fmspic/<md5>-1.jpg 里取 32 位 guid（部分为 -2743.jpg，同样适用）
function pickGuid(img) {
    const m = String(img || '').match(/\/([a-f0-9]{32})[-_.]/i);
    return m ? m[1] : '';
}

async function fetchJson(url) {
    const res = await $fetch.get(url, { headers: { 'User-Agent': UA, 'Referer': REFERER } });
    return safeJson(res.data, {});
}

async function fetchText(url, ua) {
    const res = await $fetch.get(url, { headers: { 'User-Agent': ua || UA_MEDIA, 'Referer': REFERER } });
    return typeof res.data === 'string' ? res.data : String(res.data || '');
}

// 由 guid 构造明文档的 media playlist（直接给分片列表，不经 master）
// br 省略时用默认高清档 BR。
function buildM3u8(guid, host, br) {
    const base = host || HLS_BASE;
    const bitrate = br || BR;
    return base + bitrate + '/0303000a/3/default/' + guid + '/' + bitrate + '.m3u8';
}

// ── 栏目列表（少儿/动画 tab，走 columnSearch） ────────────────────────
async function getLmCardsList(src, page) {
    const t = LM_TABS[src] || LM_TABS.sha;
    page = Math.max(1, parseInt(page, 10) || 1);
    const url = LM_API + '?fl=&fc=' + encodeURIComponent(t.fc) +
        '&cid=&p=' + page + '&n=20&serviceId=tvcctv';
    let json = {};
    try { json = await fetchJson(url); } catch (e) { json = {}; }
    const docs = ((json.response || {}).docs) || [];
    const cards = [];
    docs.forEach(d => {
        const title = String(d.column_name || '').trim();
        const website = String(d.column_website || '');
        if (!title) return;
        const lv = d.lastVIDE || {};
        const vg = String(lv.videoSharedCode || ''); // 32位guid，兜底单集用
        const latest = String(lv.videoTitle || '');
        const remark = latest || String(d.column_playdate || '');
        cards.push({
            vod_id: JSON.stringify({ lm: 1, src: src, w: website, vg: vg, name: title }),
            vod_name: title,
            vod_pic: String(d.column_logo || d.column_photo || ''),
            vod_remarks: remark,
            vod_content: String(d.column_brief || ''),
            vod_actor: String(d.channel_name || ''),
            ext: { lm: 1, src: src, w: website, vg: vg, name: title },
        });
    });
    return cards;
}

// ── 列表 ────────────────────────────────────────────────────────────────
async function getCardsList(src, page, filter) {
    if (isLm(src)) return getLmCardsList(src, page);
    const t = TABS[src] || TABS.dsj;
    page = Math.max(1, parseInt(page, 10) || 1);
    filter = filter || {};
    const area = filter.area || '';
    const year = filter.year || '';
    const sc = filter.type || '';
    const letter = filter.letter || '';
    const url = LIST_API + '?channelid=' + t.cid +
        '&area=' + encodeURIComponent(area) +
        '&sc=' + encodeURIComponent(sc) +
        '&fc=' + encodeURIComponent(t.fc) +
        '&year=' + encodeURIComponent(year) +
        '&letter=' + encodeURIComponent(letter) +
        '&p=' + page + '&n=' + PAGE_SIZE + '&serviceId=tvcctv&topv=1';

    let json = {};
    try { json = await fetchJson(url); } catch (e) { json = {}; }
    const lst = (json.data && json.data.list) || [];
    const cards = [];
    lst.forEach(x => {
        const title = String(x.title || '').trim();
        const id = String(x.id || '');
        if (!title || !id) return;
        const guid = pickGuid(x.video && x.video.image);
        const cnt = x.count ? String(x.count) : '';
        let remark = cnt ? ('全 ' + cnt + ' 集') : '';
        if (!remark && x.year) remark = String(x.year);
        cards.push({
            vod_id: JSON.stringify({ id: id, g: guid, name: title }),
            vod_name: title,
            vod_pic: String(x.image2 || x.image || ''),
            vod_remarks: remark,
            vod_content: String(x.brief || ''),
            vod_actor: String(x.actors || ''),
            ext: { id: id, g: guid, name: title },
        });
    });
    return cards;
}

async function getCards(ext) {
    let e = {};
    try { e = typeof ext === 'string' ? JSON.parse(ext) : (ext || {}); } catch (err) { e = {}; }
    const src = e.src || 'dsj';
    const page = e.page || e.pg || 1;
    const filter = { area: e.area, year: e.year, type: e.type, letter: e.letter };
    let list = [];
    try { list = await getCardsList(src, page, filter); } catch (err) { list = []; }
    return JSON.stringify({ list: list, filter: [] });
}

// ── 剧集 ────────────────────────────────────────────────────────────────
async function getEpisodeList(albumId) {
    const out = [];
    const seen = new Set();
    for (let p = 1; p <= 8; p++) {
        const url = EP_API + '?id=' + encodeURIComponent(albumId) +
            '&serviceId=tvcctv&p=' + p + '&n=100&sort=asc&pub=1';
        let json = {};
        try { json = await fetchJson(url); } catch (e) { break; }
        const d = json.data || {};
        const lst = d.list || [];
        if (!lst.length) break;
        lst.forEach(it => {
            const title = String(it.title || '').trim();
            const guid = String(it.guid || '');
            if (!title || !guid || seen.has(guid)) return;
            seen.add(guid);
            out.push({ title: title, guid: guid, part: it.part });
        });
        const total = parseInt(d.total, 10) || out.length;
        if (out.length >= total || lst.length < 100) break;
    }
    // 正片过滤：接口会把「花絮/片段/相关推荐」一并返回（part 为 null），
    // 正片带 part=1..N。只保留正片；若整部都没有 part（如特别节目），则保留全部。
    const withPart = out.filter(x => x.part !== null && x.part !== undefined && x.part !== '' && Number(x.part) >= 1);
    if (withPart.length) {
        withPart.sort((a, b) => Number(a.part) - Number(b.part));
        return withPart;
    }
    return out;
}

// 从栏目官网页面 HTML 里提取 TOPC id（嵌入在 getVideoListByColumn?id=TOPC… 的 JS 中）
async function pickColumnTopc(website) {
    if (!website) return '';
    try {
        const html = await fetchText(website, UA);
        const m = String(html || '').match(/TOPC\d+/);
        return m ? m[0] : '';
    } catch (e) { return ''; }
}

// 取栏目往期视频列表（TOPC → getVideoListByColumn）
// mode=0 是新节目(2026→2022)、mode=1 是老节目存档(2020→2010，含[动画城])。
// 两种 mode 都要抓，否则老动画城内容全漏。并发抓取，按 time 字段带出年份。
async function getLmEpisodes(topc, opt) {
    opt = opt || {};
    const out = [];
    const seen = new Set();
    // 逐页请求（$fetch 环境并发能力不定，用 Promise.all 批量并发，批大小 8）
    const fetchPage = async (mode, p, n) => {
        const url = LM_COL_API + '?id=' + encodeURIComponent(topc) +
            '&serviceId=tvcctv&mode=' + mode + '&n=' + n + '&p=' + p;
        try {
            const json = await fetchJson(url);
            return ((json.data || {}).list) || [];
        } catch (e) { return []; }
    };
    // 页数上限（可用 opt.maxPages 收窄）；mode0 n=12 最多约84页、mode1 n=16 最多约63页
    const max0 = opt.maxPages ? Math.min(opt.maxPages, 84) : 84;
    const max1 = opt.maxPages ? Math.min(opt.maxPages, 63) : 63;
    const BATCH = 12;
    const jobs = [];
    for (let p = 1; p <= max0; p++) jobs.push({ mode: 0, p: p, n: 12 });
    for (let p = 1; p <= max1; p++) jobs.push({ mode: 1, p: p, n: 16 });
    for (let i = 0; i < jobs.length; i += BATCH) {
        const batch = jobs.slice(i, i + BATCH);
        const pages = await Promise.all(batch.map(j => fetchPage(j.mode, j.p, j.n)));
        for (const lst of pages) {
            if (!lst || !lst.length) continue;
            for (const it of lst) {
                const guid = String(it.guid || '');
                const title = String(it.title || '').trim();
                if (!guid || !title || seen.has(guid)) continue;
                seen.add(guid);
                const tm = String(it.time || '');
                const year = tm.slice(0, 4);
                out.push({ title: title, guid: guid, time: tm, year: year });
            }
        }
    }
    // 按 time 倒序（最新在前）
    out.sort((a, b) => (b.time || '').localeCompare(a.time || ''));
    return out;
}

// 把剧集按年份分组，返回 XPTV 标准多分组结构
function groupEpisodesByYear(eps, groupName) {
    const byYear = {};
    eps.forEach(ep => {
        const y = ep.year || '其他';
        (byYear[y] = byYear[y] || []).push({
            name: ep.title,
            url: buildM3u8(ep.guid),
            ext: { guid: ep.guid, name: ep.title },
        });
    });
    const years = Object.keys(byYear).sort((a, b) => b.localeCompare(a));
    if (!years.length) return null;
    const groups = years.map(y => ({ title: y + '年 (' + byYear[y].length + ')', tracks: byYear[y] }));
    return { list: groups };
}

async function getTracks(ext) {
    let e = {};
    try { e = typeof ext === 'string' ? JSON.parse(ext) : (ext || {}); } catch (err) { e = {}; }

    // 栏目 tab：抓栏目官网提 TOPC → 取往期视频（mode0 新 + mode1 老）→ 按年份分组
    if (e.lm) {
        const name = e.name || '栏目';
        const vg = String(e.vg || '');
        // 支持调用方传入年份精确筛选（e.year / e.filters.year）
        let wantYear = String(e.year || '').trim();
        if (!wantYear && e.filters && typeof e.filters === 'object') {
            wantYear = String(e.filters.year || '').trim();
        }
        let eps = [];
        const topc = await pickColumnTopc(e.w || '');
        if (topc) {
            // 缓存命中直接复用（避免每次点开都抓 147 页）
            if (LM_CACHE[topc]) {
                eps = LM_CACHE[topc];
            } else {
                try {
                    eps = await getLmEpisodes(topc);
                    if (eps.length) LM_CACHE[topc] = eps;
                } catch (err) { eps = []; }
            }
        }
        if (wantYear && /^\d{4}$/.test(wantYear)) {
            eps = eps.filter(ep => ep.year === wantYear);
        }
        if (!eps.length && vg && !wantYear) {
            eps = [{ title: name + '（最新一期）', guid: vg, year: '', time: '' }];
        }
        // 按年份分组返回（XPTV 原生多分组：一组一年，用户可切换）
        const grouped = groupEpisodesByYear(eps, name);
        if (grouped) return JSON.stringify(grouped);
        return JSON.stringify({ list: [{ title: wantYear ? (wantYear + '年（无内容）') : '暂无剧集', tracks: [] }] });
    }

    const albumId = e.id || '';
    const fallbackGuid = e.g || '';
    const name = e.name || '';

    let eps = [];
    if (albumId) {
        try { eps = await getEpisodeList(albumId); } catch (err) { eps = []; }
    }

    const tracks = [];
    eps.forEach(ep => {
        const u = buildM3u8(ep.guid);
        tracks.push({
            name: ep.title,
            url: u,
            ext: { guid: ep.guid, name: ep.title },
        });
    });

    // 无剧集时退回卡片自带的 guid（单集/专辑首集）
    if (!tracks.length && fallbackGuid) {
        const u = buildM3u8(fallbackGuid);
        tracks.push({ name: name || '播放', url: u, ext: { guid: fallbackGuid, name: name || '播放' } });
    }

    if (!tracks.length) return JSON.stringify({ list: [{ title: '暂无剧集', tracks: [] }] });
    return JSON.stringify({ list: [{ title: name || '剧集', tracks: tracks }] });
}

// ── 取流 ────────────────────────────────────────────────────────────────
function absUrl(base, ref) {
    if (/^https?:\/\//i.test(ref)) return ref;
    const m = base.match(/^(https?:\/\/[^\/]+)/i);
    const origin = m ? m[1] : '';
    if (ref.charAt(0) === '/') return origin + ref;
    const dir = base.replace(/[^\/]*$/, '');
    return dir + ref;
}

// 探测一个 URL 是否可解析为有效播放列表（有 #EXTINF 或 #EXT-X-STREAM-INF）
async function probePlaylist(url) {
    try {
        const text = await fetchText(url, UA_MEDIA);
        if (!text || text.length < 20) return '';
        if (text.indexOf('#EXTINF') >= 0) return url; // 本身就是 media playlist
        return '';
    } catch (e) { return ''; }
}

// 展开 master playlist → 返回 media playlist 的绝对地址；若展开则选带宽最高的一路。
// 注意：master main.m3u8 只声明 450，此处仅作最后兜底，正常不走到。
async function resolveMedia(m3u8Url) {
    try {
        const text = await fetchText(m3u8Url, UA_MEDIA);
        if (!text || text.length < 20) return '';
        if (text.indexOf('#EXT-X-STREAM-INF') >= 0) {
            const lines = text.split(/\r?\n/);
            let best = '';
            let bestBw = -1;
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].indexOf('#EXT-X-STREAM-INF') !== 0) continue;
                const mBw = lines[i].match(/BANDWIDTH=(\d+)/i);
                const bw = mBw ? parseInt(mBw[1], 10) : 0;
                for (let j = i + 1; j < lines.length; j++) {
                    const s = lines[j].trim();
                    if (!s) continue;
                    if (s.charAt(0) === '#') break;
                    if (bw > bestBw) { bestBw = bw; best = absUrl(m3u8Url, s); }
                    break;
                }
            }
            return best;
        }
        if (text.indexOf('#EXTINF') >= 0) return m3u8Url; // 本身就是 media playlist
        return '';
    } catch (e) { return ''; }
}

async function getPlayinfo(ext) {
    let e = {};
    try { e = typeof ext === 'string' ? JSON.parse(ext) : (ext || {}); } catch (err) { e = { url: ext || '' }; }
    if (e.ext && typeof e.ext === 'object' && !e.guid) e.guid = e.ext.guid;

    const guid = e.guid || e.g || '';
    const headers = {
        'User-Agent': UA_MEDIA,
        'Referer': REFERER,
        'Origin': 'https://tv.cctv.cn',
        'Accept': '*/*',
    };
    // 允许调用方通过 ext.q 指定 450 回退（如个别片源 850 异常时）
    const wantBr = (e.q === 450 || e.quality === 450) ? BR_FALLBACK : BR;

    // 候选地址优先级：
    //   1) track 自带的 m3u8（已是 850 明文）
    //   2) 主域名 850 明文
    //   3) 备用域名 850 明文（线路容灾）
    //   4) 回退 450 明文（主/备）
    //   5) lxdns master（只声明 450，最后兜底）
    // 每档直接 probe media playlist，避免把 1200/2000 的别名壳当高清。
    const candidates = [];
    if (e.url && String(e.url).indexOf('.m3u8') >= 0) candidates.push(String(e.url));
    if (guid) {
        candidates.push(buildM3u8(guid, HLS_BASE, wantBr));
        candidates.push(buildM3u8(guid, HLS_ALT, wantBr));
        if (wantBr !== BR_FALLBACK) {
            candidates.push(buildM3u8(guid, HLS_BASE, BR_FALLBACK));
            candidates.push(buildM3u8(guid, HLS_ALT, BR_FALLBACK));
        }
        candidates.push(HLS_MASTER + guid + '/main.m3u8?maxbr=2048');
    }
    for (const c of candidates) {
        const m = await probePlaylist(c);
        if (m) return JSON.stringify({ urls: [m], headers: headers });
    }

    // 兜底：官方接口（走 http，规避部分环境对 vdn 老 TLS 的拒绝）
    // 只用它的 hls_url（明文 master，展开后仍是 450）；hls_h5e_url / hls_enc_url 是
    // 加密高清流，取回来会「有声音没画面」，故刻意不碰。
    if (guid) {
        try {
            const j = await fetchJson(PLAY_API + '?pid=' + guid);
            if (j && j.ack === 'yes' && j.hls_url) {
                const m = await resolveMedia(j.hls_url) || j.hls_url;
                return JSON.stringify({ urls: [m], headers: headers });
            }
        } catch (err) { /* ignore */ }
    }

    const fallback = candidates[0] || '';
    return JSON.stringify({ urls: fallback ? [fallback] : [], headers: headers });
}

// ── 搜索（片库接口无 keyword，退化为本地筛选 + 搜索页解析） ────────────
async function search(ext) {
    let e = {};
    try { e = typeof ext === 'string' ? JSON.parse(ext) : (ext || {}); } catch (err) { e = {}; }
    // XPTV 搜索契约: 框架传入的是 ext.text (参考金牌影视插件)。
    // 兼容 keyword/key/wd/q 以便其它宿主也能用。
    const kw = String(e.text || e.keyword || e.key || e.wd || e.q || '').trim();
    const page = Math.max(1, parseInt(e.page, 10) || 1);
    if (!kw) return JSON.stringify({ list: [] });

    const cards = [];
    const seen = new Set();
    const push = (title, id, pic, remark, fullExt) => {
        if (!title || !id || seen.has(id)) return;
        seen.add(id);
        const ext = fullExt || { id: id, name: title };
        cards.push({
            vod_id: JSON.stringify(ext),
            vod_name: title,
            vod_pic: pic || '',
            vod_remarks: remark || 'CCTV',
            vod_pubdate: '',
            ext: ext,
        });
    };

    // 1) 在六个 tab 的前几页里按标题匹配（官方列表接口不支持关键词）
    const srcs = ['dsj', 'dhp', 'jlp', 'tbjm', 'sha', 'dh'];
    for (const src of srcs) {
        for (let p = page; p < page + 3; p++) {
            let list = [];
            try { list = await getCardsList(src, p, {}); } catch (err) { break; }
            if (!list.length) break;
            list.forEach(c => {
                if (String(c.vod_name).indexOf(kw) >= 0) {
                    const ce = c.ext || {};
                    // 栏目卡片没有 id，用 website(vg) 做去重键，并保留完整 ext 供 getTracks 走栏目分支
                    const key = ce.id || ce.w || ce.vg || '';
                    push(c.vod_name, key, c.vod_pic, c.vod_remarks, ce);
                }
            });
        }
    }

    // 2) 搜索页补一条（解析 tv.cctv.cn 的 VIDA 链接）
    try {
        const html = await fetchText('https://search.cctv.cn/search.php?qtext=' + encodeURIComponent(kw) + '&type=video&page=' + page, UA);
        // 搜索页是服务端渲染, VIDA(专辑)/VIDE(单集) 混用, 标题可能包 <font> 标签,
        // 且域名 tv.cctv.cn / tv.cctv.com / http(s) 都出现。用宽松的 lanmu1/href 双通道解析。
        const hits = [];
        const cleanTitle = (s) => String(s || '').replace(/<[^>]*>/g, '')
            .replace(/&[^;]+;/g, '')
            .replace(/(查看详情|官网链接|查看详情|更多|play)》?/gi, '').trim();
        const reHref = /(?:href|lanmu1)=["'](https?:\/\/tv\.cctv\.(?:cn|com)\/[^"']*?\/(VID[AE][A-Za-z0-9]{12,})\.shtml)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi;
        let m;
        while ((m = reHref.exec(html)) !== null) {
            // 去重前先清洗导航垃圾，避免"查看详情》"这类长垃圾标题挤掉真实标题
            const title = cleanTitle(m[3]);
            hits.push({ id: m[2], title: title, isAlbum: m[2].indexOf('VIDA') === 0 });
        }
        // 去重: 同一个 id 优先取非空/更长标题; 专辑(VIDA)排在单集前
        const byId = {};
        hits.forEach(h => {
            const old = byId[h.id];
            if (!old || h.title.length > old.title.length) byId[h.id] = h;
        });
        // 排序：标题含关键词的优先 → 专辑优先。
        // 央视搜索会返回「相关内容」(如搜"动画城"返回它播过的《小鲤鱼历险记》)，
        // 这些标题不含关键词但都是可播的真实专辑，不能因为不含关键词就全丢。
        const matched = (h) => !!(h.title && (h.title.indexOf(kw) >= 0 || kw.indexOf(h.title) >= 0));
        const ids = Object.keys(byId).sort((a, b) => {
            const ha = byId[a], hb = byId[b];
            if (matched(ha) !== matched(hb)) return matched(hb) ? 1 : -1;
            return (hb.isAlbum ? 1 : 0) - (ha.isAlbum ? 1 : 0);
        });
        let n = 0;
        ids.forEach(id => {
            if (n >= 20) return;
            const h = byId[id];
            let title = cleanTitle(h.title);
            // 只过滤真正的导航垃圾: 清洗后为空/过短/过长
            if (!title || title.length < 2 || title.length > 40) return;
            const remark = matched(h) ? (h.isAlbum ? '专辑' : '单集')
                                     : ('相关·' + (h.isAlbum ? '专辑' : '单集'));
            push(title, id, '', remark);
            n++;
        });
    } catch (err) { /* ignore */ }

    return JSON.stringify({ list: cards });
}
