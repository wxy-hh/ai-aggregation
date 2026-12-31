@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class, androidx.compose.foundation.ExperimentalFoundationApi::class)

package chunfen.mingli.feature

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import chunfen.mingli.R
import chunfen.mingli.data.DestinyArchive
import chunfen.mingli.data.FormOptions
import chunfen.mingli.data.SlotOption
import chunfen.mingli.design.ChoiceGrid
import chunfen.mingli.design.ErrorText
import chunfen.mingli.design.FieldRow
import chunfen.mingli.design.HintText
import chunfen.mingli.design.LightSystemBarIcons
import chunfen.mingli.design.RowDivider
import chunfen.mingli.design.RowValue
import chunfen.mingli.design.SectionBar
import chunfen.mingli.design.Segmented
import chunfen.mingli.design.SerifFamily
import chunfen.mingli.design.ShellPaints
import chunfen.mingli.design.ShellTokens
import chunfen.mingli.design.Slab
import chunfen.mingli.engine.AstroOptions
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.CompatOptions

private val PRECISIONS = listOf(
    AstroOptions.PRECISION_ACCURATE to "准确",
    AstroOptions.PRECISION_APPROXIMATE to "大约",
    AstroOptions.PRECISION_UNKNOWN to "不知道",
)

val ASTRO_TOPICS: List<Pair<String, String>> = listOf(
    "self" to "认识自己",
    "love" to "感情关系",
    "career" to "事业方向",
    "recent" to "近期状态",
)

/** 出生时间的三档：准确时显示时间行，大约时选时段，不知道时只给说明 */
@Composable
fun AstroTimeSection(
    form: BirthProfileForm,
    astro: AstroOptions,
    slots: List<SlotOption>,
    errors: Map<String, String>,
    requesters: Map<String, BringIntoViewRequester>,
    onChange: (AstroOptions) -> Unit,
    onPickTime: () -> Unit,
) {
    var picking by remember { mutableStateOf(false) }
    Column {
        Segmented(
            PRECISIONS,
            astro.precision,
            { onChange(astro.copy(precision = it)) },
            Modifier.fillMaxWidth().padding(vertical = 8.dp),
        )
        RowDivider()
        when (astro.precision) {
            AstroOptions.PRECISION_ACCURATE -> FieldRow(
                R.drawable.ic_time,
                "出生时间",
                modifier = Modifier.anchor(requesters["self.time"]).testTag("pick-time-self"),
                error = errors["self.time"],
                onClick = onPickTime,
            ) {
                RowValue(timeLabel(form.hour, form.minute), "选择时间")
            }
            AstroOptions.PRECISION_APPROXIMATE -> FieldRow(
                R.drawable.ic_time,
                "出生时段",
                modifier = Modifier.anchor(requesters["self.slot"]).testTag("pick-slot"),
                error = errors["self.slot"],
                onClick = { picking = true },
            ) {
                RowValue(slots.firstOrNull { it.value == astro.slot }?.label, "选择时段")
            }
            else -> HintText("只解读当天能确定的落座和相位，不推算上升和宫位。", Modifier.padding(vertical = 12.dp))
        }
    }
    if (picking) {
        Sheet("大约几点出生", onDismiss = { picking = false }) {
            ChoiceGrid(slots.map { it.value to it.label }, astro.slot, columns = 2) {
                onChange(astro.copy(slot = it))
                picking = false
            }
            HintText("按当地时间选择，含起点、不含终点。只展示整个时段中稳定的信息。", Modifier.padding(top = 12.dp, bottom = 16.dp))
        }
    }
}

/** 回拨重复时刻的二选一，接在出生地后面 */
@Composable
fun AstroRepeatedTime(
    form: BirthProfileForm,
    astro: AstroOptions,
    errors: Map<String, String>,
    requesters: Map<String, BringIntoViewRequester>,
    onChange: (AstroOptions) -> Unit,
) {
    val city = form.city ?: return
    if (astro.precision != AstroOptions.PRECISION_ACCURATE) return
    val labels = remember(form, city.timezone) { WallClockCheck.of(form, city.timezone).labels }
    if (labels.isEmpty()) return
    Column(Modifier.anchor(requesters["self.dst"]).padding(bottom = 10.dp)) {
        RowDivider()
        HintText("这一天的时钟发生回拨，请确认出生时刻。", Modifier.padding(vertical = 8.dp))
        Segmented(
            listOf("first" to labels[0], "second" to labels[1]),
            astro.disambiguation,
            { onChange(astro.copy(disambiguation = it)) },
            Modifier.fillMaxWidth(),
        )
        errors["self.dst"]?.let { ErrorText(it, Modifier.padding(top = 6.dp)) }
    }
}

@Composable
fun AstroTopics(astro: AstroOptions, onChange: (AstroOptions) -> Unit) {
    SectionBar("优先阅读", Modifier.padding(top = 12.dp))
    ChoiceGrid(ASTRO_TOPICS, astro.topic, columns = 2) { onChange(astro.copy(topic = it)) }
}

