/**
 * CCTV 节目官网 · 片库   插件  V20261209少儿动画版（搜索动画城修复）
 *
 * 目标页面：https://tv.cctv.cn/yxg/index.shtml（片库）
 *           https://tv.cctv.com/lm/index.shtml（栏目大全）
 * 七个 tab：电视剧 / 动画片 / 纪录片 / 特别节目 / 少儿 / 动画 / 走近科学
 *
 * ── 本次修复：搜「动画城」只出小鲤鱼/哪吒、出不来动画城 ─────────────────
 * 根因：央视搜索页(search.cctv.cn)正文明确返回「抱歉，没有找到动画城的相关」，
 *       「[动画城]家有儿女」这类老剧根本不在搜索索引里，只在第一动画乐园栏目
 *       往期(getVideoListByColumn mode=1)中。故搜索只能拿到两条「相关推荐」。
 * 修复：① 加 LM_ALIAS 关键词→栏目直达表：搜「动画城」直接返回一张指向
 *          TOPC1451378857272262 的卡片(带 filter=动画城)，getTracks 抓全栏目后
 *          按标题过滤 → 实抓 353 集，全部归入 2010 年分组，2 秒返回。
 *       ② 搜索页 URL 正则从写死 tv.cctv.cn 放宽到 *.cctv.cn/com 全子域；
 *       ③ 排除已失效的 donghua.cctv.cn 老域名专辑(VDN 返回「该视频不存在」)。
 *
 * ── 本次新增：走近科学 tab（年份筛选 + 全部期数） ──────────────────────
 * 栏目页 https://tv.cctv.cn/lm/zjkx/ 内嵌 topicID=TOPC1451558190239536，
 * 其 JS(index_220402.js) 调 zy.api.cntv.cn/NewVideo/getVideoListByColumn，
 * 参数 id/n/sort/p/d(年份)/mode/serviceId。注意必须走 zy.api.cntv.cn，
 * api.cntv.cn 会 302 循环。mode=0=完整视频，mode=1=精彩片段。
 * 年份覆盖 2009-2019（d='' 只给 2014-2019 共1000期，老年份须逐年 d=2020 抓）。
 * 全部期数实测 3062 期 / 12 年份分组（含重播片 time 落在 2008）/ 850 明文高清。
 *
 * 两个关键坑（逆向实证）：
 * ① 重复循环：XPTV 会持续请求下一页，getCards 若每页都返回年份卡片就无限重复；
 *   解法 = page>1 返回空列表。
 * ② 限流：CDN 对相同 URL + Mozilla UA 返回 302；解法 = URL 加随机 _ 参数
 *   + UA 用 AppleCoreMedia。实测 2011 年 Mozilla=0期 / AppleCoreMedia=733期。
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

// ── 走近科学专用配置（2026-12-08 新增） ────────────────────────────────
// 栏目页 https://tv.cctv.cn/lm/zjkx/ 内嵌 topicID，JS 用下面这个接口：
//   zy.api.cntv.cn/NewVideo/getVideoListByColumn?id=<TOPC>&n=20&sort=desc
//     &p=<页>&d=<年份|空>&mode=<0完整视频|1精彩片段>&serviceId=tvcctv
// 注意：必须走 zy.api.cntv.cn 域名，api.cntv.cn 会 302 循环。
// mode=0 完整视频 = 用户要的「所有期数」：50 页 / 1000 期 / 2014-2019 六个年份。
// mode=1 精彩片段（[走近科学]…短片），默认不取。
const ZJKX_TOPC = 'TOPC1451558190239536';
const ZJKX_API = 'https://zy.api.cntv.cn/NewVideo/getVideoListByColumn';
const ZJKX_CACHE = {};   // 按年份缓存，二次点开秒开
// 走近科学统一海报：tab 首屏年份卡片 + 搜索直达卡片全部用这一张。
// ★ 要换成你自己的海报：把下面这行的 URL 换成你的图片直链即可（电视端读不了本地文件）。
// 海报来源: 用户上传 https://github.com/gaoshangshuai/angel-plugins/blob/main/zjkx.jpg
// 原图 1.73MB(PNG), 压到 600px/22KB 后内联, 电视端不依赖 GitHub 直链
const ZJKX_POSTER = 'data:image/jpeg;base64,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';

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
const isZjkx = (src) => src === 'zjkx';
// 老栏目关键词 → 栏目入口直达表。
// 央视搜索页(search.cctv.cn)的索引里没有这些老栏目里的剧集（如「[动画城]家有儿女」），
// 搜关键词只会返回「抱歉没有找到相关」+ 几条不相干的相关推荐。
// 这些剧集真实存在，但只躺在栏目往期(getVideoListByColumn mode=1)里，故这里做直达映射。
const LM_ALIAS = [
    { kw: '动画城',     name: '动画城（第一动画乐园）', topc: 'TOPC1451378857272262', filter: '动画城' },
    { kw: '第一动画乐园', name: '第一动画乐园',           topc: 'TOPC1451378857272262', filter: '' },
];
const isLm = (src) => !!LM_TABS[src];
// 央视动漫频道老域名：页面 DNS 已失效、VDN 返回「该视频不存在」，搜索页里出现的
// 历史专辑点开播不了，直接排除，避免污染结果。
const DEAD_HOSTS = ['donghua.cctv.cn'];

let appConfig = {
    ver: 1,
    title: 'CCTV片库',
    site: 'https://tv.cctv.cn/yxg/',
    tabs: [
        { name: '少儿',     ext: { src: 'sha' },ui:1},
        { name: '动画',     ext: { src: 'dh' },ui:1},
        { name: '走近科学', ext: { src: 'zjkx' },ui:1},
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

// ══ 走近科学 tab（专用接口 zy.api.cntv.cn，年份筛选 + 全部期数） ══════
// 抓单一年份的完整视频列表（mode=0），分页并发，带缓存。
// 注意：接口 d= 传空时只返回最近 6 年（2014-2019）共 1000 期，
//       2009-2013 老期数必须逐年在 d= 参数里指定才能拿到。
async function fetchZjkxYear(year) {
    year = String(year || '').trim();
    if (ZJKX_CACHE[year]) return ZJKX_CACHE[year];
    const out = [];
    const seen = new Set();
    // 加随机 _ 参数：CDN 对完全相同的 URL 会命中 302 限流缓存，随机化可绕过。
    const mkUrl = (p) => ZJKX_API + '?id=' + ZJKX_TOPC + '&n=20&sort=desc&p=' + p +
        '&d=' + encodeURIComponent(year) + '&mode=0&serviceId=tvcctv&_=' + Math.random().toString(36).slice(2);
    // UA 用 AppleCoreMedia：实测 Mozilla UA 会被 CDN 302 限流，AppleCoreMedia 正常返回。
    const HDR = { 'User-Agent': UA_MEDIA, 'Referer': 'https://tv.cctv.cn/lm/zjkx/' };
    // 单次请求（空结果重试 1 次即可，多了会在尾页空页上请求风暴）
    const getPage = async (p, retry) => {
        retry = retry === undefined ? 1 : retry;
        try {
            const res = await $fetch.get(mkUrl(p), { headers: HDR });
            const lst = ((safeJson(res.data, {}).data || {}).list) || [];
            if (!lst.length && retry > 0) {
                await new Promise(r => setTimeout(r, 100));
                return getPage(p, retry - 1);
            }
            return lst;
        } catch (e) {
            if (retry > 0) { await new Promise(r => setTimeout(r, 100)); return getPage(p, retry - 1); }
            return [];
        }
    };
    const absorb = (lst) => {
        for (const it of lst) {
            const guid = String(it.guid || '');
            const title = String(it.title || '').trim();
            if (!guid || !title || seen.has(guid)) continue;
            seen.add(guid);
            const tm = String(it.time || '');
            out.push({ title: title, guid: guid, time: tm, year: tm.slice(0, 4) });
        }
    };
    // 接口 total 虚高(含重播混排)，不能按 total 算页数；用「整批空页」收敛。
    // 并发 6，单年最多 50 页(733期=37页留余量)，遇到连续两批全空即停。
    const BATCH = 10;
    let emptyBatches = 0;
    for (let p = 1; p <= 50; p += BATCH) {
        const ps = [];
        for (let k = 0; k < BATCH && (p + k) <= 50; k++) ps.push(p + k);
        const pages = await Promise.all(ps.map(getPage));
        let got = 0;
        pages.forEach(lst => { if (lst.length) { absorb(lst); got += lst.length; } });
        if (got === 0) { emptyBatches++; if (emptyBatches >= 2) break; }
        else emptyBatches = 0;
    }
    out.sort((a, b) => (b.time || '').localeCompare(a.time || ''));
    ZJKX_CACHE[year] = out;
    return out;
}

// 抓某一年（year 为空=全部 2009-2019）的完整视频列表。
// 全部 = 逐年抓取后合并去重（接口 d='' 拿不到 2009-2013）。
async function getZjkxEpisodes(year) {
    year = String(year || '').trim();
    if (!/^\d{4}$/.test(year)) year = '';
    if (year) return fetchZjkxYear(year);
    const all = [];
    const seen = new Set();
    for (const y of ZJKX_YEARS) {
        const eps = await fetchZjkxYear(y);
        for (const ep of eps) {
            if (seen.has(ep.guid)) continue;
            seen.add(ep.guid);
            all.push(ep);
        }
    }
    all.sort((a, b) => (b.time || '').localeCompare(a.time || ''));
    return all;
}

// 走近科学的年份列表（写死的真实分布，2009-2019 共 11 年）
// 各年 mode=0 去重期数：2009=191 2010=441 2011=733 2012=342 2013=269
//                    2014=206 2015=224 2016=197 2017=191 2018=117 2019=151
const ZJKX_YEARS = ['2019', '2018', '2017', '2016', '2015', '2014', '2013', '2012', '2011', '2010', '2009'];

// 走近科学 tab：按年份分组返回剧集（XPTV 多分组结构，切换年份即筛选）
async function getZjkxTracks(ext) {
    const year = String(ext.year || '').trim();
    const eps = await getZjkxEpisodes(year);
    return groupEpisodesByYear(eps, '走近科学' + (year ? ' ' + year : ''));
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

    // 走近科学 tab：首屏返回「全部 + 各年份」入口卡片，点进去看该年份全部期数。
    // 1000+ 期无法平铺在卡片页，用年份卡片做筛选入口最稳（不依赖 XPTV 的 filter UI）。
    // ★ 防重复循环：XPTV 会持续请求下一页，这里只有 page=1 给卡片，page>1 一律返回空，
    //   否则每页都返回同样的年份卡片，界面就无限重复（2018→2014→全部→2019→再循环）。
    if (isZjkx(src)) {
        const pg = Math.max(1, parseInt(page, 10) || 1);
        if (pg > 1) return JSON.stringify({ list: [], filter: [] });
        const yearCards = [{
            vod_id: JSON.stringify({ src: 'zjkx', year: '' }),
            vod_name: '走近科学 · 全部期数',
            vod_pic: ZJKX_POSTER,
            vod_remarks: '2009-2019 全部期数',
            vod_content: '走近科学 完整视频，按年份筛选',
            ext: { src: 'zjkx', year: '' },
        }];
        ZJKX_YEARS.forEach(y => {
            yearCards.push({
                vod_id: JSON.stringify({ src: 'zjkx', year: y }),
                vod_name: '走近科学 ' + y + '年',
                vod_pic: ZJKX_POSTER,
                vod_remarks: y + '年全部期数',
                vod_content: '走近科学 ' + y + '年 完整视频',
                ext: { src: 'zjkx', year: y },
            });
        });
        return JSON.stringify({ list: yearCards, filter: [] });
    }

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

    // 走近科学 tab：按年份卡片取该年全部期数（mode=0 完整视频）
    if (isZjkx(e.src)) {
        return JSON.stringify(await getZjkxTracks(e));
    }

    // 栏目 tab：抓栏目官网提 TOPC → 取往期视频（mode0 新 + mode1 老）→ 按年份分组
    if (e.lm) {
        const name = e.name || '栏目';
        const vg = String(e.vg || '');
        // 搜索直达卡片可能直接带 topc / filter（无需抓栏目页）
        const filter = String(e.filter || '').trim();
        // 支持调用方传入年份精确筛选（e.year / e.filters.year）
        let wantYear = String(e.year || '').trim();
        if (!wantYear && e.filters && typeof e.filters === 'object') {
            wantYear = String(e.filters.year || '').trim();
        }
        let eps = [];
        // 优先用直达卡片自带的 topc，否则抓栏目页提取
        let topc = String(e.topc || '');
        if (!topc) topc = await pickColumnTopc(e.w || '');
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
        // 关键词过滤：标题含 filter（如「动画城」）才保留
        if (filter) {
            eps = eps.filter(ep => String(ep.title || '').indexOf(filter) >= 0);
        }
        if (wantYear && /^\d{4}$/.test(wantYear)) {
            eps = eps.filter(ep => ep.year === wantYear);
        }
        if (!eps.length && vg && !wantYear && !filter) {
            eps = [{ title: name + '（最新一期）', guid: vg, year: '', time: '' }];
        }
        // 按年份分组返回（XPTV 原生多分组：一组一年，用户可切换）
        const grouped = groupEpisodesByYear(eps, name);
        if (grouped) return JSON.stringify(grouped);
        return JSON.stringify({ list: [{ title: (wantYear ? wantYear + '年' : '') + '（无内容）', tracks: [] }] });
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

    // 0) 老栏目关键词直达：央视搜索索引里没有的老栏目剧集（如「动画城」353集），
    //    直接返回指向栏目往期的卡片，点开后按标题过滤 + 年份分组。
    for (const a of LM_ALIAS) {
        if (kw.indexOf(a.kw) >= 0 || a.kw.indexOf(kw) >= 0) {
            const fullExt = { lm: 1, topc: a.topc, name: a.name, filter: a.filter, from: 'alias' };
            if (!seen.has(a.topc + '|' + a.filter)) {
                seen.add(a.topc + '|' + a.filter);
                cards.push({
                    vod_id: JSON.stringify(fullExt),
                    vod_name: a.name,
                    vod_pic: '',
                    vod_remarks: a.filter ? ('栏目往期·含「' + a.filter + '」') : '栏目往期·全年份',
                    vod_pubdate: '',
                    ext: fullExt,
                });
            }
        }
    }

    // 0b) 走近科学直达：搜「走近科学」返回 tab 入口（全部期数 + 各年份卡片）
    if (kw.indexOf('走近科学') >= 0 || '走近科学'.indexOf(kw) >= 0) {
        ZJKX_YEARS.slice().concat(['']).forEach(y => {
            const fullExt = { src: 'zjkx', year: y, from: 'alias' };
            const key = 'zjkx|' + y;
            if (seen.has(key)) return;
            seen.add(key);
            cards.push({
                vod_id: JSON.stringify(fullExt),
                vod_name: y ? ('走近科学 ' + y + '年') : '走近科学 · 全部期数',
                vod_pic: ZJKX_POSTER,
                vod_remarks: y ? (y + '年全部期数') : '2009-2019 全部期数',
                vod_pubdate: '',
                ext: fullExt,
            });
        });
    }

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
        // 域名放宽到 *.cctv.cn / *.cctv.com 全子域：
        // 「动画城频道版」「动画城之动漫季」在 donghua.cctv.cn 下，写死 tv.cctv.cn 会全漏。
        // 同时兼容 <a title="…"><p class="bre">标题</p></a> 这类短标题卡片。
        const reHref = /(?:href|lanmu1)=["'](https?:\/\/[a-z0-9.-]*cctv\.(?:cn|com)\/[^"']*?\/(VID[AE][A-Za-z0-9]{12,})\.shtml)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi;
        const reTitle = /\btitle=["']([^"']{2,60})["']/i;
        let m;
        while ((m = reHref.exec(html)) !== null) {
            if (DEAD_HOSTS.some(h => m[1].indexOf(h) >= 0)) continue;
            // 先取 a 标签文本；若为空/导航垃圾，退回 <a title="…">
            let title = cleanTitle(m[3]);
            if (!title || title.length < 2) {
                const tm = reTitle.exec(m[0]);
                title = tm ? cleanTitle(tm[1]) : title;
            }
            hits.push({ id: m[2], title: title, isAlbum: m[2].indexOf('VIDA') === 0 });
        }
        // 兜底：单独扫 <a …title="关键词…" href="…/VIDA….shtml"> 形式（bre 短标签块）
        const reBre = /<a[^>]*href=["']https?:\/\/[a-z0-9.-]*cctv\.(?:cn|com)\/[^"']*?\/(VID[AE][A-Za-z0-9]{12,})\.shtml["'][^>]*title=["']([^"']{2,60})["'][^>]*>/gi;
        while ((m = reBre.exec(html)) !== null) {
            if (DEAD_HOSTS.some(h => m[0].indexOf(h) >= 0)) continue;
            const id = m[1];
            const title = cleanTitle(m[2]);
            if (title && !hits.some(h => h.id === id)) {
                hits.push({ id: id, title: title, isAlbum: id.indexOf('VIDA') === 0 });
            }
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
