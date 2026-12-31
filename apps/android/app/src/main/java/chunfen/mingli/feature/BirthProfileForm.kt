package chunfen.mingli.feature

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import chunfen.mingli.design.MingliTokens
import chunfen.mingli.design.MingliType
import chunfen.mingli.design.TextAction
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.QimenForm

/**
 * 共享生辰表单（姓名、性别、历法、出生日期与时刻、出生城市）。
 *
 * 控件与 Web 端表单一致：公历 / 农历分段、农历多一个「闰月」开关、年月日时分五个数字输入。
 * 不引入日历选择器 —— 农历没有现成控件。
 */
@Composable
fun BirthProfileForm(
    form: BirthProfileForm,
    onChange: (BirthProfileForm) -> Unit,
    onPickCity: () -> Unit,
    modifier: Modifier = Modifier,
    showName: Boolean = true,
    showGender: Boolean = true,
    tagPrefix: String = "self",
) {
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (showName) {
            OutlinedTextField(
                value = form.name,
                onValueChange = { onChange(form.copy(name = it)) },
                label = { Text("姓名") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (showGender) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("性别", style = MingliType.note)
                ChoiceChip(
                    text = "男",
                    selected = form.gender == BirthProfileForm.GENDER_MALE,
                    onClick = { onChange(form.copy(gender = BirthProfileForm.GENDER_MALE)) },
                )
                ChoiceChip(
                    text = "女",
                    selected = form.gender == BirthProfileForm.GENDER_FEMALE,
                    onClick = { onChange(form.copy(gender = BirthProfileForm.GENDER_FEMALE)) },
                )
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("历法", style = MingliType.note)
            ChoiceChip(
                text = "公历",
                selected = form.calendarType == BirthProfileForm.CALENDAR_SOLAR,
                onClick = { onChange(form.copy(calendarType = BirthProfileForm.CALENDAR_SOLAR, leapMonth = false)) },
            )
            ChoiceChip(
                text = "农历",
                selected = form.calendarType == BirthProfileForm.CALENDAR_LUNAR,
                onClick = { onChange(form.copy(calendarType = BirthProfileForm.CALENDAR_LUNAR)) },
            )
            if (form.calendarType == BirthProfileForm.CALENDAR_LUNAR) {
                ChoiceChip(
                    text = "闰月",
                    selected = form.leapMonth,
                    onClick = { onChange(form.copy(leapMonth = !form.leapMonth)) },
                )
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            NumberField("年", "$tagPrefix-year", form.year, Modifier.weight(1f)) { onChange(form.copy(year = it)) }
            NumberField("月", "$tagPrefix-month", form.month, Modifier.weight(1f)) { onChange(form.copy(month = it)) }
            NumberField("日", "$tagPrefix-day", form.day, Modifier.weight(1f)) { onChange(form.copy(day = it)) }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            NumberField("时", "$tagPrefix-hour", form.hour, Modifier.weight(1f)) { onChange(form.copy(hour = it)) }
            NumberField("分", "$tagPrefix-minute", form.minute, Modifier.weight(1f)) { onChange(form.copy(minute = it)) }
        }
        CityRow(form.city?.fullName, onPickCity, "pick-city-$tagPrefix")
    }
}

/** 奇门的起局表单（公历日期时间 + 城市） */
@Composable
fun QimenForm(
    form: QimenForm,
    onChange: (QimenForm) -> Unit,
    onPickCity: () -> Unit,
    modifier: Modifier = Modifier,
    tagPrefix: String = "qimen",
) {
    Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            NumberField("年", "$tagPrefix-year", form.year, Modifier.weight(1f)) { onChange(form.copy(year = it)) }
            NumberField("月", "$tagPrefix-month", form.month, Modifier.weight(1f)) { onChange(form.copy(month = it)) }
            NumberField("日", "$tagPrefix-day", form.day, Modifier.weight(1f)) { onChange(form.copy(day = it)) }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            NumberField("时", "$tagPrefix-hour", form.hour, Modifier.weight(1f)) { onChange(form.copy(hour = it)) }
            NumberField("分", "$tagPrefix-minute", form.minute, Modifier.weight(1f)) { onChange(form.copy(minute = it)) }
        }
        CityRow(form.city?.fullName, onPickCity, "pick-city-$tagPrefix")
    }
}

/** 出生城市行：显示当前城市 + 「选择」入口 */
@Composable
private fun CityRow(cityFullName: String?, onPickCity: () -> Unit, tag: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = "出生城市：${cityFullName ?: "未选择城市"}",
            style = MingliType.body,
            color = if (cityFullName == null) MingliTokens.t3 else MingliTokens.t1,
            modifier = Modifier.testTag("city-label-$tag"),
        )
        TextAction(
            text = "选择",
            color = MingliTokens.goldText,
            onClick = onPickCity,
            modifier = Modifier.testTag(tag),
        )
    }
}

/** 数字输入 */
@Composable
private fun NumberField(
    label: String,
    tag: String,
    value: String,
    modifier: Modifier = Modifier,
    onChange: (String) -> Unit,
) {
    OutlinedTextField(
        value = value,
        onValueChange = { text -> onChange(text.filter { it.isDigit() }.take(4)) },
        label = { Text(label) },
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
        modifier = modifier.testTag("field-$tag"),
    )
}

/** 可选的胶囊（选中时鎏金描边） */
@Composable
fun ChoiceChip(text: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Text(
        text = text,
        modifier = modifier
            .clip(CircleShape)
            .background(if (selected) MingliTokens.surface1 else Color.Transparent)
            .then(if (selected) Modifier.border(1.dp, MingliTokens.gold, CircleShape) else Modifier)
            .clickable { onClick() }
            .padding(horizontal = 10.dp, vertical = 4.dp),
        style = MingliType.note.copy(color = if (selected) MingliTokens.gold else MingliTokens.t3),
    )
}
