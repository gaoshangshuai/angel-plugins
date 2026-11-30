// 小红书官媒直播 —— 云端房号抓取器（GitHub Actions / 本地均可运行）
//
// 为什么要浏览器：搜索接口由网关强制校验 x-s / x-s-common / x-t 签名
// （纯 HTTP 重放一律 406），签名由页面里的 window._webmsxyw 生成并与 a1
// 登录态绑定，插件内无法复现。本脚本让真实 Chrome 自己完成签名，
// 只把「房号」这类公开结果写进静态 JSON，Cookie 只从环境变量读取。
//
// 双通道（实测 6 个官媒互补，缺一不可）：
//   ① onebox    : POST edith.../api/sns/web/v1/search/onebox
//                  data.onebox_list[].user_one_box.live_info
//                  覆盖 央视网 / 快看 / 新华网 / 学习强国
//   ② search/notes: so.../api/sns/web/v2/search/notes
//                  data.items[] 里 model_type="live_v2" 的直播卡片
//                  live_card.live_host_info.user_id = 永久主页 ID
//                  live_card.live.room_id = 本场房号
//                  覆盖 参考消息 / 央视频（这两个词在 onebox 恒返回
//                  {"success":false,"data":{}}，必须走 notes 通道）
// 两个通道都按响应自带的永久 user_id 归属频道，不依赖「当前搜的是哪个词」。
//
// 输出：rooms-live.json（插件每 60 秒拉取一次，自动点亮 6 个官媒）

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const puppeteer = require('puppeteer-core');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';
const OUT = process.env.OUT_FILE || path.join(__dirname, 'rooms-live.json');

// 只存永久不变的主播主页 ID + 搜索关键词
const CHANNELS = [
  { id: 'cctv',    name: '央视网',   homeId: '6470182e000000002a03454a' },
  { id: 'kuaikan', name: '快看',     homeId: '6407d96c000000001f032ae5' },
  { id: 'ckxx',    name: '参考消息', homeId: '63c6460a0000000026007fcd' },
  { id: 'ysp',     name: '央视频',   homeId: '5eac59390000000001006d11' },
  { id: 'xhw',     name: '新华网',   homeId: '63301151000000002303b082' },
  { id: 'xxqg',    name: '学习强国', homeId: '6790bdb1000000000403718b' }
];
const BY_HOME = new Map(CHANNELS.map(c => [c.homeId.toLowerCase(), c]));
// 个别官媒在搜索里会以别名/矩阵号出现；只在该频道本次没抓到时额外试一次
const ALIASES = { xhw: ['新华社'] };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/chrome'
  ].filter(Boolean);
  for (const p of candidates) { try { if (fs.existsSync(p)) return p; } catch (e) {} }
  try { return execSync('which google-chrome || which chromium || which chromium-browser', { encoding: 'utf8' }).trim().split('\n')[0]; }
  catch (e) { return ''; }
}

function parseCookies(str) {
  return String(str || '').split(';').map(s => s.trim()).filter(Boolean).map(s => {
    const i = s.indexOf('=');
    return { name: s.slice(0, i), value: s.slice(i + 1), domain: '.xiaohongshu.com', path: '/' };
  });
}

function rec(ch, rid, extra) {
  const e = extra || {};
  return {
    id: ch.id,
    roomId: String(rid),
    status: 2,
    title: String(e.title || ''),
    cover: String(e.cover || '').split('?')[0],
    host: String(e.host || ch.name),
    homeId: ch.homeId,
    xsecToken: String(e.xsecToken || ''),
    flvUrl: String(e.flvUrl || ''),
    startTime: Number(e.startTime || 0),
    source: String(e.source || '')
  };
}

// 免签名探活：直播间页 SSR 的 roomInfo.status === 2 表示本场仍在播。
// 用于判定「本次没抓到、但上次表里有」的房号是否该继续保留，避免下播后残留。
function extractObject(text, key) {
  const k = '"' + key + '"';
  const i = text.indexOf(k);
  if (i < 0) return null;
  const start = text.indexOf('{', i + k.length);
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let j = start; j < text.length; j++) {
    const ch = text.charAt(j);
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else {
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') { depth--; if (depth === 0) return text.slice(start, j + 1); }
    }
  }
  return null;
}

