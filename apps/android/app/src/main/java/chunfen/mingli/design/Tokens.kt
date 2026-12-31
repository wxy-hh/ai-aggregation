package chunfen.mingli.design

import androidx.compose.ui.graphics.Color

/**
 * 夜幕主题的设计令牌（唯一事实源：安卓视觉样稿的生成器 `apps/android/design/tools/build-mockups.mjs`）。
 *
 * 色值逐项对应样稿里的四组色：
 * - 夜幕 CSS 变量（`themeVars('night')`）：表面、文字、强调色、五行、十神、四化；
 * - 十四主星（`STAR_COLORS_NIGHT`）；
 * - 庙旺落陷（`BRI_NIGHT`）；
 * - 占星行星（`PLANET_COLOR`，在 `mockup-rest.mjs` 里）。
 *
 * 校验命令：`node tooling/scripts/android-engine/check-theme-tokens.mjs`
 * —— 改这里必须同时改样稿（或反过来），否则校验会红。
 *
 * 命名规则：CSS 变量去掉 `--` 后按 `-` 分段转驼峰（`--panel-line` → `panelLine`）。
 * `rgba()` 的 alpha 按四舍五入换算成 8 位（0.86 → 219 = 0xDB）。
 */
object MingliTokens {

    /* ── 表面与描边 ── */
    val bg = Color(0xFF07080D)
    val bg2 = Color(0xFF0C0E16)
    val bg3 = Color(0xFF10131C)
    val panel = Color(0xDB0C1128)
    val panelLine = Color(0x2EE7C873)
    val palace = Color(0xEB121830)
    val palaceLine = Color(0x1AFFFFFF)
    val center = Color(0xF70D1330)
    val centerLine = Color(0x42E7C873)
    val line = Color(0x1AFFFFFF)
    val surface1 = Color(0x17A6AED2)
    val surface2 = Color(0x29A6AED2)
    val trine = Color(0x42E7C873)

    /* ── 文字 ── */
    val t1 = Color(0xFFEDE7DA)
    val t2 = Color(0xFFC9C4D8)
    val t3 = Color(0xFF8B87A0)

    /* ── 强调色 ── */
    val gold = Color(0xFFE7C873)
    val goldText = Color(0xFFE7C873)
    val violet = Color(0xFFA78BFA)

    /* ── 宫位分组导向点 ── */
    val dotSelf = Color(0xFFE7C873)
    val dotFamily = Color(0xFFFDA4AF)
    val dotCareer = Color(0xFF7DD3FC)
    val dotSpirit = Color(0xFF6EE7B7)

    /* ── 五行 ── */
    val elMetal = Color(0xFFF5B85C)
    val elWood = Color(0xFF34D399)
    val elWater = Color(0xFF7DD3FC)
    val elFire = Color(0xFFFB7185)
    val elEarth = Color(0xFFA8988C)

    /* ── 十神 ── */
    val godSelf = Color(0xFFA6AED2)
    val godExpr = Color(0xFFE7C873)
    val godWealth = Color(0xFF34D399)
    val godOrder = Color(0xFF7DD3FC)
    val godRes = Color(0xFFA78BFA)

    /* ── 四化与档位（底色 / 深字）── */
    val lu = Color(0xFF6EE7B7)
    val quan = Color(0xFFE7C873)
    val ke = Color(0xFF7DD3FC)
    val ji = Color(0xFFFDA4AF)
    val lvGood = Color(0xFF5EEAD4)
    val luBg = Color(0xFF6EE7B7)
    val quanBg = Color(0xFFE7C873)
    val keBg = Color(0xFF7DD3FC)
    val jiBg = Color(0xFFFDA4AF)
    val goodBg = Color(0xFF5EEAD4)
    val luInk = Color(0xFF04241A)
    val quanInk = Color(0xFF2B1D00)
    val keInk = Color(0xFF04202E)
    val jiInk = Color(0xFF2D0508)
    val goodInk = Color(0xFF04241A)

    /* ── 十四主星 ── */
    val starColors: Map<String, Color> = mapOf(
        "紫微" to Color(0xFFC4B5FD),
        "天府" to Color(0xFF6EE7B7),
        "武曲" to Color(0xFF93C5FD),
        "太阳" to Color(0xFFFCD34D),
        "太阴" to Color(0xFFA5B4FC),
        "天机" to Color(0xFF5EEAD4),
        "天同" to Color(0xFF86EFAC),
        "廉贞" to Color(0xFFFDA4AF),
        "贪狼" to Color(0xFFFDBA74),
        "巨门" to Color(0xFFCBD5E1),
        "天相" to Color(0xFF7DD3FC),
        "天梁" to Color(0xFFBEF264),
        "七杀" to Color(0xFFFCA5A5),
        "破军" to Color(0xFFF0ABFC),
    )

    /* ── 庙旺落陷 ── */
    val briColors: Map<String, Color> = mapOf(
        "庙" to Color(0xFF34D399),
        "旺" to Color(0xFF6EE7B7),
        "得" to Color(0xFF7DD3FC),
        "利" to Color(0xFFA5B4FC),
        "平" to Color(0xFF94A3B8),
        "不" to Color(0xFFF87171),
        "陷" to Color(0xFFFB7185),
        "闲" to Color(0xFFFBBF24),
    )

    /* ── 占星行星 ── */
    val planetColors: Map<String, Color> = mapOf(
        "sun" to Color(0xFFF5D491),
        "moon" to Color(0xFFC9E4F5),
        "mercury" to Color(0xFFC4B5FD),
        "venus" to Color(0xFFF6C3D8),
        "mars" to Color(0xFFF6A89D),
        "jupiter" to Color(0xFFF3D9A8),
        "saturn" to Color(0xFFD8CEB0),
        "uranus" to Color(0xFF9BD8D3),
        "neptune" to Color(0xFFAEC6F6),
        "pluto" to Color(0xFFCDB4E8),
    )
}
