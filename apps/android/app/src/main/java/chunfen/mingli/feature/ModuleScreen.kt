@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package chunfen.mingli.feature

import androidx.compose.ui.platform.LocalDensity
import androidx.compose.runtime.derivedStateOf
import chunfen.mingli.design.isSplitForm
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ScrollState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import chunfen.mingli.design.MingliDialog
import chunfen.mingli.design.SerifFamily
import chunfen.mingli.design.artOf
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.ui.semantics.Role
import chunfen.mingli.design.ChoiceGrid
import chunfen.mingli.design.Segmented
import androidx.compose.foundation.layout.height
import chunfen.mingli.engine.AstroOptions
import chunfen.mingli.engine.CompatOptions
import chunfen.mingli.R
import chunfen.mingli.result.ResultScreen
import chunfen.mingli.TARGET_PARTNER
import chunfen.mingli.TARGET_SELF
import chunfen.mingli.design.HeaderAction
import chunfen.mingli.design.HintText
import chunfen.mingli.design.ModuleHeader
import chunfen.mingli.design.PrimaryButton
import chunfen.mingli.design.SectionBar
import chunfen.mingli.design.ShellTokens
import chunfen.mingli.engine.Discipline
import chunfen.mingli.engine.BirthProfileForm as BirthProfile
import chunfen.mingli.engine.QimenForm as QimenDraft
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** 主按钮文案 */
private fun actionText(discipline: Discipline): String = when (discipline) {
    Discipline.BAZI, Discipline.ZIWEI -> "开始排盘"
    Discipline.QIMEN -> "开始起局"
    Discipline.ASTROLOGY -> "生成星盘"
    Discipline.COMPATIBILITY -> "生成合盘"
}

/**
 * 模块页：有结果时显示结果（盘面由后续工单接入），否则填写资料。
 *
 * 两种视图各自记滚动位置，改资料取消后回到原来读到的地方。
 */
@Composable
fun ModuleScreen(
    discipline: Discipline,
    viewModel: ModuleViewModel,
    onOpenCity: (target: String) -> Unit,
    onOpenHistory: () -> Unit,
    onBackToBazi: () -> Unit,
    /** 放弃「重新排」：回到历史里的那条记录 */
    onReturnToRecord: () -> Unit,
) {
    val state = viewModel.stateOf(discipline)
    val formScroll = rememberSaveable(saver = ScrollState.Saver) { ScrollState(0) }
    val editScroll = rememberSaveable(saver = ScrollState.Saver) { ScrollState(0) }
    val resultScroll = rememberSaveable(saver = ScrollState.Saver) { ScrollState(0) }
    var sheet by remember { mutableStateOf<Sheet?>(null) }
    // 换了一张盘就从顶部看起
    LaunchedEffect(state.reading?.record?.id) {
        val id = state.reading?.record?.id
        if (id != null && viewModel.shownRecord[discipline] != id) {
            viewModel.shownRecord[discipline] = id
            resultScroll.scrollTo(0)
        }
    }

    val cancelEdit = {
        if (viewModel.cancelRerun(discipline)) onReturnToRecord() else viewModel.cancelEdit(discipline)
    }

    // 返回顺序：修改副本 → 结果 → 回八字 → 系统
    BackHandler(enabled = state.edit != null || state.reading != null || discipline != Discipline.BAZI) {
        when {
            state.edit != null -> cancelEdit()
            state.reading != null -> viewModel.leaveResult(discipline)
            else -> onBackToBazi()
        }
    }

    val reading = state.reading
    when {
        discipline in viewModel.unsupported -> UnsupportedScreen(
            discipline,
            allModules = viewModel.unsupported.size == Discipline.entries.size,
            onOpenHistory = onOpenHistory,
        )
        reading != null && state.edit == null ->
            ResultScreen(
                record = reading.record,
                form = reading.draft.self,
                calendar = viewModel.calendar,
                scroll = resultScroll,
                onEdit = { viewModel.startEdit(discipline) },
                onOpenHistory = onOpenHistory,
            )
        else -> FormPage(
            discipline = discipline,
            viewModel = viewModel,
            state = state,
            scroll = if (state.edit != null) editScroll else formScroll,
            onOpenSheet = { sheet = it },
            onOpenCity = onOpenCity,
            onOpenHistory = onOpenHistory,
            onCancelEdit = cancelEdit,
        )
    }

    sheet?.let { open -> PickerHost(discipline, viewModel, open) { sheet = null } }
    NoticeHost(discipline, viewModel, state.notice)
}

