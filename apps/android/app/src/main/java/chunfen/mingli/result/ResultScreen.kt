@file:OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)

package chunfen.mingli.result

import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.lifecycle.ViewModel
import androidx.compose.runtime.saveable.SaveableStateRegistry
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.key
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.CompositionLocalProvider
import chunfen.mingli.design.isLandscapeBoard
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.LaunchedEffect
import chunfen.mingli.design.isLargeFont
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import chunfen.mingli.R
import chunfen.mingli.data.DestinyArchive
import chunfen.mingli.data.FormOptions
import chunfen.mingli.data.LunarCalendar
import chunfen.mingli.design.DetailSheet
import chunfen.mingli.design.Group
import chunfen.mingli.design.MingliTokens
import chunfen.mingli.design.Paragraph
import chunfen.mingli.design.artOf
import chunfen.mingli.design.serif
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.Discipline
import chunfen.mingli.feature.ASTRO_TOPICS
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.launch

/** 应用当前写出的结果结构版本；更早的记录只显示说明 */
const val PAYLOAD_SCHEMA_VERSION = 2

/**
 * 当前这张盘的阅读状态：滚动位置、展开过的解读、合盘视角与关注顺序。
 *
 * 「改资料」时结果页会离开组合，切底栏也一样，这些要在页面之外记着，回来原样恢复。
 * 只记当前这一张：换了盘就丢掉，从顶部看起。
 */
class ReadingMemory : ViewModel() {
    private var recordId = ""
    var saved: Map<String, List<Any?>>? = null
    var compat: CompatViewState? = null

    fun open(id: String): ReadingMemory {
        if (id != recordId) {
            recordId = id
            saved = null
            compat = null
        }
        return this
    }
}

/**
 * 一张盘的结果页。
 *
 * [onBack] 非空表示历史里的只读记录：按存下的结果显示，不重新计算；
 * 每次打开都从顶部和当时提交的视角开始。
 */
