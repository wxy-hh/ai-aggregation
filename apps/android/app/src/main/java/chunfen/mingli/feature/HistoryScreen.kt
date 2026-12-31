package chunfen.mingli.feature

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import chunfen.mingli.AppContainer
import chunfen.mingli.data.DestinyArchive
import chunfen.mingli.design.ArtifactFrame
import chunfen.mingli.design.Capsule
import chunfen.mingli.design.DiamondHeading
import chunfen.mingli.design.KeyValueRow
import chunfen.mingli.design.MingliTokens
import chunfen.mingli.design.MingliTopBar
import chunfen.mingli.design.MingliType
import chunfen.mingli.design.TextAction
import chunfen.mingli.engine.Discipline
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 历史：命理档案列表（按时间倒序）与记录详情。
 *
 * 详情只给元信息 —— 盘面在 09–14 接入。
 */
@Composable
fun HistoryScreen(
    container: AppContainer,
    onBack: () -> Unit,
) {
    var archives by remember { mutableStateOf<List<DestinyArchive>>(emptyList()) }
    var selected by remember { mutableStateOf<DestinyArchive?>(null) }

    LaunchedEffect(Unit) {
        archives = withContext(Dispatchers.IO) { container.historyRepository.all() }
    }

    val current = selected
    Column(modifier = Modifier.fillMaxSize()) {
        if (current == null) {
            MingliTopBar(
                title = "历史",
                actions = { TextAction(text = "返回", onClick = onBack) },
            )
            if (archives.isEmpty()) {
                Column(modifier = Modifier.fillMaxWidth().padding(24.dp)) {
                    Text("还没有排盘记录", style = MingliType.cardTitle, color = MingliTokens.t2)
                    Text(
                        "排一次盘就会留下记录：稳定 ID、结果结构版本、引擎版本与参照时刻都在里面。",
                        style = MingliType.note,
                        modifier = Modifier.padding(top = 6.dp),
                    )
                }
            } else {
                LazyColumn(modifier = Modifier.fillMaxWidth()) {
                    items(archives, key = { it.id }) { archive ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { selected = archive }
                                .padding(horizontal = 16.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text(archive.summary, style = MingliType.body, color = MingliTokens.t1)
                                Text(
                                    text = "${formatInstant(archive.createdAt)} · ${archive.engineVersion}",
                                    style = MingliType.note,
                                    modifier = Modifier.padding(top = 4.dp),
                                )
                            }
                            Capsule(
                                text = Discipline.byId(archive.discipline)?.label ?: archive.discipline,
                                color = MingliTokens.goldText,
                            )
                        }
                    }
                }
            }
        } else {
            MingliTopBar(
                title = "记录详情",
                actions = { TextAction(text = "返回列表", onClick = { selected = null }) },
            )
            ArtifactFrame(Modifier.fillMaxWidth().padding(horizontal = 12.dp)) {
                Column {
                    DiamondHeading(text = "命理档案")
                    KeyValueRow("稳定 ID", current.id)
                    KeyValueRow("学科", Discipline.byId(current.discipline)?.label ?: current.discipline)
                    KeyValueRow("记录类型", current.recordType)
                    KeyValueRow("结果结构版本", current.schemaVersion.toString())
                    KeyValueRow("引擎版本", current.engineVersion)
                    KeyValueRow("参照时刻", formatInstant(current.referenceEpochMs))
                    KeyValueRow("耗时", "${current.elapsedMs} 毫秒")
                    KeyValueRow("落盘时间", formatInstant(current.createdAt))
                    KeyValueRow("结果大小", "${current.payload.length} 字节")
                    Text(
                        "输入快照：${current.inputJson.take(120)}",
                        style = MingliType.note,
                        modifier = Modifier.padding(top = 8.dp),
                    )
                }
            }
        }
    }
}
