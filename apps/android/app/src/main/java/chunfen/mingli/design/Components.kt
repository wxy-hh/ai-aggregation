package chunfen.mingli.design

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * 通用组件（令牌表 §4、§13）：
 * 器物框是信息分组，解读内容不用卡片 —— 用菱形标题 + 渐隐线。
 */

/** 顶栏：左边标题，右边主操作 */
@Composable
fun MingliTopBar(
    title: String,
    modifier: Modifier = Modifier,
    actions: @Composable RowScope.() -> Unit = {},
) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 16.dp, top = 14.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(title, style = MingliType.pageTitle, modifier = Modifier.testTag("top-bar-title"))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            actions()
        }
    }
}

/** 器物框（卡片）：面板底 + 鎏金描边 + 20dp 圆角 + 14dp 内边距 */
@Composable
fun ArtifactFrame(
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(20.dp))
            .background(MingliTokens.panel)
            .border(1.dp, MingliTokens.panelLine, RoundedCornerShape(20.dp))
            .padding(14.dp),
    ) {
        content()
    }
}

/** 菱形标记：底部导航的选中记号 */
@Composable
fun DiamondMark(color: Color, size: Dp = 5.dp, modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .size(size)
            .rotate(45f)
            .clip(RoundedCornerShape(1.dp))
            .background(color),
    )
}

/** 菱形标题：菱形 + 标题 + 渐隐线 */
@Composable
fun DiamondHeading(text: String, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        DiamondMark(MingliTokens.gold)
        Spacer(Modifier.width(6.dp))
        Text(text, style = MingliType.cardTitle)
        Spacer(Modifier.width(10.dp))
        Box(
            Modifier
                .weight(1f)
                .height(1.dp)
                .background(Brush.horizontalGradient(listOf(MingliTokens.line, Color.Transparent))),
        )
    }
}

/** 胶囊标签 */
@Composable
fun Capsule(text: String, modifier: Modifier = Modifier, color: Color = MingliTokens.t2) {
    Text(
        text = text,
        modifier = modifier
            .clip(CircleShape)
            .background(MingliTokens.surface1)
            .border(1.dp, MingliTokens.panelLine, CircleShape)
            .padding(horizontal = 10.dp, vertical = 4.dp),
        style = TextStyle(fontSize = 11.sp, color = color),
    )
}

/** 档位徽章：细描边 + 本色文字（第二版风格） */
@Composable
fun GradeBadge(text: String, color: Color, modifier: Modifier = Modifier) {
    Text(
        text = text,
        modifier = modifier
            .clip(CircleShape)
            .border(1.dp, color, CircleShape)
            .padding(horizontal = 8.dp, vertical = 2.dp),
        style = TextStyle(fontSize = 10.sp, color = color),
    )
}

/** 文字操作（顶栏用） */
@Composable
fun TextAction(text: String, color: Color = MingliTokens.t2, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Text(
        text = text,
        modifier = modifier
            .clip(CircleShape)
            .clickable { onClick() }
            .padding(horizontal = 8.dp, vertical = 6.dp),
        style = TextStyle(fontSize = 12.sp, color = color),
    )
}

/** 底部渐隐：30dp */
@Composable
fun BottomFade(modifier: Modifier = Modifier) {
    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(30.dp)
            .background(Brush.verticalGradient(listOf(Color.Transparent, MingliTokens.bg))),
    )
}

/** 一行键值（详情页用） */
@Composable
fun KeyValueRow(key: String, value: String, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        Text(key, style = MingliType.note, modifier = Modifier.width(96.dp))
        Text(value, style = MingliType.body, color = MingliTokens.t1)
    }
}

/** 竖排留白 */
@Composable
fun VerticalGap(height: Dp, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().height(height))
}