@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
@Composable
private fun FormPage(
    discipline: Discipline,
    viewModel: ModuleViewModel,
    state: ModuleState,
    scroll: ScrollState,
    onOpenSheet: (Sheet) -> Unit,
    onOpenCity: (target: String) -> Unit,
    onOpenHistory: () -> Unit,
    onCancelEdit: () -> Unit,
) {
    val draft = viewModel.draftOf(discipline)
    val self = draft.self
    val requesters = remember {
        listOf("self.date", "self.time", "self.city", "self.slot", "self.dst", "partner.date", "partner.time", "partner.city",
            "qimen.date", "qimen.time", "qimen.city").associateWith { BringIntoViewRequester() }
    }
    // 提交没通过：滚到第一个错处
    LaunchedEffect(state.rejected) {
        if (state.rejected > 0) state.errors.keys.firstOrNull()?.let { requesters[it]?.bringIntoView() }
    }

    val split = isSplitForm()
    val header: @Composable () -> Unit = {
        ModuleHeader(
            discipline = discipline,
            onCancelEdit = if (state.edit != null) onCancelEdit else null,
            fill = split,
        ) {
            HeaderAction(text = "历史", icon = R.drawable.ic_history, onClick = onOpenHistory)
        }
    }
    val compactAfter = with(LocalDensity.current) { 80.dp.toPx() }
    val showCompactBar by remember(scroll) { derivedStateOf { scroll.value > compactAfter } }

    Box {
    Row(Modifier.fillMaxSize()) {
    if (split) Box(Modifier.weight(0.4f).fillMaxHeight()) { header() }
    Column(Modifier.weight(if (split) 0.6f else 1f).fillMaxHeight().then(if (split) Modifier.statusBarsPadding() else Modifier)) {
        Column(Modifier.weight(1f).verticalScroll(scroll)) {
            if (!split) header()
            Column(Modifier.padding(start = 20.dp, end = 20.dp, bottom = 15.dp)) {
                when (discipline) {
                    Discipline.BAZI, Discipline.ZIWEI -> {
                        SectionBar("生辰资料")
                        BirthProfileForm(
                            form = self,
                            key = "self",
                            errors = state.errors,
                            requesters = requesters,
                            cityPlaceholder = "选填，可校正时间",
                            onChange = { viewModel.updateSelf(discipline, it) },
                            onPickDate = { onOpenSheet(Sheet.Date(TARGET_SELF)) },
                            onPickTime = { onOpenSheet(Sheet.Time(TARGET_SELF)) },
                            onPickCity = { onOpenCity(TARGET_SELF) },
                        )
                        HintText(
                            if (self.city != null) "将按出生地经度校正真太阳时。" else "不选出生地时，按标准时间排盘。",
                            Modifier.padding(start = 2.dp, top = 9.dp),
                        )
                    }
                    Discipline.ASTROLOGY -> {
                        SectionBar("生辰资料")
                        val onAstro = { options: AstroOptions -> viewModel.updateAstro(discipline, options) }
                        BirthProfileForm(
                            form = self,
                            key = "self",
                            errors = state.errors,
                            requesters = requesters,
                            cityPlaceholder = "选择城市",
                            onChange = { viewModel.updateSelf(discipline, it) },
                            onPickDate = { onOpenSheet(Sheet.Date(TARGET_SELF)) },
                            onPickTime = { onOpenSheet(Sheet.Time(TARGET_SELF)) },
                            onPickCity = { onOpenCity(TARGET_SELF) },
                            showGender = false,
                            allowLunar = false,
                            showPeriod = false,
                            timeContent = {
                                AstroTimeSection(
                                    self, draft.astro, viewModel.options.slots, state.errors, requesters, onAstro,
                                    onPickTime = { onOpenSheet(Sheet.Time(TARGET_SELF)) },
                                )
                            },
                            afterCity = { AstroRepeatedTime(self, draft.astro, state.errors, requesters, onAstro) },
                        )
                        AstroTopics(draft.astro, onAstro)
                    }
                    Discipline.QIMEN -> {
                        LaunchedEffect(Unit) { viewModel.refreshQimenNow(discipline) }
                        SectionBar("起局信息")
                        QimenForm(
                            form = draft.qimen,
                            errors = state.errors,
                            requesters = requesters,
                            onPickDate = { onOpenSheet(Sheet.Date(TARGET_SELF)) },
                            onPickTime = { onOpenSheet(Sheet.Time(TARGET_SELF)) },
                            onPickCity = { onOpenCity(TARGET_SELF) },
                        )
                        QimenOptions(
                            form = draft.qimen,
                            onChange = { viewModel.updateQimen(discipline, it) },
                            onResetNow = { viewModel.resetQimenNow(discipline) },
                        )
                    }
                    Discipline.COMPATIBILITY -> CompatibilityFields(
                        viewModel, state, draft, requesters, onOpenSheet, onOpenCity,
                    )
                }
            }
        }
        // 键盘弹出时收起操作区
        if (!WindowInsets.isImeVisible) {
            Column(Modifier.fillMaxWidth().background(ShellTokens.bg).padding(start = 20.dp, end = 20.dp, top = 10.dp)) {
                val compatibility = discipline == Discipline.COMPATIBILITY
                if (compatibility) {
                    ConsentRow(draft.compat.consent) { viewModel.updateCompat(discipline, draft.compat.copy(consent = it)) }
                }
                PrimaryButton(
                    text = actionText(discipline),
                    enabled = !compatibility || draft.compat.consent,
                    onClick = { viewModel.chart(discipline) },
                    modifier = Modifier.testTag("chart-button"),
                )
                if (compatibility) Spacer(Modifier.height(12.dp)) else Row(
                    Modifier.fillMaxWidth().heightIn(min = 39.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center,
                ) {
                    Icon(
                        painterResource(R.drawable.ic_shield),
                        contentDescription = null,
                        tint = ShellTokens.faint,
                        modifier = Modifier.size(15.dp),
                    )
                    Spacer(Modifier.width(6.dp))
                    Text("离线排盘 · 资料仅存本机", style = TextStyle(fontSize = 12.sp, color = ShellTokens.faint))
                }
            }
        }
    }
    }
    // 两栏布局时题图一直在左边，不需要
    if (showCompactBar && !split) {
        Row(
            Modifier
                .fillMaxWidth()
                .background(ShellTokens.panel)
                .statusBarsPadding()
                .heightIn(min = 52.dp)
                .padding(start = 20.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (state.edit != null) HeaderAction(text = "取消修改", icon = R.drawable.ic_back, onClick = onCancelEdit)
            Text(
                artOf(discipline).title,
                style = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.Bold, fontSize = 18.sp, color = ShellTokens.cream),
                modifier = Modifier.weight(1f),
            )
            HeaderAction(text = "历史", icon = R.drawable.ic_history, onClick = onOpenHistory)
        }
    }
    }
}

/** 合盘：关系视角、双方资料与关注项 */
@Composable
private fun CompatibilityFields(
    viewModel: ModuleViewModel,
    state: ModuleState,
    draft: Draft,
    requesters: Map<String, BringIntoViewRequester>,
    onOpenSheet: (Sheet) -> Unit,
    onOpenCity: (target: String) -> Unit,
) {
    val discipline = Discipline.COMPATIBILITY
    val options = viewModel.options
    val onCompat = { compat: CompatOptions -> viewModel.updateCompat(discipline, compat) }
    var expanded by rememberSaveable { mutableStateOf("") }
    var choosing by remember { mutableStateOf(false) }
    // 默认两方都收起为摘要
    val shown = expanded
    // 提交没通过：展开出错的那一方
    LaunchedEffect(state.rejected) {
        if (state.rejected > 0) state.errors.keys.firstOrNull()?.let { expanded = it.substringBefore('.') }
    }

    SectionBar("关系视角")
    RelationSelector(options, draft.compat, onCompat)
    PersonPanel(
        "我的资料",
        draft.self,
        "本人",
        expanded = shown == "self",
        onToggle = { expanded = if (shown == "self") "" else "self" },
        tag = "self",
        action = { TextButtonSmall("从八字记录带入", "choose-record") { choosing = true } },
    ) {
        BirthProfileForm(
            form = draft.self,
            key = "self",
            errors = state.errors,
            requesters = requesters,
            cityPlaceholder = "选择城市",
            onChange = { viewModel.updateSelf(discipline, it) },
            onPickDate = { onOpenSheet(Sheet.Date(TARGET_SELF)) },
            onPickTime = { onOpenSheet(Sheet.Time(TARGET_SELF)) },
            onPickCity = { onOpenCity(TARGET_SELF) },
        )
    }
    PersonPanel(
        "对方资料",
        draft.partner,
        "对方",
        expanded = shown == "partner",
        onToggle = { expanded = if (shown == "partner") "" else "partner" },
        tag = "partner",
    ) {
        BirthProfileForm(
            form = draft.partner,
            key = "partner",
            errors = state.errors,
            requesters = requesters,
            cityPlaceholder = "选择城市",
            onChange = { viewModel.updatePartner(discipline, it) },
            onPickDate = { onOpenSheet(Sheet.Date(TARGET_PARTNER)) },
            onPickTime = { onOpenSheet(Sheet.Time(TARGET_PARTNER)) },
            onPickCity = { onOpenCity(TARGET_PARTNER) },
        )
    }
    FocusTags(options, draft.compat, onCompat)
    if (choosing) {
        RecordPicker(
            load = viewModel::baziRecords,
            onPick = { record, form ->
                viewModel.useRecord(discipline, record, form)
                choosing = false
            },
            onDismiss = { choosing = false },
        )
    }
}

/** 问事类别、定局方法、报告篇幅 */
@Composable
private fun QimenOptions(form: QimenDraft, onChange: (QimenDraft) -> Unit, onResetNow: () -> Unit) {
    SectionBar("问事类别", Modifier.padding(top = 12.dp)) {
        if (form.manual) {
            Box(
                Modifier.heightIn(min = 44.dp).clickable(role = Role.Button, onClick = onResetNow).padding(horizontal = 4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text("恢复当前时间", style = TextStyle(fontSize = 13.sp, color = ShellTokens.gold))
            }
        }
    }
    ChoiceGrid(QIMEN_CATEGORIES, form.category, columns = 3) { onChange(form.copy(category = it)) }
    SectionBar("定局方法", Modifier.padding(top = 12.dp))
    Segmented(QIMEN_METHODS, form.juMethod, { onChange(form.copy(juMethod = it)) }, Modifier.fillMaxWidth())
    SectionBar("报告篇幅", Modifier.padding(top = 12.dp))
    Segmented(QIMEN_LENGTHS, form.outputLength, { onChange(form.copy(outputLength = it)) }, Modifier.fillMaxWidth())
}

@Composable
private fun NoticeHost(discipline: Discipline, viewModel: ModuleViewModel, notice: Notice?) {
    val dismiss = { viewModel.dismissNotice(discipline) }
    val retry = { viewModel.chart(discipline) }
    when (notice) {
        null -> Unit
        is Notice.Failed -> MingliDialog("排盘没有成功", notice.message, "重试", retry, dismiss, dismiss = "返回修改")
        is Notice.TimedOut -> MingliDialog("计算超时", notice.message, "重试", retry, dismiss, dismiss = "返回修改")
        is Notice.Unsaved -> MingliDialog(
            "结果尚未保存",
            "排盘成功，但无法写入历史。请释放存储空间后重试，或仅查看本次结果。",
            "重试保存",
            { viewModel.retrySave(discipline) },
            dismiss,
            dismiss = "仅查看",
        )
    }
}

/** 正在开着的抽屉 */
private sealed interface Sheet {
    val target: String

    data class Date(override val target: String) : Sheet
    data class Time(override val target: String) : Sheet
}

/** 抽屉里的起始值取当前表单；确认才写回 */
@Composable
private fun PickerHost(
    discipline: Discipline,
    viewModel: ModuleViewModel,
    sheet: Sheet,
    onClose: () -> Unit,
) {
    val qimen = discipline == Discipline.QIMEN
    val draft = viewModel.draftOf(discipline)
    val person = if (sheet.target == TARGET_PARTNER) draft.partner else draft.self
    val subject = if (qimen) "起局" else "出生"
    when (sheet) {
        is Sheet.Date -> {
            val initial = if (qimen) {
                val q = draft.qimen
                DatePick.start(q.year, q.month, q.day, lunar = false, leap = false)
            } else {
                DatePick.start(
                    person.year,
                    person.month,
                    person.day,
                    lunar = person.calendarType == BirthProfile.CALENDAR_LUNAR,
                    leap = person.leapMonth,
                )
            }
            val allowLunar = !qimen && discipline != Discipline.ASTROLOGY
            DatePickerSheet(
                title = "${subject}日期",
                // 星座只认公历：从别的模块带来的农历日期先换算
                initial = if (allowLunar) initial else initial.switchTo(false, viewModel.calendar),
                calendar = viewModel.calendar,
                birth = !qimen,
                allowLunar = allowLunar,
                onConfirm = {
                    viewModel.applyDate(discipline, sheet.target, it)
                    onClose()
                },
                onDismiss = onClose,
            )
        }
        is Sheet.Time -> TimePickerSheet(
            title = "${subject}时间",
            initialHour = (if (qimen) draft.qimen.hour else person.hour).toIntOrNull() ?: 9,
            initialMinute = (if (qimen) draft.qimen.minute else person.minute).toIntOrNull() ?: 0,
            periods = !qimen && discipline != Discipline.ASTROLOGY,
            onConfirm = { hour, minute ->
                viewModel.applyTime(discipline, sheet.target, hour, minute)
                onClose()
            },
            onDismiss = onClose,
        )
    }
}

/** 列表里显示的摘要 */
fun summaryOf(discipline: Discipline, draft: Draft): String {
    val self = draft.self
    val partner = draft.partner
    val qimen = draft.qimen
    return when (discipline) {
        // 类别在前：历史列表和结果页副题都按这个顺序
        Discipline.QIMEN -> listOf(
            QIMEN_CATEGORIES.firstOrNull { it.first == qimen.category }?.second.orEmpty(),
            "%s-%s-%s %s".format(
                qimen.year,
                qimen.month.padStart(2, '0'),
                qimen.day.padStart(2, '0'),
                timeLabel(qimen.hour, qimen.minute).orEmpty(),
            ),
            qimen.city?.fullName ?: "未选择城市",
        ).joinToString(" · ")
        Discipline.ASTROLOGY -> listOf(
            self.name.ifBlank { "未署名" },
            "${self.year}-${self.month}-${self.day} " + when (draft.astro.precision) {
                AstroOptions.PRECISION_APPROXIMATE -> draft.astro.slot.replace('-', '–')
                AstroOptions.PRECISION_UNKNOWN -> "时间未知"
                else -> timeLabel(self.hour, self.minute).orEmpty()
            },
            self.city?.fullName ?: "未选择城市",
        ).joinToString(" · ")
        Discipline.COMPATIBILITY -> listOf(
            self.name.ifBlank { "我" },
            partner.name.ifBlank { "对方" },
            self.city?.fullName ?: "未选择城市",
        ).joinToString(" · ")
        else -> listOf(
            self.name.ifBlank { "未署名" },
            if (self.gender == BirthProfile.GENDER_FEMALE) "女" else "男",
            if (self.calendarType == BirthProfile.CALENDAR_LUNAR) "农历" else "公历",
            "${self.year}-${self.month}-${self.day} ${timeLabel(self.hour, self.minute).orEmpty()}",
            self.city?.fullName ?: "未选择城市",
        ).joinToString(" · ")
    }
}

/** 毫秒 → 本地时间 */
fun formatInstant(epochMs: Long): String {
    if (epochMs <= 0L) return "—"
    return DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
        .format(Instant.ofEpochMilli(epochMs).atZone(ZoneId.systemDefault()))
}
