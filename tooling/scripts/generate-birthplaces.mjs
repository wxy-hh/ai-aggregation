#!/usr/bin/env node
/**
 * 生成四学科公用出生城市库（packages/shared/src/birthplace/birthplaces.generated.json）
 *
 * 规则（ADR-0092）：
 * 1. 区县级（level 2）全量保留（约 2853 条）。
 * 2. 街道/乡镇级（level 3）仅保留经度与所在区县相差超过 5 分钟时差（经度差 > 1.25°）的条目
 *    （街道的 id 即所属区县的行政区划代码，可直接按 id 关联区县经度）。
 * 3. 补入原数据缺失的 4 个手工地级市（东莞、中山、嘉峪关、儋州，坐标取自原 cities-china.ts）。
 * 4. 补入台湾主要城市（原数据没有）。
 * 5. 补入星座现有的海外城市（含拼音/英文别名）。
 * 6. 为常用主要城市与港澳台城市附加拼音/英文别名（从原 curated 表继承，并按名称补充少量常用拼音）。
 *
 * 运行：node tooling/scripts/generate-birthplaces.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const raw = JSON.parse(
  readFileSync(path.join(root, 'packages/shared/src/data/china-cities-bazi.json'), 'utf8')
);

/** 常用城市拼音别名（静态字典，小体积） */
const COMMON_ALIASES = {
  北京: ['beijing', 'bj'],
  上海: ['shanghai', 'sh'],
  广州: ['guangzhou', 'gz'],
  深圳: ['shenzhen', 'sz'],
  成都: ['chengdu', 'cd'],
  重庆: ['chongqing', 'cq'],
  杭州: ['hangzhou', 'hz'],
  武汉: ['wuhan', 'wh'],
  西安: ['xian', 'xa'],
  南京: ['nanjing', 'nj'],
  天津: ['tianjin', 'tj'],
  苏州: ['suzhou', 'sz'],
  长沙: ['changsha', 'cs'],
  青岛: ['qingdao', 'qd'],
  沈阳: ['shenyang', 'sy'],
  大连: ['dalian', 'dl'],
  厦门: ['xiamen', 'xm'],
  福州: ['fuzhou', 'fz'],
  昆明: ['kunming', 'km'],
  拉萨: ['lasa', 'lhasa', 'ls'],
  乌鲁木齐: ['wulumuqi', 'urumqi', 'wlmq'],
  兰州: ['lanzhou', 'lz'],
  郑州: ['zhengzhou', 'zz'],
  济南: ['jinan', 'jn'],
  哈尔滨: ['haerbin', 'harbin', 'heb'],
  海口: ['haikou', 'hk'],
  三亚: ['sanya', 'sy'],
  南昌: ['nanchang', 'nc'],
  合肥: ['hefei', 'hf'],
  石家庄: ['shijiazhuang', 'sjz'],
  太原: ['taiyuan', 'ty'],
  南宁: ['nanning', 'nn'],
  贵阳: ['guiyang', 'gy'],
  银川: ['yinchuan', 'yc'],
  西宁: ['xining', 'xn'],
  呼和浩特: ['huhehaote', 'hohhot', 'hhht'],
  宁波: ['ningbo', 'nb'],
  温州: ['wenzhou', 'wz'],
  佛山: ['foshan', 'fs'],
  珠海: ['zhuhai', 'zh'],
  惠州: ['huizhou', 'hz'],
  无锡: ['wuxi', 'wx'],
  常州: ['changzhou', 'cz'],
  徐州: ['xuzhou', 'xz'],
  烟台: ['yantai', 'yt'],
  洛阳: ['luoyang', 'ly'],
  喀什: ['kashi', 'kashgar', 'ks'],
  伊宁: ['yining', 'yn'],
  香港: ['xianggang', 'hongkong', 'hk', 'xg'],
  九龙: ['jiulong', 'kowloon'],
  澳门: ['aomen', 'macau', 'macao', 'am'],
  台北: ['taibei', 'taipei', 'tb'],
  高雄: ['gaoxiong', 'kaohsiung'],
  台中: ['taizhong', 'taichung'],
  台南: ['tainan'],
  新竹: ['xinzhu', 'hsinchu'],
  桃园: ['taoyuan'],
  基隆: ['jilong', 'keelung'],
  花莲: ['hualian', 'hualien'],
  嘉义: ['jiayi', 'chiayi'],
  彰化: ['zhanghua', 'changhua'],
  屏东: ['pingdong', 'pingtung'],
  宜兰: ['yilan', 'ilan'],
  东京: ['dongjing', 'tokyo'],
  首尔: ['shouer', 'seoul'],
  新加坡: ['xinjiapo', 'singapore'],
  伦敦: ['lundun', 'london'],
  巴黎: ['bali', 'paris'],
  柏林: ['bolin', 'berlin'],
  纽约: ['niuyue', 'newyork', 'ny'],
  洛杉矶: ['luoshanji', 'losangeles', 'la'],
  旧金山: ['jiujinshan', 'sanfrancisco', 'sf'],
  温哥华: ['wengehua', 'vancouver'],
  悉尼: ['xini', 'sydney'],
};

