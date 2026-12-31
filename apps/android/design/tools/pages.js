function empty(k, t, desc, act = '') {
  return `<div class="empty"><div class="seal">${icon(k, 38)}</div><h2>${t}</h2><p>${desc}</p>${act}</div>`;
}
function blocked(m) {
  return S.blocked === 'all' || (m === 3 && S.blocked === 'astro');
}
function unsupported() {
  return (
    head(titles[S.m], historyBtn(), false) +
    body(
      empty(
        'info',
        S.blocked === 'all' ? '本机暂不支持排盘' : '本机暂不支持星盘',
        (S.blocked === 'all'
          ? '当前系统缺少本地排盘所需的组件。'
          : '星历组件无法运行，其他四项仍可正常使用。') + '已保存的记录仍可查看和备份。',
        btn('history', '查看历史', 'secondary')
      )
    ) +
    nav()
  );
}
function launch(wait = false) {
  const m = wait ? S.m : 0;
  return `<div ${wait ? '' : 'data-a="home"'} class="launch ${wait ? '' : 'welcome'} ${wait && !S.skip ? 'anim a' + m : ''}" style="--pic:var(--pic${m})">
 <div class="seal">${icon(wait ? m : 'brand', wait ? 48 : 72)}</div><h1>${wait ? (S.skip ? '正在计算' : titles[m]) : '问春风'}</h1>
 <p>${wait ? (S.skip ? '仍在本机排盘，请稍候。' : '正在本机排盘…') : '遇事不决，可问春风'}</p>
 ${wait ? `<div>${S.skip ? '' : btn('skip', '跳过动画', 'secondary')}${btn('abort', '取消计算', 'text')}</div>` : btn('home', '轻触进入' + icon('next', 18), 'text')}</div>`;
}
function recordTitle(rec) {
  const { m, f } = rec;
  if (rec.old) return '旧版八字记录';
  return m === 2
    ? cats[f.category]
    : e(f.me.name || '未署名') + (m === 4 ? ' × ' + e(f.other.name || '对方') : '');
}
function recordDesc(rec) {
  const { m, f } = rec;
  if (rec.old) return '旧版格式 · 暂无法展示盘面';
  const p = m === 2 ? f.q : f.me;
  return `${modules[m]}${m === 4 ? ' · ' + relations[f.rel] : ''} · ${m === 2 ? p.date : (p.cal === 'lunar' ? '农历' + (p.date.isLeapMonth ? '闰' : '') + ' ' : '') + iso(p.date)} ${m === 3 ? textTime(f) : p.time} ${shortCity(p.city)} ${m < 2 && !p.city ? '<em>未做真太阳时校正</em>' : ''}`;
}
function historyPage(choose) {
  let records = S.records.filter((r) =>
    choose ? r.m === 0 && !r.old : S.filter === 'all' || r.m === +S.filter
  );
  let lastDay = '';
  const list = join(records, (r) => {
    const d = new Date(r.stamp),
      time = pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()),
      dt = d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
    const title = lastDay === dt ? '' : sub(dt);
    lastDay = dt;
    return (
      title +
      `<div class="record">${btn((choose ? 'take:' : 'record:') + r.id, icon(r.m, 25) + `<span>${recordTitle(r)}<small>${recordDesc(r)}</small></span><time>${time}</time>`, 'recordData')}${choose ? '' : ib('delete:' + r.id, 'delete', '删除这条记录')}</div>`
    );
  });
  return (
    head(
      choose ? '选择八字记录' : '命理档案',
      choose ? '' : btn('settings', icon('settings', 18) + '备份与设置', 'text')
    ) +
    (choose
      ? ''
      : seg(
          'filter',
          { all: '全部', a: '八字', b: '紫微', c: '奇门', d: '星座', e: '合盘' },
          S.filter === 'all' ? 'all' : 'abcde'[+S.filter],
          'filters'
        )) +
    body(
      list ||
        empty(
          'book',
          choose ? '暂无可用八字记录' : '暂无记录',
          choose ? '可以返回，直接填写本人资料。' : '起盘后，记录会按时间保存在这里。',
          btn('back', '返回', 'secondary')
        ),
      'pad archives'
    )
  );
}
function settings() {
  return (
    head('备份与设置') +
    body(
      sub(`本机档案 · ${S.records.length} 条`) +
        `<div class="slab">${line('dialog:export', 'save', '导出备份')}${line('import', 'load', '导入备份')}${line('dialog:clear', 'delete', '清除上次本人资料')}</div>` +
        hint('清除本人资料不会删除历史。备份文件请单独妥善保存。', 'after') +
        sub('动效') +
        seg('motion', { auto: '自动', high: '高品质', mid: '平衡', low: '省电' }, S.motion) +
        hint('高品质会增加耗电和发热。跟随系统减弱动画设置。', 'after') +
        sub('关于问春风') +
        `<div class="signature">${icon('brand', 26)}遇事不决，可问春风</div>` +
        `<div class="slab">${line('dialog:privacy', 'shield', '隐私说明')}${line('dialog:license', 'book', '开源许可')}${line('dialog:update', 'info', '联网检查更新', '1.0.0 · 演示')}</div>` +
        hint(
          '交互原型 · 界面定稿。本次体验只在内存中保存，刷新会恢复示例。系统文件和更新均为模拟。',
          'after'
        ),
      'pad'
    )
  );
}
function files() {
  return pageFrame(
    hint('系统文件选择器 · 模拟界面，不读写真实文件。') +
      sub('下载目录') +
      (S.exporting
        ? `<div class="slab">${line('process:export', 'save', '保存「问春风档案.json」')}</div>`
        : `<div class="slab">${line('process:ok', 'book', '问春风档案.json', '有效备份')}${line('process:dup', 'book', '当前档案.json', '重复')}${line('process:corrupt', 'book', '损坏的文件.json')}${line('process:version', 'book', '新版档案.json')}${line('process:failure', 'book', '无法读取.json')}</div>`) +
      btn('back', '取消', 'secondary'),
    S.exporting ? '保存到' : '打开备份'
  );
}
const buttons = (a, t, b = 'close', v = '取消', risk = false) =>
  `<div class="actions">${btn(b, v, 'secondary')}${btn(a, t, risk ? 'danger' : 'primary')}</div>`;
