@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package chunfen.mingli.design

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import chunfen.mingli.R

/**
 * 结果页的通用件（令牌表 §4）：金框盘面、菱形分节标题、折叠行、详情抽屉。
 */

/** 宋体粗体样式 */
fun serif(size: Int, color: Color = MingliTokens.t1, spacing: Float = 0f): TextStyle = TextStyle(
    fontFamily = SerifFamily,
    fontWeight = FontWeight.Bold,
    fontSize = size.sp,
    color = color,
    letterSpacing = spacing.sp,
)

/** 正文样式 */
fun bodyStyle(color: Color = MingliTokens.t2, size: Float = 13f): TextStyle =
    TextStyle(fontSize = size.sp, lineHeight = (size * 1.75f).sp, color = color)

/** 分节：菱形 + 宋体标题 + 渐隐线，右侧可带说明 */
@Composable
fun ResultSection(
    title: String,
    modifier: Modifier = Modifier,
    note: String? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 24.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(6.dp).rotate(45f).background(MingliTokens.gold))
            Spacer(Modifier.width(9.dp))
            Text(title, style = serif(16, spacing = 1f), modifier = Modifier.semantics { heading() })
            Spacer(Modifier.width(10.dp))
            Box(
                Modifier.weight(1f).height(1.dp)
                    .background(Brush.horizontalGradient(listOf(MingliTokens.gold.copy(alpha = 0.34f), Color.Transparent))),
            )
            if (note != null) {
                Spacer(Modifier.width(8.dp))
                Text(note, style = TextStyle(fontSize = 10.sp, color = MingliTokens.t3))
            }
        }
        content()
    }
}

/** 盘面的双线金框与四角折线 */
@Composable
fun GoldFrame(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    Box(
        modifier
            .fillMaxWidth()
            .drawWithContent {
                drawContent()
                val arm = 10.dp.toPx()
                val stroke = 2.dp.toPx()
                listOf(
                    Triple(Offset(0f, 0f), 1f, 1f),
                    Triple(Offset(size.width, 0f), -1f, 1f),
                    Triple(Offset(0f, size.height), 1f, -1f),
                    Triple(Offset(size.width, size.height), -1f, -1f),
                ).forEach { (corner, dx, dy) ->
                    drawLine(MingliTokens.gold, corner, corner.copy(x = corner.x + arm * dx), stroke)
                    drawLine(MingliTokens.gold, corner, corner.copy(y = corner.y + arm * dy), stroke)
                }
            }
            .border(1.dp, MingliTokens.gold.copy(alpha = 0.34f))
            .padding(4.dp),
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .background(MingliTokens.palace)
                .border(1.dp, MingliTokens.panelLine),
            content = content,
        )
    }
}

/** 折叠行：点标题展开，展开状态随页面保存 */
@Composable
fun Fold(title: String, key: String, initiallyOpen: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    var open by rememberSaveable(key) { mutableStateOf(initiallyOpen) }
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 44.dp)
                .clickable(role = Role.Button) { open = !open }
                .semantics { stateDescription = if (open) "已展开" else "已收起" },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(title, style = serif(14), modifier = Modifier.weight(1f).padding(vertical = 8.dp))
            Icon(
                painterResource(R.drawable.ic_down),
                contentDescription = null,
                tint = MingliTokens.t3,
                modifier = Modifier.size(16.dp).rotate(if (open) 180f else 0f),
            )
        }
        if (open) Column(Modifier.fillMaxWidth().padding(bottom = 10.dp), content = content)
        Box(Modifier.fillMaxWidth().height(1.dp).background(MingliTokens.line))
    }
}

/** 段落；空串不占位 */
@Composable
fun Paragraph(text: String, modifier: Modifier = Modifier, color: Color = MingliTokens.t2) {
    if (text.isBlank()) return
    Text(text, style = bodyStyle(color), modifier = modifier.padding(top = 8.dp))
}

/** 带小标题的一组段落；没有内容不显示 */
@Composable
fun Group(title: String, items: List<String>) {
    val shown = items.filter { it.isNotBlank() }
    if (shown.isEmpty()) return
    Column(Modifier.padding(top = 12.dp)) {
        Text(title, style = serif(13, MingliTokens.gold))
        shown.forEach { Paragraph(it) }
    }
}

/** 点盘面后的详情抽屉 */
@Composable
fun DetailSheet(title: String, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = MingliTokens.bg2,
        shape = RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp),
        dragHandle = {
            Box(
                Modifier.padding(top = 10.dp).width(36.dp).height(4.dp)
                    .clip(RoundedCornerShape(2.dp)).background(MingliTokens.surface2),
            )
        },
    ) {
        LightSystemBarIcons()
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).navigationBarsPadding()) {
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(title, style = serif(17, MingliTokens.gold), modifier = Modifier.weight(1f).semantics { heading() })
                Box(
                    Modifier.size(48.dp).clickable(role = Role.Button, onClick = onDismiss)
                        .semantics { contentDescription = "关闭" },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(R.drawable.ic_close), null, tint = MingliTokens.t2, modifier = Modifier.size(20.dp))
                }
            }
            Column(
                Modifier.heightIn(max = 460.dp).verticalScroll(rememberScrollState()).padding(bottom = 24.dp),
                content = content,
            )
        }
    }
}

/** 抽屉是单独的窗口，系统栏图标要在里面再设成浅色 */
@Composable
fun LightSystemBarIcons() {
    val view = LocalView.current
    SideEffect {
        (view.parent as? DialogWindowProvider)?.window?.let { window ->
            WindowCompat.getInsetsController(window, view).apply {
                isAppearanceLightStatusBars = false
                isAppearanceLightNavigationBars = false
            }
        }
    }
}

/** 一组要横向排开的小项之间的间距 */
val ChipGap = Arrangement.spacedBy(8.dp)
