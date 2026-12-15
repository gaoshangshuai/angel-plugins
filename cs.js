'use strict';
// V20261209 八 tab 版离线验证：mock 网络层，只验证纯逻辑与内嵌数据完整性
const fs = require('fs');

// XPTV 全局 mock
global.$fetch = {
    async get(url, conf) {
        // 所有网络请求返回空，验证内嵌数据分支（走近科学/重温经典）不依赖网络
        return { status: 200, headers: { 'content-type': 'application/json' }, data: {} };
    },
};
global.createCheerio = () => ({ load: () => () => ({}) });

const code = fs.readFileSync(__dirname + '/CCTV片库.js', 'utf8');
const API = new Function(code + ';return {getConfig,getCards,getTracks,getPlayinfo,search,CLASSIC_DATA,CLASSIC_ORDER,EXTRA_DATA,EXTRA_ORDER,ZJKX_BUILTIN,ZJKX_YEARS,buildM3u8,BR,BR_FALLBACK};')();

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
    console.log((cond ? '  OK  ' : '  FAIL') + '  ' + name + (extra ? ' | ' + extra : ''));
    cond ? pass++ : fail++;
};

(async () => {
    console.log('=== 1. getConfig 八 tab ===');
    const cfg = JSON.parse(await API.getConfig());
    const names = cfg.tabs.map(t => t.name);
    console.log('  tabs: ' + names.join(' / '));
    ok('正好八个 tab', names.length === 8, '实际 ' + names.length);
    const expect = ['少儿', '动画', '走近科学', '重温经典', '电视剧', '动画片', '纪录片', '特别节目'];
    ok('tab 名称与顺序一致', expect.every((n, i) => names[i] === n));

    console.log('\n=== 2. 常量与档位 ===');
    ok('BR=850', API.BR === 850, 'BR=' + API.BR);
    ok('BR_FALLBACK=450', API.BR_FALLBACK === 450);
    const u850 = API.buildM3u8('a'.repeat(32), null, 850);
    const u450 = API.buildM3u8('a'.repeat(32), null, 450);
    ok('850 URL 拼正确', u850.indexOf('/asp/hls/850/') > 0 && u850.endsWith('/850.m3u8'), u850);
    ok('450 URL 拼正确', u450.indexOf('/asp/hls/450/') > 0 && u450.endsWith('/450.m3u8'), u450);

    console.log('\n=== 3. CLASSIC_DATA 内嵌数据完整性 ===');
    ok('CLASSIC_ORDER 44 个', API.CLASSIC_ORDER.length === 44, '实际 ' + API.CLASSIC_ORDER.length);
    const cd = API.CLASSIC_DATA;
    const missing = API.CLASSIC_ORDER.filter(id => !cd[id]);
    ok('44 个专辑数据齐全', missing.length === 0, missing.join(','));
    let totalEps = 0;
    let br450 = [];
    API.CLASSIC_ORDER.forEach(id => {
        const d = cd[id];
        if (!d) return;
        totalEps += (d.eps || []).length;
        if (d.br === 450) br450.push(d.name);
        // guid 必须是 32 位 hex
        (d.eps || []).forEach(e => {
            if (!/^[a-f0-9]{32}$/i.test(e[1])) br450.push('BADGUID:' + d.name + ':' + e[1]);
        });
    });
    console.log('  总集数: ' + totalEps + ' | 450 专辑: ' + br450.filter(n => !n.startsWith('BADGUID')).join('、'));
    ok('总集数 >= 1700', totalEps >= 1700, '实际 ' + totalEps);
    ok('8 个老专辑标 450', br450.filter(n => !n.startsWith('BADGUID')).length === 8, '实际 ' + br450.filter(n => !n.startsWith('BADGUID')).length);
    ok('所有 guid 均为 32 位 hex', br450.filter(n => n.startsWith('BADGUID')).length === 0);

    console.log('\n=== 4. ZJKX_BUILTIN 走近科学 ===');
    const yrs = Object.keys(API.ZJKX_BUILTIN);
    let zjTotal = 0;
    yrs.forEach(y => zjTotal += (API.ZJKX_BUILTIN[y] || []).length);
    console.log('  年份分组: ' + yrs.join(',') + ' | 总期数: ' + zjTotal);
    ok('走近科学年份分组 = 11 (2009-2019)', yrs.length === 11, '实际 ' + yrs.length);
    ok('走近科学总期数 >= 3000', zjTotal >= 3000, '实际 ' + zjTotal);

    console.log('\n=== 5. getCards 重温经典（内嵌，不断网依赖）===');
    const jd = JSON.parse(await API.getCards(JSON.stringify({ src: 'jd' })));
    console.log('  卡片数: ' + jd.list.length + ' | 首卡: ' + jd.list[0].vod_name + ' | 末卡: ' + jd.list[jd.list.length - 1].vod_name);
    ok('重温经典卡片 >= 40', jd.list.length >= 40, '实际 ' + jd.list.length);
    ok('写死剧置顶（首卡带[经典剧集]）', jd.list[0].vod_name.indexOf('[经典剧集]') >= 0);
    const shuihu = jd.list.find(c => c.vod_name.indexOf('水浒传') >= 0);
    ok('水浒传标清备注', shuihu && shuihu.vod_remarks.indexOf('标清') >= 0, shuihu && shuihu.vod_remarks);
    // 西游记（86版）与写死的「西游记」同名，按设计被去重，取而代之的是置顶写死卡；
    // 经典动画版西游记 grp=经典动画 被特意保留。这里验证去重后两张卡都在且无标清标记。
    const xyCards = jd.list.filter(c => c.vod_name.indexOf('西游记') >= 0);
    console.log('  西游记相关卡: ' + xyCards.map(c => c.vod_name + '(' + c.vod_remarks + ')').join(' / '));
    ok('西游记去重后仍有可点卡片', xyCards.length >= 2, '实际 ' + xyCards.length);
    ok('西游记相关卡无标清标记（均为850）', xyCards.every(c => c.vod_remarks.indexOf('标清') < 0));
    const jd2 = JSON.parse(await API.getCards(JSON.stringify({ src: 'jd', page: 2 })));
    ok('page>1 返回空（防重复循环）', jd2.list.length === 0);

    console.log('\n=== 6. getCards 走近科学年份卡片 ===');
    const zj = JSON.parse(await API.getCards(JSON.stringify({ src: 'zjkx' })));
    ok('走近科学首屏有年份卡片', zj.list.length >= 12, '实际 ' + zj.list.length);
    ok('含"全部期数"入口', zj.list.some(c => c.vod_name.indexOf('全部期数') >= 0));
    const zj2 = JSON.parse(await API.getCards(JSON.stringify({ src: 'zjkx', page: 2 })));
    ok('走近科学 page>1 返回空', zj2.list.length === 0);

    console.log('\n=== 7. getTracks 450 回退标记 ===');
    const tr450 = JSON.parse(await API.getTracks(JSON.stringify({ src: 'jd', id: 'VIDA1354368133415426' }))); // 水浒传
    const eps450 = tr450.list[0].tracks;
    ok('水浒传剧集非空', eps450.length > 0, eps450.length + ' 集');
    ok('水浒传 URL 走 450', eps450[0].url.indexOf('/asp/hls/450/') > 0, eps450[0].url);
    ok('水浒传 ext.q=450', eps450[0].ext.q === 450);
    const tr850 = JSON.parse(await API.getTracks(JSON.stringify({ src: 'jd', id: 'VIDA1355733203894570' }))); // 西游记86
    const eps850 = tr850.list[0].tracks;
    ok('西游记 URL 走 850', eps850[0].url.indexOf('/asp/hls/850/') > 0, eps850[0].url);
    ok('西游记无 q 标记', eps850[0].ext.q === undefined);

    console.log('\n=== 8. search 剧名直达 ===');
    const s = JSON.parse(await API.search(JSON.stringify({ keyword: '康熙王朝' })));
    ok('搜索康熙王朝有结果', Array.isArray(s.list) && s.list.length > 0, '结果 ' + (s.list ? s.list.length : 0));

    console.log('\n====== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ======');
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error('EXCEPTION', e); process.exit(2); });
