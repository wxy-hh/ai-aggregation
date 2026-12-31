@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package chunfen.mingli.feature

import chunfen.mingli.design.isLargeFont
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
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
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import chunfen.mingli.R
import chunfen.mingli.data.LunarCalendar
import chunfen.mingli.design.ErrorText
import chunfen.mingli.design.HintText
import chunfen.mingli.design.PrimaryButton
import chunfen.mingli.design.Segmented
import chunfen.mingli.design.SerifFamily
import chunfen.mingli.design.ShellPaints
import chunfen.mingli.design.ShellTokens
import java.time.LocalDate

/** 选择器里一列的可选值 */
private typealias Options = List<Pair<Int, String>>

/**
 * 日期抽屉：公历/农历、年月日三列、对照提示；点确定才交回结果。
 *
 * [birth] 为 false 时用于起局日期：不能选农历，可到 2100 年底。
 */
@Composable
fun DatePickerSheet(
    title: String,
    initial: DatePick,
    calendar: LunarCalendar,
    birth: Boolean,
    allowLunar: Boolean,
    onConfirm: (DatePick) -> Unit,
    onDismiss: () -> Unit,
) {
    var pick by remember { mutableStateOf(initial) }
    var error by remember { mutableStateOf<String?>(null) }
    val today = remember { LocalDate.now() }

    fun change(next: DatePick) {
        pick = next
        error = null
    }

    PickerFrame(title, onDismiss, onConfirm = {
        val problem = pick.rangeError(calendar, today, birth)
        if (problem == null) onConfirm(pick) else error = problem
    }) {
        if (allowLunar) {
            Segmented(
                options = listOf(false to "公历", true to "农历"),
                selected = pick.lunar,
                onSelect = { change(pick.switchTo(it, calendar)) },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        val firstYear = if (pick.lunar) 1899 else 1900
        val lastYear = if (birth) today.year else 2100
        val months: Options = if (pick.lunar) {
            calendar.months(pick.year).map { it.month to lunarMonthName(it.month) }
        } else {
            (1..12).map { it to "%02d".format(it) }
        }
        val days: Options = (1..pick.daysOf(pick.year, pick.month, calendar))
            .map { it to if (pick.lunar) lunarDayName(it) else "%02d".format(it) }
        Row(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Wheel("年", (firstYear..lastYear).map { it to it.toString() }, pick.year, "pick-year") {
                change(pick.select(year = it, calendar = calendar))
            }
            Wheel("月", months, pick.month, "pick-month") { change(pick.select(month = it, calendar = calendar)) }
            Wheel("日", days, pick.day, "pick-day") { change(pick.select(day = it, calendar = calendar)) }
        }
        Text(
            counterpart(pick, calendar) + if (pick.clamped) " · 已调整到有效日期" else "",
            style = TextStyle(fontSize = 12.sp, color = ShellTokens.sub),
            textAlign = TextAlign.Center,
            modifier = Modifier.fillMaxWidth().padding(top = 14.dp),
        )
        error?.let { ErrorText(it, Modifier.padding(top = 8.dp)) }
    }
}

/** 另一种历法的对照 */
private fun counterpart(pick: DatePick, calendar: LunarCalendar): String {
    val solar = pick.toSolar(calendar) ?: return ""
    return if (pick.lunar) {
        val days = pick.daysOf(pick.year, pick.month, calendar)
        "公历 ${solar.year}年${solar.monthValue}月${solar.dayOfMonth}日　${if (days == 30) "大月" else "小月"} $days 天"
    } else {
        calendar.toLunar(solar)?.let { "农历 " + lunarLabel(it.year, it.month, it.day) }.orEmpty()
    }
}

/**
 * 时间抽屉：时、分两列；个人与合盘可按时辰取偶数整点。
 */
@Composable
fun TimePickerSheet(
    title: String,
    initialHour: Int,
    initialMinute: Int,
    periods: Boolean,
    onConfirm: (hour: Int, minute: Int) -> Unit,
    onDismiss: () -> Unit,
) {
    var hour by remember { mutableStateOf(initialHour) }
    var minute by remember { mutableStateOf(initialMinute) }

    PickerFrame(title, onDismiss, onConfirm = { onConfirm(hour, minute) }) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Wheel("时", (0..23).map { it to "%02d".format(it) }, hour, "pick-hour") { hour = it }
            Wheel("分", (0..59).map { it to "%02d".format(it) }, minute, "pick-minute") { minute = it }
        }
        if (periods) {
            Text(
                "按时辰选取整点",
                style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = ShellTokens.gold),
                modifier = Modifier.padding(top = 16.dp, bottom = 8.dp),
            )
            // 窄于 360dp 排 3×4，放大字号排 4×3
            val columns = when {
                isLargeFont() -> 3
                LocalConfiguration.current.screenWidthDp < 360 -> 4
                else -> 6
            }
            (0..11).chunked(columns).forEach { row ->
                Row(Modifier.fillMaxWidth().padding(bottom = 4.dp), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                    row.forEach { period ->
                        PeriodCell(period, selected = periodOfHour(hour) == period) {
                            hour = hourOfPeriod(period)
                            minute = 0
                        }
                    }
                }
            }
            HintText("子时从前一天 23 点至当日 1 点，点选后请核对日期和分钟。")
        } else {
            HintText("请选择当地时间，使用 24 小时制。", Modifier.padding(top = 12.dp))
        }
    }
}

