package chunfen.mingli.design

import androidx.compose.ui.graphics.Color

/*
 * 设计令牌。事实源是入库的定稿样式（apps/android/design/tools/），
 * 校验命令：node tooling/scripts/android-engine/check-theme-tokens.mjs
 * 命名规则：CSS 变量去掉 `--` 后转驼峰；rgba 的 alpha 四舍五入成 8 位。
 */

/** 填写页与公共组件的色值（app.css 的 :root） */
object ShellTokens {
    val bg = Color(0xFF090F1D)
    val panel = Color(0xFF111C30)
    val lift = Color(0xFF17243B)
    val sheet = Color(0xFF111C2F)
    val line = Color(0xFF26344B)
    val rim = Color(0xFF3A4354)
    val cream = Color(0xFFF4F1E9)
    val sub = Color(0xFFC5CCDC)
    val faint = Color(0xFF9AAAC3)
    val gold = Color(0xFFEFD099)
    val honey = Color(0xFFD8AF72)
    val wash = Color(0xFF342D26)
    val gline = Color(0xFF8E744E)
    val metal = Color(0xFFF5CC88)
    val wood = Color(0xFF82D8BD)
    val water = Color(0xFF92C8F6)
    val earth = Color(0xFFDFB69C)
    val fire = Color(0xFFFF9993)
}

/** 样式表里写在规则中、没有变量名的填色（令牌表 §1），不参与机器校验 */
object ShellPaints {
    /** 一组登记行共用的表面 */
    val surfaceStart = Color(0xFF152137)
    val surfaceEnd = Color(0xFF101A2D)
    val surfaceEdge = Color(0xFF2C3B55)
    /** 主按钮 */
    val actionStart = Color(0xFFDAB271)
    val actionMiddle = Color(0xFFF6D9A6)
    val actionEnd = Color(0xFFE6BF80)
    val actionInk = Color(0xFF21190D)
    val disabled = Color(0xFF233149)
    val disabledInk = Color(0xFFAAB5CA)
    /** 选中 */
    val selectedStart = Color(0xFF423524)
    val selectedEnd = Color(0xFF302922)
    val selectedEdge = Color(0xFF93754B)
    /** 危险按钮上的字 */
    val riskInk = Color(0xFF300E13)
}

/** 结果页的色值（classic.css 的 .classic 与 classic.js 的盘面配色） */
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

    /* ── 文字 ── */
    val t1 = Color(0xFFEDE7DA)
    val t2 = Color(0xFFC9C4D8)
    val t3 = Color(0xFFAAA8C0)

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
