package chunfen.mingli.feature

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import chunfen.mingli.R
import chunfen.mingli.data.DestinyArchive
import chunfen.mingli.data.inputFormOf
import chunfen.mingli.design.HintText
import chunfen.mingli.design.MingliDialog
import chunfen.mingli.design.Segmented
import chunfen.mingli.design.SerifFamily
import chunfen.mingli.design.ShellTokens
import chunfen.mingli.design.artOf
import chunfen.mingli.engine.Discipline
import chunfen.mingli.result.PAYLOAD_SCHEMA_VERSION
import chunfen.mingli.result.ResultScreen
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.launch

private const val ALL = "all"

private val DAY = DateTimeFormatter.ofPattern("yyyy年M月d日")
private val CLOCK = DateTimeFormatter.ofPattern("HH:mm:ss")

private fun localTime(epochMs: Long) = Instant.ofEpochMilli(epochMs).atZone(ZoneId.systemDefault())

/**
 * 历史：命理档案按日期分组、可按学科筛选；点开是只读记录，可重新排或删除。
 */
@Composable
fun HistoryScreen(
    viewModel: ModuleViewModel,
    onBack: () -> Unit,
    onRerun: (Discipline) -> Unit,
    onOpenSettings: () -> Unit,
) {
    var archives by remember { mutableStateOf<List<DestinyArchive>?>(null) }
    var selectedId by rememberSaveable { mutableStateOf<String?>(null) }
    var filter by rememberSaveable { mutableStateOf(ALL) }
    var deleting by remember { mutableStateOf<String?>(null) }
    var replacing by remember { mutableStateOf<DestinyArchive?>(null) }
    // 放在只读页分支之外：看完记录回来，滚动位置还在
    val listState = rememberLazyListState()
    val scope = rememberCoroutineScope()

    LaunchedEffect(Unit) {
        archives = viewModel.records()
        // 从「重新排」取消回来：直接打开那条记录（已删除就停在列表）
        viewModel.takePendingRecord()?.let { selectedId = it }
    }

    fun rerun(record: DestinyArchive) {
        viewModel.startRerun(record) { discipline -> onRerun(discipline) }
    }

    val current = archives?.firstOrNull { it.id == selectedId }
    if (current != null) {
        BackHandler { selectedId = null }
        val form = remember(current.id) { inputFormOf(current.inputJson) }
        val discipline = Discipline.byId(current.discipline) ?: Discipline.BAZI
        val canRerun = current.schemaVersion == PAYLOAD_SCHEMA_VERSION && discipline !in viewModel.unsupported
        ResultScreen(
            record = current,
            form = form,
            calendar = viewModel.calendar,
            scroll = rememberScrollState(),
            onBack = { selectedId = null },
            onRerun = if (canRerun) {
                { if (viewModel.hasDraft(discipline)) replacing = current else rerun(current) }
            } else {
                null
            },
        )
        replacing?.let { record ->
            MingliDialog(
                title = "覆盖此模块的草稿？",
                message = "会把这条记录的资料带回填写页，之前的历史记录保持原样。",
                confirm = "带入",
                onConfirm = {
                    replacing = null
                    rerun(record)
                },
                onDismiss = { replacing = null },
                dismiss = "取消",
            )
        }
        return
    }

    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        ArchiveHeader(onBack, onOpenSettings)
        val list = archives ?: return@Column
        Segmented(
            options = listOf(ALL to "全部") + Discipline.entries.map { it.id to it.shortLabel },
            selected = filter,
            onSelect = {
                filter = it
                scope.launch { listState.scrollToItem(0) }
            },
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
        )
        val shown = list.filter { filter == ALL || it.discipline == filter }
        if (shown.isEmpty()) {
            Empty(onBack)
        } else {
            val relations = remember { viewModel.options.relations.associate { it.key to it.label } }
            val days = shown.groupBy { DAY.format(localTime(it.createdAt)) }
            LazyColumn(state = listState, modifier = Modifier.fillMaxWidth().testTag("history-list")) {
                days.forEach { (day, records) ->
                    item(key = "day-$day") {
                        Text(
                            day,
                            style = TextStyle(fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = ShellTokens.gold),
                            modifier = Modifier.padding(start = 20.dp, top = 18.dp, bottom = 6.dp),
                        )
                    }
                    items(records, key = { it.id }) { record ->
                        RecordRow(
                            record,
                            label = remember(record.id) { recordLabel(record, relations) },
                            onOpen = { selectedId = record.id },
                            onDelete = { deleting = record.id },
                        )
                    }
                }
                item { Spacer(Modifier.height(32.dp)) }
            }
        }
    }

    deleting?.let { id ->
        MingliDialog(
            title = "删除这条记录？",
            message = "本机记录删除后无法恢复。已导出的备份不受影响。",
            confirm = "删除",
            onConfirm = {
                deleting = null
                scope.launch {
                    viewModel.delete(id)
                    archives = viewModel.records()
                }
            },
            onDismiss = { deleting = null },
            dismiss = "取消",
            risk = true,
        )
    }
}