const OVERSEAS_CURATED = [
  { name: '东京', fullName: '日本东京', lat: 35.6762, lon: 139.6503, timezone: 'Asia/Tokyo', overseas: true },
  { name: '首尔', fullName: '韩国首尔', lat: 37.5665, lon: 126.978, timezone: 'Asia/Seoul', overseas: true },
  { name: '新加坡', fullName: '新加坡', lat: 1.3521, lon: 103.8198, timezone: 'Asia/Singapore', overseas: true },
  { name: '伦敦', fullName: '英国伦敦', lat: 51.5074, lon: -0.1278, timezone: 'Europe/London', overseas: true },
  { name: '巴黎', fullName: '法国巴黎', lat: 48.8566, lon: 2.3522, timezone: 'Europe/Paris', overseas: true },
  { name: '柏林', fullName: '德国柏林', lat: 52.52, lon: 13.405, timezone: 'Europe/Berlin', overseas: true },
  { name: '纽约', fullName: '美国纽约', lat: 40.7128, lon: -74.006, timezone: 'America/New_York', overseas: true },
  { name: '洛杉矶', fullName: '美国洛杉矶', lat: 34.0522, lon: -118.2437, timezone: 'America/Los_Angeles', overseas: true },
  { name: '旧金山', fullName: '美国旧金山', lat: 37.7749, lon: -122.4194, timezone: 'America/Los_Angeles', overseas: true },
  { name: '温哥华', fullName: '加拿大温哥华', lat: 49.2827, lon: -123.1207, timezone: 'America/Vancouver', overseas: true },
  { name: '悉尼', fullName: '澳大利亚悉尼', lat: -33.8688, lon: 151.2093, timezone: 'Australia/Sydney', overseas: true },
];

const TAIWAN_MAJOR = [
  { name: '台北', fullName: '台湾省台北市', lat: 25.033, lon: 121.5654, timezone: 'Asia/Taipei' },
  { name: '新北', fullName: '台湾省新北市', lat: 25.012, lon: 121.4657, timezone: 'Asia/Taipei' },
  { name: '桃园', fullName: '台湾省桃园市', lat: 24.9936, lon: 121.301, timezone: 'Asia/Taipei' },
  { name: '台中', fullName: '台湾省台中市', lat: 24.1477, lon: 120.6736, timezone: 'Asia/Taipei' },
  { name: '台南', fullName: '台湾省台南市', lat: 22.9999, lon: 120.227, timezone: 'Asia/Taipei' },
  { name: '高雄', fullName: '台湾省高雄市', lat: 22.6273, lon: 120.3014, timezone: 'Asia/Taipei' },
  { name: '基隆', fullName: '台湾省基隆市', lat: 25.1276, lon: 121.7392, timezone: 'Asia/Taipei' },
  { name: '新竹', fullName: '台湾省新竹市', lat: 24.8138, lon: 120.9675, timezone: 'Asia/Taipei' },
  { name: '嘉义', fullName: '台湾省嘉义市', lat: 23.4801, lon: 120.4491, timezone: 'Asia/Taipei' },
  { name: '花莲', fullName: '台湾省花莲市', lat: 23.9772, lon: 121.6044, timezone: 'Asia/Taipei' },
];

