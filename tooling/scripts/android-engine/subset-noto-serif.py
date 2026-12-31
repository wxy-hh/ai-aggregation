#!/usr/bin/env python3
"""安卓应用宋体子集生成（工单 08）。

做三件事：
1. 按固定 URL 下载 Noto Serif SC 的 Regular / Bold（OFL 授权），校验 sha256；
2. 按 GBK 全字集（21003 汉字 + 符号）做子集，两个字重各一份，改名为「明理宋体」；
3. 断言引擎包与断语库里出现的汉字全在子集内，缺字即失败。

子集是修改版：原字体名不再沿用（改名成 Mingli Serif SC），许可全文随包放在
apps/android/app/src/main/res/raw/ofl_noto_serif_sc.txt。

用法（用 .scratch 里的 venv，不动系统 Python）：
    .scratch/android-app-shell/venv/bin/python tooling/scripts/android-engine/subset-noto-serif.py
"""
from __future__ import annotations

import hashlib
import re
import sys
import urllib.request
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

REPO = Path(__file__).resolve().parents[3]
CACHE = REPO / '.scratch/android-app-shell/fonts'
FONT_OUT = REPO / 'apps/android/app/src/main/res/font'
RAW_OUT = REPO / 'apps/android/app/src/main/res/raw'
ENGINE_SRC = REPO / 'packages/destiny-engine/src'

# 下载源固定到 noto-cjk 的 Serif2.003 tag；sha256 为该 tag 下的实测值
BASE_URL = 'https://raw.githubusercontent.com/notofonts/noto-cjk/Serif2.003'
SOURCES = [
    {
        'file': 'NotoSerifSC-Regular.otf',
        'url': f'{BASE_URL}/Serif/SubsetOTF/SC/NotoSerifSC-Regular.otf',
        'sha256': 'e8f396decc1f0963a016a989c3d8852e863d1350996f573860a80767c83a1cd3',
        'ps': 'MingliSerifSC-Regular',
        'subfamily': 'Regular',
        'out': 'mingli_serif_sc_regular.otf',
    },
    {
        'file': 'NotoSerifSC-Bold.otf',
        'url': f'{BASE_URL}/Serif/SubsetOTF/SC/NotoSerifSC-Bold.otf',
        'sha256': '24693d48bdb9152f0a06b02af625638a1097abd6de4010ebba027f6e82710527',
        'ps': 'MingliSerifSC-Bold',
        'subfamily': 'Bold',
        'out': 'mingli_serif_sc_bold.otf',
    },
]
LICENSE_URL = f'{BASE_URL}/Serif/LICENSE'
LICENSE_SHA256 = ''  # 许可文本不校验哈希（会随 tag 变），只随包分发

FAMILY = 'Mingli Serif SC'
COPYRIGHT = (
    '© 2017-2024 Adobe (http://www.adobe.com/). '
    '子集化用于命理工作台安卓应用，依据 SIL Open Font License 1.1 分发，'
    '许可全文见 res/raw/ofl_noto_serif_sc.txt。'
)
LICENSE_DESCRIPTION = (
    'This Font Software is licensed under the SIL Open Font License, Version 1.1. '
    '子集版本，许可全文见 res/raw/ofl_noto_serif_sc.txt。'
)

# 只扫「GBK 覆盖范围内」的汉字与扩展 A 区：U+9FA5 之上（U+9FFF 等）只出现在正则区间端点里，
# 不是显示用字；落在扩展 A 区（U+3400–U+4DBF）则是真正缺字，必须报出来。
CJK_RE = re.compile(r'[㐀-䶿一-龥]')


def log(message: str) -> None:
    print(f'[subset] {message}')


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''):
            digest.update(chunk)
    return digest.hexdigest()


def fetch(url: str, target: Path) -> None:
    if target.exists():
        log(f'已缓存 {target.name}')
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    log(f'下载 {url}')
    with urllib.request.urlopen(url, timeout=300) as response:  # noqa: S310 —— 固定 URL
        target.write_bytes(response.read())


def gbk_charset() -> set[str]:
    """GBK 全字符集：21003 个汉字 + 符号区。"""
    chars: set[str] = set()
    for b1 in range(0x81, 0xFF):
        for b2 in range(0x40, 0xFF):
            if b2 == 0x7F:
                continue
            try:
                chars.add(bytes([b1, b2]).decode('gbk'))
            except UnicodeDecodeError:
                continue
    return chars