@Composable
private fun ArchiveHeader(onBack: () -> Unit, onOpenSettings: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier.size(48.dp).clickable(role = Role.Button, onClick = onBack).semantics { contentDescription = "返回" },
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(R.drawable.ic_back), null, tint = ShellTokens.sub, modifier = Modifier.size(22.dp))
        }
        Text(
            "命理档案",
            style = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.Bold, fontSize = 20.sp, color = ShellTokens.cream),
            modifier = Modifier.weight(1f).padding(start = 6.dp).testTag("top-bar-title").semantics { heading() },
        )
        Row(
            Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onOpenSettings)
                .testTag("open-settings").padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(painterResource(R.drawable.ic_settings), null, tint = ShellTokens.gold, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp))
            Text("备份与设置", style = TextStyle(fontSize = 14.sp, color = ShellTokens.gold))
        }
    }
    Box(Modifier.fillMaxWidth().height(1.dp).background(ShellTokens.line))
}

@Composable
private fun RecordRow(record: DestinyArchive, label: RecordLabel, onOpen: () -> Unit, onDelete: () -> Unit) {
    val discipline = Discipline.byId(record.discipline) ?: Discipline.BAZI
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier
                    .weight(1f)
                    .heightIn(min = 68.dp)
                    .clickable(role = Role.Button, onClick = onOpen)
                    .testTag("history-record")
                    .padding(vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(painterResource(artOf(discipline).tabIcon), null, tint = ShellTokens.honey, modifier = Modifier.size(25.dp))
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(label.title, style = TextStyle(fontSize = 15.sp, color = ShellTokens.cream))
                    Text(label.detail, style = TextStyle(fontSize = 12.sp, color = ShellTokens.faint))
                    if (label.uncorrected) Text("未做真太阳时校正", style = TextStyle(fontSize = 12.sp, color = ShellTokens.gold))
                }
                Text(CLOCK.format(localTime(record.createdAt)), style = TextStyle(fontSize = 12.sp, color = ShellTokens.faint))
            }
            Box(
                Modifier.size(48.dp).clickable(role = Role.Button, onClick = onDelete)
                    .semantics { contentDescription = "删除这条记录" }.testTag("delete-record"),
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(R.drawable.ic_delete), null, tint = ShellTokens.sub, modifier = Modifier.size(19.dp))
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(ShellTokens.line))
    }
}

@Composable
private fun Empty(onBack: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(top = 80.dp, start = 32.dp, end = 32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(painterResource(R.drawable.ic_book), null, tint = ShellTokens.honey, modifier = Modifier.size(38.dp))
        Text(
            "暂无记录",
            style = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.Bold, fontSize = 18.sp, color = ShellTokens.cream),
            modifier = Modifier.padding(top = 14.dp),
        )
        HintText("起盘后，记录会按时间保存在这里。", Modifier.padding(top = 8.dp, bottom = 20.dp))
        chunfen.mingli.design.SecondaryButton("返回", onBack, Modifier.width(160.dp))
    }
}