const FOUR_EXTRA = [
  { name: '东莞', fullName: '广东省东莞市', lat: 23.0207, lon: 113.7518 },
  { name: '中山', fullName: '广东省中山市', lat: 22.517, lon: 113.3928 },
  { name: '嘉峪关', fullName: '甘肃省嘉峪关市', lat: 39.7729, lon: 98.2899 },
  { name: '儋州', fullName: '海南省儋州市', lat: 19.5211, lon: 109.5808 },
];

function timezoneForId(id) {
  if (id.startsWith('81')) return 'Asia/Hong_Kong';
  if (id.startsWith('82')) return 'Asia/Macau';
  return 'Asia/Shanghai';
}

const districts = raw.cities.filter((c) => c.level === 2);
const byId = new Map(districts.map((c) => [c.id, c]));

const outliers = raw.cities.filter((c) => {
  const parent = byId.get(c.id);
  // 经度差 > 1.25° 相当于 5 分钟时差
  return c.level === 3 && Boolean(parent) && Math.abs(c.lon - (parent ? parent.lon : c.lon)) * 4 > 5;
});

const entries = [];
const seen = new Set();

function push(item) {
  const key = `${item.name}|${item.lat.toFixed(4)}|${item.lon.toFixed(4)}|${item.timezone}`;
  if (!seen.has(key)) {
    seen.add(key);
    const nameCore = item.name.replace(/市$/, '');
    const aliases = new Set(item.aliases || []);
    const extra = COMMON_ALIASES[item.name] || COMMON_ALIASES[nameCore];
    if (extra) extra.forEach((a) => aliases.add(a));
    // 区县行（如「北京市北京城区东城区」）继承所属城市的拼音别名
    if (!item.overseas) {
      for (const [cityKey, list] of Object.entries(COMMON_ALIASES)) {
        if (cityKey.length >= 2 && !['香港', '澳门', '台北', '东京'].includes(cityKey) && item.fullName.includes(cityKey)) {
          list.forEach((a) => aliases.add(a));
        }
      }
    }
    entries.push({
      name: item.name,
      fullName: item.fullName,
      lat: item.lat,
      lon: item.lon,
      timezone: item.timezone,
      overseas: Boolean(item.overseas),
      aliases: [...aliases],
    });
  }
}

for (const c of districts) {
  push({
    name: c.name,
    fullName: c.fullName,
    lat: c.lat,
    lon: c.lon,
    timezone: timezoneForId(c.id),
  });
}

for (const c of outliers) {
  push({
    name: c.name,
    fullName: c.fullName,
    lat: c.lat,
    lon: c.lon,
    timezone: timezoneForId(c.id),
  });
}

for (const c of FOUR_EXTRA) {
  push({ ...c, timezone: 'Asia/Shanghai' });
}

for (const c of TAIWAN_MAJOR) {
  push(c);
}

for (const c of OVERSEAS_CURATED) {
  push(c);
}

entries.sort((a, b) => (a.fullName < b.fullName ? -1 : a.fullName > b.fullName ? 1 : 0));

const outPath = path.join(root, 'packages/shared/src/birthplace/birthplaces.generated.json');
writeFileSync(
  outPath,
  JSON.stringify({ version: 1, total: entries.length, outlierCount: outliers.length, places: entries })
);

console.log(
  JSON.stringify({
    written: outPath,
    districts: districts.length,
    outliers: outliers.length,
    total: entries.length,
  })
);