@Composable
fun ResultScreen(
    record: DestinyArchive,
    form: BirthProfileForm?,
    calendar: LunarCalendar,
    scroll: ScrollState,
    onEdit: (() -> Unit)? = null,
    onOpenHistory: (() -> Unit)? = null,
    onBack: (() -> Unit)? = null,
    /** 只读记录的「重新排」 */
    onRerun: (() -> Unit)? = null,
) {
    val page: @Composable (ReadingMemory?) -> Unit = { memory ->
        ResultContent(record, form, calendar, scroll, onEdit, onOpenHistory, onBack, onRerun, memory)
    }
    key(record.id) {
        if (onBack != null) {
            page(null)
        } else {
            val memory = viewModel<ReadingMemory>().open(record.id)
            val registry = remember(record.id) { SaveableStateRegistry(memory.saved) { true } }
            CompositionLocalProvider(LocalSaveableStateRegistry provides registry) { page(memory) }
            // 要写在页面内容之后：销毁按反序进行，这时里面的状态还登记着
            DisposableEffect(registry) { onDispose { memory.saved = registry.performSave() } }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ResultContent(
    record: DestinyArchive,
    form: BirthProfileForm?,
    calendar: LunarCalendar,
    scroll: ScrollState,
    onEdit: (() -> Unit)?,
    onOpenHistory: (() -> Unit)?,
    onBack: (() -> Unit)?,
    onRerun: (() -> Unit)?,
    memory: ReadingMemory?,
) {
    val discipline = Discipline.byId(record.discipline) ?: Discipline.BAZI
    val context = LocalContext.current
    val options = remember {
        FormOptions.parse(context.assets.open(FormOptions.ASSET_NAME).bufferedReader().use { it.readText() })
    }
    val focusOptions = { relation: String -> options.relations.firstOrNull { it.key == relation }?.focusTags.orEmpty() }
    val readOnly = onBack != null
    val supported = record.schemaVersion == PAYLOAD_SCHEMA_VERSION
    // 各模块：解析结果、组头部。解析不出来就没有 parsed，页面给说明而不补数据
    val parsed = remember(record.id, form) {
        if (supported) parse(discipline, record, form, calendar, focusOptions, memory) else null
    }
    val header = parsed?.header
    var showProfile by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()
    // 滚过 90dp 收成一行，回到最顶才展开（用两个阈值避免在临界处来回跳）
    val threshold = with(LocalDensity.current) { 90.dp.toPx() }
    var collapsed by remember(record.id) { mutableStateOf(false) }
    LaunchedEffect(record.id) {
        snapshotFlow {
            val inList = listState.firstVisibleItemIndex > 0 || listState.firstVisibleItemScrollOffset > threshold
            val atTop = scroll.value == 0 && listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset == 0
            when {
                scroll.value > threshold || inList -> true
                atTop -> false
                else -> null
            }
        }.collect { if (it != null) collapsed = it }
    }
    val landscape = isLandscapeBoard()

    Column(
        Modifier
            .fillMaxSize()
            .background(MingliTokens.bg)
            .background(Brush.verticalGradient(0f to Color(0x8C222C62), 0.35f to Color.Transparent))
            .statusBarsPadding(),
    ) {
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = if (collapsed || landscape) 48.dp else 56.dp)
                .padding(start = if (readOnly) 4.dp else 16.dp, end = 4.dp, top = if (collapsed || landscape) 0.dp else 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (onBack != null) IconAction(R.drawable.ic_back, "返回", onBack)
            Column(
                Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp)
                    .then(if (header != null) Modifier.clickable(role = Role.Button) { showProfile = true } else Modifier),
                verticalArrangement = Arrangement.Center,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        if (readOnly) "${discipline.shortLabel}记录 · 只读" else artOf(discipline).title,
                        style = serif(if (collapsed) 16 else if (readOnly) 19 else 22, spacing = 1.5f),
                        modifier = Modifier.testTag("top-bar-title").semantics { heading() },
                    )
                    if (header != null) {
                        Icon(
                            painterResource(R.drawable.ic_down),
                            contentDescription = "查看排盘资料",
                            tint = MingliTokens.t3,
                            modifier = Modifier.padding(start = 6.dp).size(14.dp).rotate(0f),
                        )
                    }
                }
                if (!collapsed) {
                    Text(
                        header?.subtitle ?: record.summary,
                        style = TextStyle(fontSize = 11.sp, color = MingliTokens.t3),
                        maxLines = if (isLargeFont()) 2 else 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.testTag("result-subtitle"),
                    )
                }
            }
            onEdit?.let { TextAction(if (discipline == Discipline.QIMEN) "改时间" else "改资料", it) }
            onOpenHistory?.let { TextAction("历史", it) }
            onRerun?.let { TextAction("重新排", it) }
        }
        header?.chips?.takeIf { !collapsed && !landscape }?.let { chips ->
            FlowRow(
                Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                chips.forEach { Text(it, style = TextStyle(fontSize = 11.sp, color = MingliTokens.t2)) }
            }
        }

        val list = parsed?.list
        if (list != null) {
            LazyColumn(state = listState, modifier = Modifier.weight(1f).fillMaxWidth().testTag("result-scroll")) {
                list()
                item { Footer { scope.launch { listState.animateScrollToItem(0) } } }
            }
        } else {
            Column(Modifier.weight(1f).verticalScroll(scroll).testTag("result-scroll")) {
                when {
                    !supported -> Explain(
                        "旧版记录",
                        "这条记录由更早的版本生成（结构版本 ${record.schemaVersion}），当前版本无法展开盘面。记录仍保存在本机。",
                    )
                    parsed != null -> parsed.body()
                        else -> Explain("无法解析这条记录", "结果里缺少盘面必需的数据，未用其他记录补齐。")
                }
                Footer(if (parsed != null) ({ scope.launch { scroll.animateScrollTo(0) }; Unit }) else null)
            }
        }
    }

    if (showProfile && parsed != null) {
        val correct = parsed.correct
        if (correct != null && form != null) {
            ProfileDetail(record, form, correct, header) { showProfile = false }
        } else {
            DetailSheet(if (discipline == Discipline.QIMEN) "起局资料" else "排盘资料", { showProfile = false }) {
                Paragraph(record.summary)
                header?.chips?.forEach { Paragraph(it, color = MingliTokens.t3) }
            }
        }
    }
}

/** 页尾：参考声明与回到盘面 */
@Composable
private fun Footer(onTop: (() -> Unit)?) {
    Column(Modifier.fillMaxWidth()) {
        Paragraph("仅供传统文化参考。", Modifier.fillMaxWidth().padding(top = 24.dp, start = 16.dp), MingliTokens.t3)
        if (onTop != null) {
            val shape = RoundedCornerShape(14.dp)
            Box(
                Modifier
                    .fillMaxWidth()
                    .padding(16.dp)
                    .heightIn(min = 48.dp)
                    .border(1.dp, MingliTokens.panelLine, shape)
                    .clickable(role = Role.Button, onClick = onTop),
                contentAlignment = Alignment.Center,
            ) {
                Text("回到盘面", style = TextStyle(fontSize = 14.sp, color = MingliTokens.goldText))
            }
        }
    }
}

/** 一张解析成功的盘 */
private class Parsed(
    val header: ResultHeader?,
    /** 生辰类盘面的校正时间；起局没有 */
    val correct: CorrectedTime?,
    val body: @Composable () -> Unit = {},
    /** 有需要吸顶的内容时用列表布局 */
    val list: (LazyListScope.() -> Unit)? = null,
)