/** 合盘里一方的资料：收起时只显示摘要，展开后是完整表单 */
@Composable
fun PersonPanel(
    title: String,
    form: BirthProfileForm,
    fallbackName: String,
    expanded: Boolean,
    onToggle: () -> Unit,
    tag: String,
    action: @Composable () -> Unit = {},
    content: @Composable () -> Unit,
) {
    SectionBar(title, Modifier.padding(top = 8.dp)) {
        action()
        TextButtonSmall(if (expanded) "收起" else "填写", "toggle-$tag", onToggle)
    }
    if (expanded) {
        content()
        return
    }
    val date = dateLabel(form.year, form.month, form.day, form.calendarType == BirthProfileForm.CALENDAR_LUNAR, form.leapMonth)
    Slab(Modifier.clickable(role = Role.Button, onClick = onToggle).testTag("summary-$tag")) {
        Row(Modifier.fillMaxWidth().padding(vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(painterResource(R.drawable.ic_user), null, tint = ShellTokens.honey, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(
                    "${form.name.ifBlank { fallbackName }} · ${if (form.gender == BirthProfileForm.GENDER_FEMALE) "女" else "男"}",
                    style = TextStyle(fontSize = 15.sp, color = ShellTokens.cream),
                )
                HintText("${date ?: "待选日期"}　${timeLabel(form.hour, form.minute) ?: "待选时间"}")
                HintText(form.city?.fullName ?: "待选出生地")
            }
            Icon(painterResource(R.drawable.ic_go), null, tint = ShellTokens.faint, modifier = Modifier.size(18.dp))
        }
    }
}

@Composable
fun TextButtonSmall(text: String, tag: String, onClick: () -> Unit) {
    Box(
        Modifier.heightIn(min = 44.dp).widthIn(min = 44.dp).clickable(role = Role.Button, onClick = onClick).padding(horizontal = 8.dp).testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = TextStyle(fontSize = 13.sp, color = ShellTokens.gold))
    }
}

/** 关系视角 */
@Composable
fun RelationSelector(options: FormOptions, compat: CompatOptions, onChange: (CompatOptions) -> Unit) {
    Segmented(
        options.relations.map { it.key to it.label },
        compat.relation,
        { onChange(compat.copy(relation = it)) },
        Modifier.fillMaxWidth(),
    )
}

/** 最想了解：当前关系的关注项，可多选，按选中顺序 */
@Composable
fun FocusTags(options: FormOptions, compat: CompatOptions, onChange: (CompatOptions) -> Unit) {
    val tags = options.relations.firstOrNull { it.key == compat.relation }?.focusTags.orEmpty()
    SectionBar("最想了解", Modifier.padding(top = 12.dp)) { HintText("可多选") }
    ChoiceGrid(tags.map { it to it }, "", columns = 2, isSelected = { it in compat.tags }) { tag ->
        onChange(compat.copy(tags = if (tag in compat.tags) compat.tags - tag else compat.tags + tag))
    }
}

/** 对方同意：整段可点 */
@Composable
fun ConsentRow(checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .toggleable(value = checked, role = Role.Checkbox, onValueChange = onChange)
            .testTag("consent")
            .padding(bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val shape = RoundedCornerShape(5.dp)
        Box(
            Modifier
                .size(21.dp)
                .clip(shape)
                .background(if (checked) ShellPaints.selectedStart else ShellTokens.panel)
                .border(1.dp, if (checked) ShellTokens.gold else ShellTokens.rim, shape),
            contentAlignment = Alignment.Center,
        ) {
            if (checked) Icon(painterResource(R.drawable.ic_check), null, tint = ShellTokens.gold, modifier = Modifier.size(16.dp))
        }
        Spacer(Modifier.width(10.dp))
        Text(
            "已获对方同意。本次资料和结果会保存在本机，可在历史中删除。",
            style = TextStyle(fontSize = 13.sp, lineHeight = 20.sp, color = ShellTokens.sub),
        )
    }
}

/** 选一条八字记录带入本人资料 */
@Composable
fun RecordPicker(
    load: suspend () -> List<Pair<DestinyArchive, BirthProfileForm>>,
    onPick: (DestinyArchive, BirthProfileForm) -> Unit,
    onDismiss: () -> Unit,
) {
    var records by remember { mutableStateOf<List<Pair<DestinyArchive, BirthProfileForm>>?>(null) }
    LaunchedEffect(Unit) { records = load() }
    Sheet("从八字记录带入", onDismiss) {
        val list = records ?: return@Sheet
        if (list.isEmpty()) {
            HintText("暂无可用八字记录。可以返回，直接填写本人资料。", Modifier.padding(vertical = 24.dp))
        }
        LazyColumn(Modifier.heightIn(max = 420.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            items(list, key = { it.first.id }) { (record, form) ->
                Column(
                    Modifier
                        .fillMaxWidth()
                        .heightIn(min = 56.dp)
                        .clickable(role = Role.Button) { onPick(record, form) }
                        .testTag("record-${record.id}")
                        .padding(vertical = 10.dp),
                ) {
                    Text(record.summary, style = TextStyle(fontSize = 14.sp, color = ShellTokens.cream))
                    HintText(formatInstant(record.createdAt))
                }
                RowDivider()
            }
        }
        Spacer(Modifier.heightIn(min = 16.dp))
    }
}

/** 填写页的抽屉外框 */
@Composable
private fun Sheet(title: String, onDismiss: () -> Unit, content: @Composable () -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = ShellTokens.sheet,
        shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp),
    ) {
        LightSystemBarIcons()
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).navigationBarsPadding()) {
            Text(
                title,
                style = TextStyle(fontFamily = SerifFamily, fontSize = 18.sp, color = ShellTokens.cream),
                modifier = Modifier.padding(bottom = 14.dp),
            )
            content()
        }
    }
}

private fun Modifier.anchor(requester: BringIntoViewRequester?): Modifier =
    if (requester == null) this else bringIntoViewRequester(requester)
