@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package chunfen.mingli.feature

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import chunfen.mingli.R
import chunfen.mingli.design.FieldRow
import chunfen.mingli.design.RowDivider
import chunfen.mingli.design.RowValue
import chunfen.mingli.design.Segmented
import chunfen.mingli.design.ShellTokens
import chunfen.mingli.design.Slab
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.QimenForm

/** 称呼最多 40 个输入单元 */
private const val NAME_LIMIT = 40

/**
 * 生辰资料：称呼、性别、出生日期与时间、出生地。
 *
 * [key] 是这份表单在错误表和测试标签里的前缀（`self` / `partner`）。
 */
@Composable
fun BirthProfileForm(
    form: BirthProfileForm,
    key: String,
    errors: Map<String, String>,
    requesters: Map<String, BringIntoViewRequester>,
    cityPlaceholder: String,
    onChange: (BirthProfileForm) -> Unit,
    onPickDate: () -> Unit,
    onPickTime: () -> Unit,
    onPickCity: () -> Unit,
    showGender: Boolean = true,
    allowLunar: Boolean = true,
    showPeriod: Boolean = true,
    /** 非空时替换默认的出生时间行 */
    timeContent: (@Composable () -> Unit)? = null,
    afterCity: @Composable () -> Unit = {},
) {
    val focus = LocalFocusManager.current
    Slab {
        FieldRow(R.drawable.ic_user, "称呼") {
            BasicTextField(
                value = form.name,
                onValueChange = { onChange(form.copy(name = it.take(NAME_LIMIT))) },
                singleLine = true,
                textStyle = TextStyle(fontSize = 16.sp, color = ShellTokens.cream, textAlign = TextAlign.End),
                cursorBrush = SolidColor(ShellTokens.gold),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { focus.clearFocus() }),
                // 高度撑在内层：点击区和读屏节点都按它算
                decorationBox = { field ->
                    Box(Modifier.fillMaxWidth().heightIn(min = 44.dp), contentAlignment = Alignment.CenterEnd) {
                        if (form.name.isEmpty()) {
                            Text(
                                "选填",
                                style = TextStyle(fontSize = 14.sp, color = ShellTokens.faint, textAlign = TextAlign.End),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        field()
                    }
                },
                modifier = Modifier
                    .weight(1f)
                    .testTag("field-$key-name")
                    .semantics { contentDescription = if (key == "partner") "对方称呼" else "本人称呼" },
            )
        }
        if (showGender) {
            RowDivider()
            FieldRow(R.drawable.ic_gender, "性别") {
                Spacer(Modifier.weight(1f))
                Segmented(
                    options = listOf(BirthProfileForm.GENDER_MALE to "男", BirthProfileForm.GENDER_FEMALE to "女"),
                    selected = form.gender,
                    onSelect = { onChange(form.copy(gender = it)) },
                    modifier = Modifier.width(150.dp),
                )
            }
        }
        RowDivider()
        DateRow(
            label = "出生日期",
            key = key,
            value = dateLabel(form.year, form.month, form.day, form.calendarType == BirthProfileForm.CALENDAR_LUNAR, form.leapMonth),
            placeholder = if (allowLunar) "公历或农历" else "选择公历日期",
            error = errors["$key.date"],
            requester = requesters["$key.date"],
        ) { onPickDate() }
        RowDivider()
        if (timeContent != null) {
            timeContent()
        } else {
            val time = timeLabel(form.hour, form.minute)
            TimeRow(
                label = "出生时间",
                key = key,
                value = time?.let { if (showPeriod) "$it · ${PERIOD_NAMES[periodOfHour(form.hour.toInt())]}时" else it },
                error = errors["$key.time"],
                requester = requesters["$key.time"],
            ) { onPickTime() }
        }
        RowDivider()
        CityRow("出生地", key, form.city?.fullName, cityPlaceholder, errors["$key.city"], requesters["$key.city"], onPickCity)
        afterCity()
    }
}

/** 奇门的起局时间与地点 */
@Composable
fun QimenForm(
    form: QimenForm,
    errors: Map<String, String>,
    requesters: Map<String, BringIntoViewRequester>,
    onPickDate: () -> Unit,
    onPickTime: () -> Unit,
    onPickCity: () -> Unit,
) {
    Slab {
        DateRow(
            "起局日期",
            "qimen",
            dateLabel(form.year, form.month, form.day, lunar = false, leap = false),
            "选择日期",
            errors["qimen.date"],
            requesters["qimen.date"],
            onPickDate,
        )
        RowDivider()
        TimeRow(
            "起局时间",
            "qimen",
            timeLabel(form.hour, form.minute)?.let { "$it · ${if (form.manual) "手动" else "当前"}" },
            errors["qimen.time"],
            requesters["qimen.time"],
            onPickTime,
        )
        RowDivider()
        CityRow("起局地点", "qimen", form.city?.fullName, "选择城市", errors["qimen.city"], requesters["qimen.city"], onPickCity)
    }
}

/** `HH:mm`；时或分缺一个返回 null */
fun timeLabel(hour: String, minute: String): String? {
    val h = hour.toIntOrNull()?.takeIf { it in 0..23 } ?: return null
    val m = minute.toIntOrNull()?.takeIf { it in 0..59 } ?: return null
    return "%02d:%02d".format(h, m)
}

@Composable
private fun DateRow(
    label: String,
    key: String,
    value: String?,
    placeholder: String,
    error: String?,
    requester: BringIntoViewRequester?,
    onClick: () -> Unit,
) {
    FieldRow(
        R.drawable.ic_date,
        label,
        modifier = Modifier.anchor(requester).testTag("pick-date-$key"),
        error = error,
        onClick = onClick,
    ) {
        RowValue(value, placeholder)
    }
}

@Composable
private fun TimeRow(
    label: String,
    key: String,
    value: String?,
    error: String?,
    requester: BringIntoViewRequester?,
    onClick: () -> Unit,
) {
    FieldRow(
        R.drawable.ic_time,
        label,
        modifier = Modifier.anchor(requester).testTag("pick-time-$key"),
        error = error,
        onClick = onClick,
    ) {
        RowValue(value, "选择时间")
    }
}

@Composable
private fun CityRow(
    label: String,
    key: String,
    cityFullName: String?,
    placeholder: String,
    error: String?,
    requester: BringIntoViewRequester?,
    onPickCity: () -> Unit,
) {
    FieldRow(
        R.drawable.ic_city,
        label,
        modifier = Modifier.anchor(requester).testTag("pick-city-$key"),
        error = error,
        onClick = onPickCity,
    ) {
        RowValue(cityFullName, placeholder, Modifier.testTag("city-label-pick-city-$key"))
    }
}

private fun Modifier.anchor(requester: BringIntoViewRequester?): Modifier =
    if (requester == null) this else bringIntoViewRequester(requester)