async function verifyRoom(rid) {
  try {
    const r = await fetch('https://www.xiaohongshu.com/livestream/' + rid + '?source=web_live_list', {
      headers: { 'User-Agent': MOBILE_UA, 'Referer': 'https://app.xhs.cn/' },
      signal: AbortSignal.timeout(12000)
    });
    const html = await r.text();
    const raw = extractObject(html, 'liveStream');
    if (!raw) return false;
    const d = JSON.parse(raw.replace(/\bundefined\b/g, 'null'));
    return Number(((d.roomData || {}).roomInfo || {}).status) === 2;
  } catch (e) { return false; }
}

// 通道① onebox 响应 → 当前房号
function pickOnebox(body) {
  let d;
  try { d = JSON.parse(body); } catch (e) { return []; }
  const list = (d && d.data && d.data.onebox_list) || [];
  const out = [];
  for (const item of list) {
    const u = item && item.user_one_box;
    if (!u || !u.live_info) continue;
    const li = u.live_info;
    if (Number(li.status) !== 2) continue;            // 2 = 直播中
    const rid = String(li.room_id || (li.room_id_token && li.room_id_token.room_id) || '');
    if (!/^\d{10,24}$/.test(rid)) continue;
    const lm = /user\/([0-9a-f]{24})/i.exec(String(u.link || ''));
    const hid = String(li.user_id || u.id || (lm && lm[1]) || '').toLowerCase();
    const ch = BY_HOME.get(hid);
    if (!ch) continue;                                // 只认 6 个绑定官媒
    const link = String(li.link || '');
    const flv = /flvUrl=([^&]+)/.exec(link);
    out.push(rec(ch, rid, {
      title: li.title || u.title, cover: u.image,
      host: u.title, xsecToken: li.xsec_token || (li.room_id_token && li.room_id_token.xsec_token),
      flvUrl: flv ? decodeURIComponent(flv[1]) : '',
      startTime: li.start_time, source: 'onebox'
    }));
  }
  return out;
}

// 通道② search/notes 里的 live_v2 直播卡片 → 当前房号
function pickNotes(body) {
  let d;
  try { d = JSON.parse(body); } catch (e) { return []; }
  const items = (d && d.data && d.data.items) || [];
  const out = [];
  for (const it of items) {
    if (!it || it.model_type !== 'live_v2') continue;
    const card = it.live_card || {};
    const live = card.live || {};
    const host = card.live_host_info || {};
    const hid = String(host.user_id || '').toLowerCase();
    const ch = BY_HOME.get(hid);
    if (!ch) continue;                                // 按永久主播 ID 精确归属
    const rid = String(live.room_id || it.id || '');
    if (!/^\d{10,24}$/.test(rid)) continue;
    out.push(rec(ch, rid, {
      title: live.name || '', cover: live.cover || (live.cover_info && live.cover_info.cover_image),
      host: host.nickname || ch.name,
      xsecToken: live.xsec_token || it.xsec_token,
      flvUrl: '', startTime: 0, source: 'search_notes_live_v2'
    }));
  }
  return out;
}

