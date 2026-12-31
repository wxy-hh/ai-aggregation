package chunfen.mingli.design

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import chunfen.mingli.R

/**
 * 填写页的通用控件（定稿令牌表 §3）：分节标题、登记行、分段选择、主按钮。
 */

/** 登记行里图标的颜色 */
private val RowIcon = Color(0xFFDABB86)

/** 分节标题 */
@Composable
fun SectionBar(title: String, modifier: Modifier = Modifier, action: @Composable RowScope.() -> Unit = {}) {
    Row(
        modifier.fillMaxWidth().heightIn(min = 44.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            title,
            style = TextStyle(
                fontFamily = SerifFamily,
                fontWeight = FontWeight.Bold,
                fontSize = 18.sp,
                letterSpacing = 0.8.sp,
                color = ShellTokens.cream,
            ),
            modifier = Modifier.weight(1f).semantics { heading() },
        )
        action()
    }
}

/** 一组登记行共用的表面 */
@Composable
fun Slab(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val shape = RoundedCornerShape(17.dp)
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(Brush.linearGradient(listOf(ShellPaints.surfaceStart, ShellPaints.surfaceEnd)))
            .border(1.dp, ShellPaints.surfaceEdge, shape)
            .padding(horizontal = 16.dp),
        content = content,
    )
}

/** 行间分隔线 */
@Composable
fun RowDivider() {
    Box(Modifier.fillMaxWidth().height(1.dp).background(ShellTokens.line))
}

/**
 * 登记行：图标 + 名称 + 右侧内容；`error` 非空时图标变红并在行下给出原因。
 */
@Composable
fun FieldRow(
    @DrawableRes icon: Int,
    label: String,
    modifier: Modifier = Modifier,
    error: String? = null,
    onClick: (() -> Unit)? = null,
    content: @Composable RowScope.() -> Unit,
) {
    Column(modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                painterResource(icon),
                contentDescription = null,
                tint = if (error == null) RowIcon else ShellTokens.fire,
                modifier = Modifier.size(20.dp),
            )
            Spacer(Modifier.width(11.dp))
            Text(label, style = TextStyle(fontSize = 15.sp, color = ShellTokens.cream))
            Spacer(Modifier.width(11.dp))
            content()
        }
        if (error != null) ErrorText(error, Modifier.padding(start = 31.dp, bottom = 8.dp))
    }
}

/** 选项行右侧的值：空缺时用次要色显示占位文字，末尾带箭头 */
@Composable
fun RowScope.RowValue(value: String?, placeholder: String, modifier: Modifier = Modifier) {
    Text(
        value ?: placeholder,
        style = TextStyle(fontSize = 14.sp, color = if (value == null) ShellTokens.faint else ShellTokens.cream),
        textAlign = TextAlign.End,
        modifier = modifier.weight(1f),
    )
    Spacer(Modifier.width(6.dp))
    Icon(
        painterResource(R.drawable.ic_go),
        contentDescription = null,
        tint = ShellTokens.faint,
        modifier = Modifier.size(18.dp),
    )
}

@Composable
fun ErrorText(text: String, modifier: Modifier = Modifier) {
    Text(text, style = TextStyle(fontSize = 13.sp, color = ShellTokens.fire), modifier = modifier)
}

@Composable
fun HintText(text: String, modifier: Modifier = Modifier) {
    Text(text, style = TextStyle(fontSize = 12.sp, lineHeight = 20.sp, color = ShellTokens.faint), modifier = modifier)
}

/** 分段选择（性别、历法等） */
@Composable
fun <T> Segmented(
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit,
    modifier: Modifier = Modifier,
) {
    val frame = RoundedCornerShape(12.dp)
    val rows = if (isLargeFont() && options.size >= 4) options.chunked((options.size + 1) / 2) else listOf(options)
    Column(
        modifier
            .clip(frame)
            .background(ShellTokens.bg)
            .border(1.dp, ShellPaints.surfaceEdge, frame)
            .padding(horizontal = 3.dp),
    ) {
        rows.forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                row.forEach { (value, label) ->
                    Choice(label, value == selected, Modifier.weight(1f)) { onSelect(value) }
                }
            }
        }
    }
}

/** 多个胶囊按固定列数排开（大字号时少一列，避免换行挤在一起） */
@Composable
fun <T> ChoiceGrid(
    options: List<Pair<T, String>>,
    selected: T,
    columns: Int,
    modifier: Modifier = Modifier,
    isSelected: (T) -> Boolean = { it == selected },
    onSelect: (T) -> Unit,
) {
    val count = if (LocalDensity.current.fontScale > 1.2f && columns > 2) columns - 1 else columns
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        options.chunked(count).forEach { row ->
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                row.forEach { (value, label) ->
                    Choice(label, isSelected(value), Modifier.weight(1f), outlined = true) { onSelect(value) }
                }
                repeat(count - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

/** 单个选项：点击区 44dp，选中底色上下缩进 4 */
@Composable
fun Choice(
    label: String,
    selected: Boolean,
    modifier: Modifier = Modifier,
    /** 独立摆放的胶囊：未选中时也有底和边 */
    outlined: Boolean = false,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(9.dp)
    Box(
        modifier
            .heightIn(min = 44.dp)
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .padding(vertical = 4.dp),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 36.dp)
                .clip(shape)
                .then(
                    if (selected) {
                        Modifier
                            .background(Brush.linearGradient(listOf(ShellPaints.selectedStart, ShellPaints.selectedEnd)))
                            .border(1.dp, ShellPaints.selectedEdge, shape)
                    } else if (outlined) {
                        Modifier.background(ShellTokens.panel).border(1.dp, ShellPaints.surfaceEdge, shape)
                    } else {
                        Modifier
                    },
                ),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                label,
                style = TextStyle(
                    fontSize = 14.sp,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (selected) ShellTokens.gold else ShellTokens.sub,
                ),
                modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
    }
}

/** 一屏一个实金主按钮 */
@Composable
fun PrimaryButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    trailingIcon: Boolean = true,
) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val brush = if (enabled) {
        Brush.linearGradient(
            listOf(ShellPaints.actionStart, ShellPaints.actionMiddle, ShellPaints.actionEnd),
        )
    } else {
        Brush.linearGradient(listOf(ShellPaints.disabled, ShellPaints.disabled))
    }
    val ink = if (enabled) ShellPaints.actionInk else ShellPaints.disabledInk
    Row(
        modifier
            .fillMaxWidth()
            .scale(if (pressed) 0.98f else 1f)
            .heightIn(min = 52.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(brush)
            .clickable(
                interactionSource = interaction,
                indication = null,
                enabled = enabled,
                role = Role.Button,
                onClick = onClick,
            ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        Text(
            text,
            style = TextStyle(
                fontFamily = SerifFamily,
                fontWeight = FontWeight.Bold,
                fontSize = 18.sp,
                letterSpacing = 2.sp,
                color = ink,
            ),
        )
        if (trailingIcon) {
            Spacer(Modifier.width(11.dp))
            Icon(painterResource(R.drawable.ic_next), contentDescription = null, tint = ink, modifier = Modifier.size(21.dp))
        }
    }
}
