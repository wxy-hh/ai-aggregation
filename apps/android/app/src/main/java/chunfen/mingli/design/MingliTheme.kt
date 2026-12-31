package chunfen.mingli.design

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import chunfen.mingli.R

/**
 * 宋体：Noto Serif SC 子集（GBK 全字集），随 APK 打包。
 *
 * 按令牌表 §2：宫名、主星、辅星、天干地支、大运干支、四化 chip 用宋体；
 * 正文与杂曜用系统 sans（不混排）。
 */
val SerifFamily: FontFamily = FontFamily(
    Font(R.font.mingli_serif_sc_regular, FontWeight.Normal),
    Font(R.font.mingli_serif_sc_bold, FontWeight.Bold),
)

/** 字号（令牌表 §3，360dp 实测） */
object MingliType {
    val pageTitle = TextStyle(fontSize = 19.sp, fontWeight = FontWeight.Bold, color = MingliTokens.t1)
    val goldLine = TextStyle(fontSize = 17.sp, fontWeight = FontWeight.Bold, color = MingliTokens.goldText)
    val cardTitle = TextStyle(fontSize = 15.sp, fontWeight = FontWeight.Bold, color = MingliTokens.t1)
    val body = TextStyle(fontSize = 12.5.sp, lineHeight = 21.sp, color = MingliTokens.t2)
    val note = TextStyle(fontSize = 10.5.sp, color = MingliTokens.t3)
    val label = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Bold, color = MingliTokens.t1, fontFamily = SerifFamily)
    val value = TextStyle(fontSize = 12.sp, fontWeight = FontWeight.Bold, color = MingliTokens.t1, fontFamily = SerifFamily)
}

/** 应用主题：填写与公共控件用 [ShellTokens]，结果盘面另用 [MingliTokens] */
@Composable
fun MingliTheme(content: @Composable () -> Unit) {
    val colors = darkColorScheme(
        primary = ShellTokens.gold,
        onPrimary = ShellPaints.actionInk,
        secondary = ShellTokens.honey,
        onSecondary = ShellPaints.actionInk,
        background = ShellTokens.bg,
        onBackground = ShellTokens.cream,
        surface = ShellTokens.panel,
        onSurface = ShellTokens.cream,
        surfaceVariant = ShellTokens.lift,
        onSurfaceVariant = ShellTokens.sub,
        surfaceContainer = ShellTokens.sheet,
        surfaceContainerHigh = ShellTokens.sheet,
        surfaceContainerLow = ShellTokens.sheet,
        outline = ShellTokens.rim,
        outlineVariant = ShellTokens.line,
        error = ShellTokens.fire,
        onError = ShellTokens.bg,
    )
    MaterialTheme(colorScheme = colors, content = content)
}