@Composable
private fun RowScope.PeriodCell(period: Int, selected: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(9.dp)
    Column(
        Modifier
            .weight(1f)
            .heightIn(min = 54.dp)
            .clip(shape)
            .then(
                if (selected) {
                    Modifier.background(ShellPaints.selectedStart).border(1.dp, ShellPaints.selectedEdge, shape)
                } else {
                    Modifier
                },
            )
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .testTag("period-$period"),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(
            PERIOD_NAMES[period].toString(),
            style = TextStyle(
                fontFamily = SerifFamily,
                fontWeight = FontWeight.Bold,
                fontSize = 17.sp,
                color = if (selected) ShellTokens.gold else ShellTokens.cream,
            ),
        )
        Text(periodRange(period), style = TextStyle(fontSize = 11.sp, color = ShellTokens.faint))
    }
}

/** 一列：列名 + 当前值，点开是可滚动的菜单，整列可点 */
@Composable
private fun RowScope.Wheel(
    name: String,
    options: Options,
    selected: Int,
    tag: String,
    onSelect: (Int) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(12.dp)
    val label = options.firstOrNull { it.first == selected }?.second.orEmpty()
    Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(name, style = TextStyle(fontSize = 13.sp, color = ShellTokens.faint), modifier = Modifier.padding(bottom = 6.dp))
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 62.dp)
                .clip(shape)
                .background(ShellTokens.bg)
                .border(1.dp, ShellPaints.selectedEdge, shape)
                .clickable(role = Role.DropdownList) { open = true }
                .testTag(tag)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                label,
                style = TextStyle(fontSize = 19.sp, fontWeight = FontWeight.Medium, color = ShellTokens.gold),
                textAlign = TextAlign.Center,
                modifier = Modifier.weight(1f),
            )
            Icon(painterResource(R.drawable.ic_down), null, tint = ShellTokens.faint, modifier = Modifier.size(15.dp))
        }
    }
    if (open) {
        OptionDialog(name, options, selected, onDismiss = { open = false }) {
            open = false
            onSelect(it)
        }
    }
}

@Composable
private fun OptionDialog(
    name: String,
    options: Options,
    selected: Int,
    onDismiss: () -> Unit,
    onSelect: (Int) -> Unit,
) {
    val index = options.indexOfFirst { it.first == selected }.coerceAtLeast(0)
    val list = rememberLazyListState(initialFirstVisibleItemIndex = (index - 2).coerceAtLeast(0))
    Dialog(onDismissRequest = onDismiss) {
        LazyColumn(
            state = list,
            modifier = Modifier
                .width(220.dp)
                .heightIn(max = 360.dp)
                .clip(RoundedCornerShape(20.dp))
                .background(ShellTokens.sheet)
                .semantics { contentDescription = "选择$name" },
        ) {
            items(options, key = { it.first }) { (value, text) ->
                val chosen = value == selected
                Box(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .selectable(selected = chosen, role = Role.RadioButton) { onSelect(value) }
                        .testTag("option-$value"),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text,
                        style = TextStyle(
                            fontSize = 17.sp,
                            fontWeight = if (chosen) FontWeight.SemiBold else FontWeight.Normal,
                            color = if (chosen) ShellTokens.gold else ShellTokens.cream,
                        ),
                    )
                }
            }
        }
    }
}

/** 抽屉外框：拉手、标题、关闭、内容区和固定的确定按钮 */
@Composable
private fun PickerFrame(
    title: String,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
    content: @Composable () -> Unit,
) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = ShellTokens.sheet,
        shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp),
        dragHandle = {
            Box(
                Modifier.padding(top = 10.dp).width(36.dp).height(4.dp)
                    .clip(RoundedCornerShape(2.dp)).background(ShellTokens.rim),
            )
        },
    ) {
        // 抽屉是单独的窗口，系统栏图标要在这里再设成浅色
        val view = LocalView.current
        SideEffect {
            (view.parent as? DialogWindowProvider)?.window?.let { window ->
                WindowCompat.getInsetsController(window, view).apply {
                    isAppearanceLightStatusBars = false
                    isAppearanceLightNavigationBars = false
                }
            }
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).navigationBarsPadding()) {
            Row(Modifier.fillMaxWidth().heightIn(min = 52.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                    title,
                    style = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.Bold, fontSize = 18.sp, color = ShellTokens.cream),
                    modifier = Modifier.weight(1f).semantics { heading() },
                )
                Box(
                    Modifier.size(48.dp).clickable(role = Role.Button, onClick = onDismiss)
                        .semantics { contentDescription = "关闭" },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(R.drawable.ic_close), null, tint = ShellTokens.sub, modifier = Modifier.size(22.dp))
                }
            }
            Column(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState())) { content() }
            Spacer(Modifier.height(16.dp))
            PrimaryButton("确定", onConfirm, Modifier.testTag("picker-ok"), trailingIcon = false)
            Spacer(Modifier.height(12.dp))
        }
    }
}