def build_charset() -> set[str]:
    chars = gbk_charset()
    chars.update(chr(code) for code in range(0x20, 0x7F))  # ASCII 可见字符
    chars.update('　、。，．；：？！…—–·「」『』【】〔〕（）％＋－×÷＝＜＞￥＄')  # 常用中文标点补齐
    chars.discard('\n')
    chars.discard('\r')
    return chars


def engine_cjk_chars() -> set[str]:
    """引擎包与断语库里出现的汉字（子集必须全覆盖）。"""
    found: set[str] = set()
    for path in ENGINE_SRC.rglob('*'):
        if path.suffix not in {'.ts', '.tsx', '.json'} or not path.is_file():
            continue
        found.update(CJK_RE.findall(path.read_text(encoding='utf-8')))
    return found


def subset_font(source: Path, target: Path, charset: set[str], ps_name: str, subfamily: str) -> int:
    font = TTFont(str(source))

    options = subset.Options()
    options.layout_features = []  # 不带 OpenType 排版特性，中文正文用不到
    options.hinting = False
    options.desubroutinize = True
    options.drop_tables += ['DSIG']
    options.recalc_bounds = True
    options.notdef_outline = True

    subsetter = subset.Subsetter(options=options)
    subsetter.populate(text=''.join(sorted(charset)))
    subsetter.subset(font)

    # 改名：子集是修改版，不沿用原字体名
    name_table = font['name']
    name_table.names = [record for record in name_table.names if record.nameID not in (0, 1, 2, 3, 4, 6, 16, 17)]
    name_table.setName(COPYRIGHT, 0, 3, 1, 0x409)
    name_table.setName(FAMILY, 1, 3, 1, 0x409)
    name_table.setName(subfamily, 2, 3, 1, 0x409)
    name_table.setName(f'{FAMILY} {subfamily}', 3, 3, 1, 0x409)
    name_table.setName(f'{FAMILY} {subfamily}', 4, 3, 1, 0x409)
    name_table.setName(ps_name, 6, 3, 1, 0x409)
    name_table.setName(LICENSE_DESCRIPTION, 13, 3, 1, 0x409)
    name_table.setName('http://scripts.sil.org/OFL', 14, 3, 1, 0x409)
    name_table.setName(FAMILY, 16, 3, 1, 0x409)
    name_table.setName(subfamily, 17, 3, 1, 0x409)

    target.parent.mkdir(parents=True, exist_ok=True)
    font.save(str(target))
    return target.stat().st_size


def main() -> int:
    CACHE.mkdir(parents=True, exist_ok=True)
    for source in SOURCES:
        fetch(source['url'], CACHE / source['file'])
        actual = sha256_of(CACHE / source['file'])
        if actual != source['sha256']:
            log(f"❌ {source['file']} sha256 不符：期望 {source['sha256']}，实际 {actual}")
            return 1
        log(f"{source['file']} sha256 通过")

    fetch(LICENSE_URL, CACHE / 'LICENSE')
    license_text = (CACHE / 'LICENSE').read_text(encoding='utf-8')
    if 'SIL OPEN FONT LICENSE' not in license_text:
        log('❌ 许可文本不是 SIL OFL 1.1')
        return 1
    RAW_OUT.mkdir(parents=True, exist_ok=True)
    (RAW_OUT / 'ofl_noto_serif_sc.txt').write_text(license_text, encoding='utf-8')
    log(f'许可文本写入 {RAW_OUT.relative_to(REPO)}/ofl_noto_serif_sc.txt')

    charset = build_charset()
    log(f'字符集：{len(charset)} 个码位')

    missing = engine_cjk_chars() - charset
    if missing:
        log(f'❌ 引擎包里有 {len(missing)} 个字不在子集内：{"".join(sorted(missing))}')
        return 1
    log(f'引擎包汉字全部覆盖（{len(engine_cjk_chars())} 个不同汉字）')

    for source in SOURCES:
        size = subset_font(
            CACHE / source['file'],
            FONT_OUT / source['out'],
            charset,
            source['ps'],
            source['subfamily'],
        )
        log(f"{source['out']}：{size / 1024 / 1024:.2f} MB")

    return 0


if __name__ == '__main__':
    sys.exit(main())
