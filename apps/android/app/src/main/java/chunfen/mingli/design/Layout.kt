package chunfen.mingli.design

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp

/** 宽至少 680、高至多 760：填写页左图右表单 */
@Composable
fun isSplitForm(): Boolean = LocalConfiguration.current.let { it.screenWidthDp >= 680 && it.screenHeightDp <= 760 }

/** 手机横屏（宽至少 600、高至多 525）：紫微盘只留主星与宫名 */
@Composable
fun isLandscapeBoard(): Boolean = LocalConfiguration.current.let { it.screenWidthDp >= 600 && it.screenHeightDp <= 525 }

/** 矮屏压低底栏 */
@Composable
fun isShortScreen(): Boolean = LocalConfiguration.current.screenHeightDp <= 640

/** 放大字号：分段控件折行 */
@Composable
fun isLargeFont(): Boolean = LocalDensity.current.fontScale > 1.2f

/** 盘面内的字按 dp 固定，不随系统字号放大（点开详情可看可放大的文字） */
@Composable
fun plateStyle(size: Float, color: Color, serifFont: Boolean = true, bold: Boolean = serifFont): TextStyle {
    val fixed = with(LocalDensity.current) { size.dp.toSp() }
    return TextStyle(
        fontSize = fixed,
        lineHeight = fixed * 1.25f,
        color = color,
        fontFamily = if (serifFont) SerifFamily else FontFamily.Default,
        fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
    )
}