private fun parse(
    discipline: Discipline,
    record: DestinyArchive,
    form: BirthProfileForm?,
    calendar: LunarCalendar,
    focusOptions: (relation: String) -> List<String>,
    memory: ReadingMemory?,
): Parsed? {
    fun header(build: (BirthProfileForm) -> ResultHeader) = form?.let { runCatching { build(it) }.getOrNull() }
    return when (discipline) {
        Discipline.BAZI -> BaziResult.parse(record.payload)?.let { result ->
            Parsed(
                header { ResultHeader.bazi(it, result.correct, result.pillars[3].name, calendar) },
                result.correct,
                body = { BaziBody(result) },
            )
        }
        Discipline.ZIWEI -> ZiweiResult.parse(record.payload)?.let { result ->
            Parsed(
                header { ResultHeader.ziwei(it, result.correct, result.chart.solarDate, result.chart.time, calendar) },
                result.correct,
                body = { ZiweiBody(result, form) },
            )
        }
        Discipline.COMPATIBILITY -> CompatResult.parse(record.payload)?.let { result ->
            // 视角与关注顺序只在当次浏览有效，不写回记录；从修改副本返回时沿用
            val state = memory?.compat
                ?: CompatViewState(result.relation, result.focusTags).also { memory?.compat = it }
            Parsed(
                header = ResultHeader.compatibility(form?.name.orEmpty(), result.partnerName),
                correct = result.correct,
                list = {
                    item { CompatPairTable(result) }
                    stickyHeader { CompatRelationTabs(state) }
                    item { CompatViewBody(result, state, focusOptions(state.relation)) }
                },
            )
        }
        Discipline.QIMEN -> QimenResult.parse(record.payload)?.let { result ->
            Parsed(
                header = ResultHeader.qimen(record.summary, result),
                correct = null,
                body = { QimenBody(result) },
            )
        }
        Discipline.ASTROLOGY -> AstrologyResult.parse(record.payload)?.let { result ->
            Parsed(
                header = ResultHeader.astrology(result, topicOf(record.inputJson)),
                correct = null,
                body = { AstrologyBody(result) },
            )
        }
    }
}

/** 提交时选的阅读主题 */
private fun topicOf(inputJson: String): String {
    val key = Regex("\"topic\":\"(\\w+)\"").find(inputJson)?.groupValues?.get(1)
    return ASTRO_TOPICS.firstOrNull { it.first == key }?.second.orEmpty()
}

/** 点标题看到的排盘资料 */
@Composable
private fun ProfileDetail(
    record: DestinyArchive,
    form: BirthProfileForm,
    correct: CorrectedTime,
    header: ResultHeader?,
    onDismiss: () -> Unit,
) {
    DetailSheet("排盘资料", onDismiss) {
        Text(form.name.ifBlank { "未署名" }, style = serif(14, MingliTokens.gold), modifier = Modifier.padding(top = 4.dp))
        Paragraph(header?.subtitle.orEmpty())
        Paragraph(form.city?.fullName ?: "未选择出生地")
        Group(
            "时刻校正",
            listOf(
                "实际按 %04d-%02d-%02d %02d:%02d 排盘".format(
                    correct.year, correct.month, correct.day, correct.hour, correct.minute,
                ),
                correct.summary,
            ),
        )
        val day = DateTimeFormatter.ofPattern("yyyy年M月d日")
            .format(Instant.ofEpochMilli(record.referenceEpochMs).atZone(ZoneId.systemDefault()))
        Paragraph("排盘参照日期 $day", color = MingliTokens.t3)
    }
}

@Composable
private fun Explain(title: String, message: String) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 32.dp, vertical = 48.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(painterResource(R.drawable.ic_info), null, tint = MingliTokens.gold, modifier = Modifier.size(34.dp))
        Text(title, style = serif(18), modifier = Modifier.padding(top = 14.dp))
        Text(
            message,
            style = TextStyle(fontSize = 13.sp, lineHeight = 22.sp, color = MingliTokens.t2),
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = 10.dp),
        )
    }
}

@Composable
private fun TextAction(text: String, onClick: () -> Unit) {
    Box(
        Modifier.heightIn(min = 48.dp).widthIn(min = 48.dp).clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = TextStyle(fontSize = 14.sp, color = MingliTokens.goldText))
    }
}

@Composable
private fun IconAction(icon: Int, label: String, onClick: () -> Unit) {
    Box(
        Modifier.size(48.dp).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(icon), null, tint = MingliTokens.t2, modifier = Modifier.size(22.dp))
    }
}