(async () => {
  const chrome = findChrome();
  if (!chrome) throw new Error('Chrome not found. Set CHROME_PATH or install browser-actions/setup-chrome.');
  const cookies = parseCookies(process.env.XHS_COOKIE);
  if (!cookies.length) console.warn('[warn] XHS_COOKIE 为空：搜索接口需要登录态，可能拿不到房号');

  const browser = await puppeteer.launch({
    executablePath: chrome, headless: 'new', ignoreHTTPSErrors: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled', '--lang=zh-CN']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.setUserAgent(UA);
  if (cookies.length) await page.setCookie(...cookies);

  const live = {};          // 本次抓到的在播房间，按响应里的永久 user_id 归属
  let validResponses = 0;   // 本次拿到多少次有效搜索响应
  page.on('response', async r => {
    const url = r.url();
    const isOnebox = /\/api\/sns\/web\/v1\/search\/onebox/.test(url);
    const isNotes = /\/api\/sns\/web\/v2\/search\/notes/.test(url);
    if (!isOnebox && !isNotes) return;
    let body = '';
    try { body = await r.text(); } catch (e) { body = ''; }
    if (body.length < 40) return;
    const hits = isOnebox ? pickOnebox(body) : pickNotes(body);
    if (!hits.length) return;                       // 空结果不计入「有效响应」
    validResponses++;
    for (const hit of hits) live[hit.id] = hit;
  });

  const result = { updated: new Date().toISOString(), source: 'web_search_onebox+notes_live_v2', channels: {}, errors: [] };
  let previous = {};
  try { previous = (JSON.parse(fs.readFileSync(OUT, 'utf8')).channels) || {}; } catch (e) {}

  let captchaHits = 0;
  for (const ch of CHANNELS) {
    // 先用免签名 SSR 探活上次的房号：仍在播就不发搜索请求。
    // 实测「6 频道 × 2 关键词 = 12 次搜索 / 轮」连续几轮会把账号打到
    // website-login/captcha（要求 App 扫码）；按需搜索可把常规一轮降到 2~3 次。
    const old = previous[ch.id];
    if (old && Number(old.status) === 2 && /^\d{10,24}$/.test(String(old.roomId || '')) &&
        await verifyRoom(String(old.roomId))) {
      live[ch.id] = Object.assign({}, old, { source: 'cached_ssr_verified' });
      console.log('[keep] ' + ch.name + ' ' + old.roomId + ' 仍在播，跳过搜索');
      continue;
    }

    const urls = [
      'https://www.xiaohongshu.com/search_result?keyword=' + encodeURIComponent(ch.name + ' 直播'),
      'https://www.xiaohongshu.com/search_result?keyword=' + encodeURIComponent(ch.name) + '&type=live'
    ];
    for (const alias of (ALIASES[ch.id] || [])) {
      urls.push('https://www.xiaohongshu.com/search_result?keyword=' + encodeURIComponent(alias) + '&type=live');
    }
    for (const url of urls) {
      const before = validResponses;
      try {
        await page.goto('about:blank');
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
        for (let i = 0; i < 18 && validResponses === before; i++) await sleep(500);
        const title = await page.evaluate(() => document.title).catch(() => '');
        if (/website-login\/captcha|安全验证|请求太频繁/.test(page.url() + title)) {
          captchaHits++;
          result.errors.push(ch.id + ': 触发小红书安全验证，本轮停止搜索（需账号本人在 App 扫码解除）');
          break;                       // 立刻止损，避免风控越打越深
        }
      } catch (e) {
        result.errors.push(ch.id + ': ' + String(e.message).slice(0, 120));
      }
      await sleep(1200 + Math.floor(Math.random() * 1200));
    }
    if (captchaHits > 0) break;        // 已被风控，剩余频道一律不再请求
  }
  await browser.close();
  if (captchaHits > 0) console.log('[warn] 本轮命中安全验证 ' + captchaHits + ' 次；搜索通道被限流，已在日志中标注');

  // 按频道合并：本次抓到的直接覆盖；本次没抓到的旧房号做一次免签名 SSR 探活，
  // 仍在播就保留（避免搜索抖动导致卡片突然变灰），已下播就删掉。
  // 全线失败（风控 / Cookie 过期）时完全保留上次结果，避免列表突然全灭。
  result.channels = Object.assign({}, previous);
  // live 里可能含有「SSR 探活保住、本轮没发任何搜索」的频道，也算有效结果
  if (validResponses > 0 || Object.keys(live).length > 0) {
    Object.assign(result.channels, live);
    for (const ch of CHANNELS) {
      if (live[ch.id]) continue;
      const old = previous[ch.id];
      if (!old) continue;
      if (Number(old.status) !== 2 || !/^\d{10,24}$/.test(String(old.roomId || ''))) {
        delete result.channels[ch.id];   // 清掉上次的非在播/非法记录
        continue;
      }
      const ok = await verifyRoom(String(old.roomId));
      if (ok) result.channels[ch.id] = Object.assign({}, old, { source: 'cached_ssr_verified' });
      else delete result.channels[ch.id];
    }
  } else {
    result.errors.push('all requests failed: 可能 Cookie 过期或触发风控，已保留上次房号');
  }

  for (const ch of CHANNELS) {
    const r = result.channels[ch.id];
    console.log((r ? '[ok]  ' : '[--]  ') + ch.name + (r ? ' -> ' + r.roomId + ' (' + (r.source || 'cached') + ')' : ' 未开播/无结果'));
  }
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n');
  console.log('\nwrote ' + OUT + ' | valid responses: ' + validResponses + ' | live channels: ' + Object.keys(result.channels).length + ' | errors: ' + result.errors.length);
})().catch(e => { console.error('FATAL: ' + e.message); process.exit(1); });
