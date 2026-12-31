package chunfen.mingli.feature

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import chunfen.mingli.TARGET_PARTNER
import chunfen.mingli.TARGET_SELF
import chunfen.mingli.design.ArtifactFrame
import chunfen.mingli.design.Capsule
import chunfen.mingli.design.DiamondHeading
import chunfen.mingli.design.KeyValueRow
import chunfen.mingli.design.MingliTokens
import chunfen.mingli.design.MingliTopBar
import chunfen.mingli.design.MingliType
import chunfen.mingli.design.TextAction
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.ChartOutcome
import chunfen.mingli.engine.Discipline
import chunfen.mingli.engine.QimenForm
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** 上次填的「我」方生辰资料（存在应用设置里） */
const val KEY_LAST_PROFILE = "last_profile"

/**
 * 模块页：生辰表单 → 排盘 → 结果摘要（盘面在 09–14 接入）。
 *
 * 五个模块共用这一页；只有输入拼装与文案按学科不同。
 * 状态放在 [ModuleViewModel] 里 —— 导航到城市选择页时本页组合会被释放。
 */
@Composable
fun ModuleScreen(
    discipline: Discipline,
    cityResults: Map<String, String>,
    onCityPicked: (target: String, fullName: String) -> Unit,
    onCityResultConsumed: (target: String) -> Unit,
    onOpenCity: (target: String) -> Unit,
    onOpenHistory: () -> Unit,
) {
    val viewModel: ModuleViewModel = viewModel()

    // 城市选择结果回填（谁发起的就填谁）
    LaunchedEffect(cityResults) {
        if (cityResults.isEmpty()) return@LaunchedEffect
        for ((target, fullName) in cityResults) {
            viewModel.applyCity(target, fullName)
            onCityResultConsumed(target)
        }
    }

    // 上次填的资料预填
    LaunchedEffect(Unit) { viewModel.restoreLastProfile() }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
    ) {
        MingliTopBar(
            title = discipline.label,
            actions = {
                TextAction(text = "历史", onClick = onOpenHistory)
                TextAction(text = "改资料", color = MingliTokens.goldText, onClick = { viewModel.toggleEditing() })
            },
        )

        Column(modifier = Modifier.padding(horizontal = 12.dp)) {
            if (viewModel.editing) {
                DiamondHeading(text = "生辰资料")
                Row(Modifier.fillMaxWidth().padding(top = 10.dp)) {
                    when (discipline) {
                        Discipline.BAZI, Discipline.ZIWEI, Discipline.ASTROLOGY -> BirthProfileForm(
                            form = viewModel.selfForm,
                            onChange = viewModel::updateSelfForm,
                            onPickCity = { onOpenCity(TARGET_SELF) },
                            modifier = Modifier.weight(1f),
                        )
                        Discipline.QIMEN -> QimenForm(
                            form = viewModel.qimenForm,
                            onChange = viewModel::updateQimenForm,
                            onPickCity = { onOpenCity(TARGET_SELF) },
                        )
                        Discipline.COMPATIBILITY -> Column(Modifier.weight(1f)) {
                            Text("我", style = MingliType.cardTitle)
                            BirthProfileForm(
                                form = viewModel.selfForm,
                                onChange = viewModel::updateSelfForm,
                                onPickCity = { onOpenCity(TARGET_SELF) },
                            )
                            Text("对方", style = MingliType.cardTitle, modifier = Modifier.padding(top = 12.dp))
                            BirthProfileForm(
                                form = viewModel.partnerForm,
                                onChange = viewModel::updatePartnerForm,
                                onPickCity = { onOpenCity(TARGET_PARTNER) },
                                tagPrefix = "partner",
                            )
                        }
                    }
                }
                Button(
                    onClick = { viewModel.chart(discipline) },
                    enabled = !viewModel.busy,
                    modifier = Modifier.fillMaxWidth().padding(top = 14.dp).testTag("chart-button"),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = MingliTokens.gold,
                        contentColor = MingliTokens.bg,
                    ),
                ) {
                    Text(
                        if (viewModel.busy) "排盘中…" else "排盘",
                        style = MingliType.label.copy(color = MingliTokens.bg),
                    )
                }
            }

            when (val state = viewModel.outcome) {
                null -> Unit
                is ChartOutcome.Failed -> ArtifactFrame(Modifier.fillMaxWidth().padding(top = 12.dp)) {
                    Column {
                        Text("排盘失败", style = MingliType.cardTitle, color = MingliTokens.ji)
                        Text(state.error.message, style = MingliType.body, modifier = Modifier.padding(top = 4.dp))
                    }
                }
                is ChartOutcome.Ok -> ArtifactFrame(Modifier.fillMaxWidth().padding(top = 12.dp)) {
                    Column {
                        Text("已出盘", style = MingliType.cardTitle, color = MingliTokens.goldText)
                        Row(
                            Modifier.fillMaxWidth().padding(top = 8.dp),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Capsule(discipline.label, color = MingliTokens.goldText)
                            Capsule("引擎 ${state.envelope.engineVersion}")
                        }
                        KeyValueRow("结果结构版本", state.envelope.schemaVersion.toString())
                        KeyValueRow("耗时", "${state.envelope.elapsedMs} 毫秒")
                        KeyValueRow("参照时刻", formatInstant(viewModel.referenceMs))
                        Text(
                            "盘面与解读在后续工单接入，这里先确认排盘通路与记录。",
                            style = MingliType.note,
                            modifier = Modifier.padding(top = 8.dp),
                        )
                    }
                }
            }
        }
    }
}

/** 列表里显示的摘要 */
fun summaryOf(
    discipline: Discipline,
    self: BirthProfileForm,
    partner: BirthProfileForm,
    qimen: QimenForm,
): String = when (discipline) {
    Discipline.QIMEN -> listOf(
        "${qimen.year}-${qimen.month}-${qimen.day} ${qimen.hour}:${qimen.minute}",
        qimen.city?.fullName ?: "未选择城市",
    ).joinToString(" · ")
    Discipline.COMPATIBILITY -> listOf(
        self.name.ifBlank { "我" },
        partner.name.ifBlank { "对方" },
        self.city?.fullName ?: "未选择城市",
    ).joinToString(" · ")
    else -> listOf(
        self.name.ifBlank { "未署名" },
        if (self.gender == BirthProfileForm.GENDER_FEMALE) "女" else "男",
        if (self.calendarType == BirthProfileForm.CALENDAR_LUNAR) "农历" else "公历",
        "${self.year}-${self.month}-${self.day} ${self.hour}:${self.minute}",
        self.city?.fullName ?: "未选择城市",
    ).joinToString(" · ")
}

/** 毫秒 → 本地时间 */
fun formatInstant(epochMs: Long): String {
    if (epochMs <= 0L) return "—"
    return DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
        .format(Instant.ofEpochMilli(epochMs).atZone(ZoneId.systemDefault()))
}
