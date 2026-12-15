// 抖音放映厅（douyin.com/vs）片库云端抓取器
// 作用：用真实 Chrome 打开放映厅页，让页面自己完成 a_bogus / verifyFp 浏览器签名，
//       拦截 5 个 theater/feed 分类响应，提取每条影片的：
//         · 元数据（aweme_id / desc / author / cover / duration）
//         · play_auth_token（服务端下发的 AWS SigV4 预签名凭证，base64）
//       再把 token base64 解码成 GetPlayInfoToken 查询串，直接写进静态 vs-library.json。
//
// 插件端零签名零 Cookie：getVodPlayback 时拼接
//   https://vod.bytedanceapi.com/?<GetPlayInfoToken>
// 这是服务端预签名的公开凭证，纯 HTTP GET 重放即可拿到 5 档 MP4 直链
// （实测 HTTP 200 / PlayInfoList / 360p~1080p+HDR / 无付费墙 pay_info=null）。
//
// 合规：仅解析平台公开放映厅（免费、无需登录）的播放地址，不碰登录态、不绕付费鉴权。
// 环境变量：
//   OUT_FILE      输出 JSON 路径（默认脚本同目录 vs-library.json）
//   CHROME_PATH   Chrome 可执行文件（默认常见安装路径）

const puppeteer = require('puppeteer-core');
const fs = require('fs');
const path = require('path');

const OUT = process.env.OUT_FILE || path.join(__dirname, 'vs-library.json');
const PAGE = 'https://www.douyin.com/vs';

// custom_album_type → 分类名（按 17:41 实测拦截顺序 + 影片内容核对）
const CATS = [
  { type: 1, id: 'movie',    name: '电影' },
  { type: 2, id: 'series',   name: '剧集' },
  { type: 3, id: 'kids',     name: '少儿动漫' },
  { type: 4, id: 'variety',  name: '综艺' },
  { type: 5, id: 'doc',      name: '纪录片' }
];

function decodeToken(token) {
  // play_auth_token 是 URL-safe base64(JSON)；解出 {"GetPlayInfoToken": "Action=...&..."}
  try {
    let b = String(token).replace(/-/g, '+').replace(/_/g, '/');
    while (b.length % 4) b += '=';
    const json = Buffer.from(b, 'base64').toString('utf8');
    const obj = JSON.parse(json);
    const q = obj.GetPlayInfoToken || obj.getPlayInfoToken || obj.GetPlayInfoUrl || '';
    // 有些版本给的是完整 URL，取查询串即可
    if (/^https?:\/\//i.test(q)) {
      const i = q.indexOf('?');
      return i >= 0 ? q.slice(i + 1) : '';
    }
    return q;
  } catch (e) { return ''; }
}

function firstURL(list) {
  if (Array.isArray(list) && list.length) return String(list[0]);
  return '';
}

function normalizeFeed(body, cat) {
  const out = [];
  let data;
  try { data = typeof body === 'string' ? JSON.parse(body) : body; } catch (e) { return out; }
  const list = data && (data.aweme_list || data.data || data.list) || [];
  for (const a of list) {
    try {
      const id = String(a.aweme_id || a.group_id || '').trim();
      if (!/^\d{8,25}$/.test(id)) continue;
      const desc = String(a.desc || '').trim();
      const auth = ((a.video || {}).token_auth || {});
      const query = decodeToken(auth.play_auth_token || '');
      if (!query || query.indexOf('GetPlayInfo') < 0 || query.indexOf('video_id') < 0) continue;
      const author = a.author || {};
      const cover = firstURL(((a.video || {}).cover || {}).url_list)
                 || firstURL(((a.video || {}).origin_cover || {}).url_list);
      const avatar = firstURL((author.avatar_larger || {}).url_list)
                  || firstURL((author.avatar_thumb || {}).url_list);
      // 片名：去掉「第N集｜」前缀，保留主标题；jack 住一集一部片
      let title = desc.replace(/^第\s*\d+\s*[集期部][｜|]?\s*/, '').trim() || desc;
      if (!title) title = '抖音放映厅影片 ' + id;
      out.push({
        id: id,
        title: title,
        rawTitle: desc,
        kind: cat.id === 'movie' ? 'movie' : 'series',
        category: cat.id,
        categoryName: cat.name,
        synopsis: '',
        posterURL: cover,
        backdropURL: cover,
        avatarURL: avatar,
        author: String(author.nickname || ''),
        authorId: String(a.author_user_id || author.uid || ''),
        duration: Number(a.duration || 0) / 1000,
        shareURL: String(a.share_url || ''),
        playQuery: query,          // 服务端预签名查询串（插件端直接重放）
        // 发布时间仅作排序提示，不作为时效判断（放映厅是片库，不是直播）
        createTime: Number(a.create_time || 0),
        fetchedAt: new Date().toISOString()
      });
    } catch (e) { /* 单条脏数据跳过 */ }
  }
  return out;
}

(async () => {
  const result = {
    updated: new Date().toISOString(),
    source: 'douyin_web_theater_feed_v1',
    categories: CATS.map(c => ({ id: c.id, name: c.name, albumType: c.type })),
    works: [],
    errors: []
  };

  let previous = { works: [] };
  try {
    if (fs.existsSync(OUT)) previous = JSON.parse(fs.readFileSync(OUT, 'utf8'));
  } catch (e) { /* 首次运行没有旧文件 */ }

  const captured = {};   // type -> raw feed body
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled']
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    page.on('response', async (res) => {
      const u = res.url();
      if (u.indexOf('/aweme/v1/web/lvideo/theater/feed') < 0) return;
      try {
        const q = new URL(u).searchParams.get('custom_album_type');
        const type = Number(q || 0);
        const txt = await res.text();
        if (txt && txt.charAt(0) === '{') captured[type] = txt;
      } catch (e) { result.errors.push('feed parse: ' + String(e.message).slice(0, 100)); }
    });

    await page.goto(PAGE, { waitUntil: 'domcontentloaded', timeout: 60000 });
    // 等 5 个分类请求都回来（页面首屏会并发拉全部）
    for (let i = 0; i < 30 && Object.keys(captured).length < CATS.length; i++) {
      await new Promise(r => setTimeout(r, 500));
    }
    // 滚动到底触发 lazy 分类
    try { await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); } catch (e) {}
    await new Promise(r => setTimeout(r, 2500));
  } finally {
    await browser.close();
  }

  const seen = new Set();
  for (const cat of CATS) {
    const raw = captured[cat.type];
    if (!raw) { result.errors.push('分类「' + cat.name + '」未抓到 feed'); continue; }
    const rows = normalizeFeed(raw, cat);
    for (const w of rows) {
      if (seen.has(w.id)) continue;
      seen.add(w.id);
      result.works.push(w);
    }
    console.log('[' + cat.name + '] ' + rows.length + ' 部');
  }

  if (!result.works.length) {
    result.errors.push('本轮 0 部影片，保留上次片库');
    result.works = Array.isArray(previous.works) ? previous.works : [];
  }

  fs.writeFileSync(OUT, JSON.stringify(result, null, 2) + '\n');
  console.log('写入 ' + OUT + ' 共 ' + result.works.length + ' 部, errors=' + result.errors.length);
})().catch(e => {
  console.error('FATAL', e && e.stack || e);
  process.exit(1);
});