const alertBox = (t, d, a) =>
  `<section class="dialog" role="alertdialog" aria-label="${t}" aria-modal="true"><h2>${t}</h2><p>${d}</p>${a}</section>`;
function modal() {
  const k = S.ov;
  if (['date', 'time', 'detail', 'slot', 'privacy', 'license'].includes(k)) {
    let title,
      content,
      foot = '';
    if (k === 'detail') [title, content] = detail(reading().result, S.key);
    if (k === 'date' || k === 'time') {
      title = (S.target === 'q' ? '起局' : '出生') + (k === 'date' ? '日期' : '时间');
      content = picker();
      foot = primary('ok', '确定');
    }
    if (k === 'slot') {
      title = '大约几点出生';
      content =
        chips(
          'slotPick',
          Object.fromEntries(slots.map((x) => [x.value, x.label])),
          u().f.slot,
          'two'
        ) + hint('按当地时间选择，含起点、不含终点。只展示整个时段中稳定的信息。');
    }
    if (k === 'privacy') {
      title = '隐私说明';
      content = notes([
        '应用无需登录，在本机离线排盘。上次本人资料可单独清除，盘面从历史中逐条删除。',
        '合盘前请先获得对方同意。备份文件含双方生辰，删除本机记录不会删除已导出的副本。',
        '正式版仅在检查更新时访问版本服务，不上传排盘资料。此原型不发起更新请求。',
      ]);
    }
    if (k === 'license') {
      title = '开源许可';
      content = notes([
        '思源宋体简体中文子集 · SIL 开放字体许可 1.1。字体许可原文随原型内置。',
        '排盘所用开源组件含 lunar-javascript、iztro、tyme4ts。正式版在此按构建清单逐项展示许可。',
      ]);
    }
    return `<section class="sheet" role="dialog" aria-modal="true" aria-label="${e(title)}"><div class="handle"></div><div class="sheetHead"><h2>${k === 'detail' && S.key.startsWith('q:') && TRIGRAM[title[0]] ? trigram(title, 18) : ''}${e(title)}</h2>${ib('close', 'close', '关闭')}</div><div class="sheetBody">${content}</div>${foot}</section>`;
  }
  const msg = {
    delete: [
      '删除这条记录？',
      '本机记录删除后无法恢复。已导出的备份不受影响。',
      buttons('confirmDelete', '删除', 'close', '取消', true),
    ],
    clear: [
      '清除上次本人资料？',
      '下次填写将从空白开始。本人草稿同时清除，历史记录不变。',
      buttons('clear', '清除', 'close', '取消', true),
    ],
    replace: [
      '覆盖此模块的草稿？',
      '会把这条记录的资料带回填写页，之前的历史记录保持原样。',
      buttons('replace', '带入'),
    ],
    export: [
      '导出本机档案？',
      '文件含称呼、出生时间、地点及合盘双方资料。请保存到私人位置，勿随意转发。',
      buttons('export', '选择位置'),
    ],
    update: [
      '发现新版本 · 演示',
      '问春风 1.1.0（演示版）优化了星盘阅读。更新会保留本机档案。',
      buttons('dialog:release', '查看更新', 'close', '以后再说'),
    ],
    release: [
      '安装说明',
      '从发布页核对版本与校验值，允许浏览器安装后覆盖更新。此处仅演示，不会下载或安装。',
      primary('close', '知道了'),
    ],
    offline: [
      '未连接网络',
      '检查更新需要网络，离线排盘不受影响。',
      buttons('dialog:update', '重试', 'close', '稍后'),
    ],
    corrupt: [
      '无法识别备份',
      '文件已损坏。没有改动现有档案，请重新选择文件。',
      buttons('import', '重新选择'),
    ],
    version: [
      '备份版本过新',
      '请更新问春风后重新导入，本机档案未改变。',
      primary('close', '知道了'),
    ],
    failure: [
      '备份操作失败',
      '无法读取或写入文件，请检查文件权限与剩余空间。现有记录未改变。',
      buttons('pickFile', '重试'),
    ],
    dup: ['没有新增记录', '文件里的记录已在本机，已全部跳过。', primary('close', '知道了')],
    done: [
      '导入成功',
      `本次新增 ${S.added || 1} 条，已跳过重复记录。`,
      primary('seeHistory', '查看档案'),
    ],
    saved: ['已导出备份', '已模拟保存到下载目录，不会创建真实文件。', primary('close', '知道了')],
    timeout: [
      '计算超时',
      '已停止本次排盘，不会保存迟到的结果。资料已保留。',
      buttons('retry', '重试', 'close', '返回修改'),
    ],
    failed: [
      '排盘没有成功',
      e(S.reason || '本机排盘服务暂不可用，资料已保留。'),
      buttons('retry', '重试', 'close', '返回修改'),
    ],
    saveFail: [
      '结果尚未保存',
      '排盘成功，但无法写入历史。请释放存储空间后重试，或仅查看本次结果。',
      buttons('save', '重试保存', 'justRead', '仅查看'),
    ],
  };
  return alertBox(...msg[k]);
}
function layer() {
  const l = $('#layer');
  l.hidden = !S.ov;
  $('#page').inert = !!S.ov;
  l.innerHTML = S.ov ? `<div class="scrim" data-a="close"></div>` + modal() : '';
  all('.selected,.related').forEach((n) => n.classList.remove('selected', 'related'));
  l.classList.toggle('detailLayer', S.ov === 'detail');
  const showing = S.ov === 'detail';
  l.classList.toggle('starLayer', showing && S.key.startsWith('star:'));
  const rec = reading().result;
  const chart = $('.zframe');
  if (chart && ((showing && S.key.startsWith('palace:')) || $('.is-active', chart))) {
    const name =
      showing && S.key.startsWith('palace:')
        ? rec.payload.chart.palaces[+S.key.split(':')[1]].name
        : '';
    chart.outerHTML = ziwei(rec.payload, rec.f, name);
    $('.zframe + .board-hint').textContent =
      '点任一宫看全部星曜 · 中宫连线 = ' + titleCase(name || '命宫') + '的三方';
  }
  const orbit = $('.wheel-wrap');
  if (orbit && ((showing && S.key.startsWith('star:')) || $('.is-sel,.w-off', orbit))) {
    const key = showing && S.key.startsWith('star:') ? S.key.split(':')[1] : null;
    orbit.innerHTML = astrology(rec.payload, rec.f, key);
  }
  if (showing) all(`[data-a="detail:${S.key}"]`).forEach((node) => node.classList.add('selected'));
}
