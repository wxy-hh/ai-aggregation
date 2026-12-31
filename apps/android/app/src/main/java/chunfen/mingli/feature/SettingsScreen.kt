@file:OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)

package chunfen.mingli.feature

import android.content.Context
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.DrawableRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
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
import chunfen.mingli.AppContainer
import chunfen.mingli.R
import chunfen.mingli.data.BackupCodec
import chunfen.mingli.data.ImportResult
import chunfen.mingli.design.HintText
import chunfen.mingli.design.LightSystemBarIcons
import chunfen.mingli.design.MingliDialog
import chunfen.mingli.design.RowDivider
import chunfen.mingli.design.Segmented
import chunfen.mingli.design.SerifFamily
import chunfen.mingli.design.ShellTokens
import chunfen.mingli.design.Slab
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** 导入文件的上限：远大于正常备份，挡住误选的大文件 */
private const val IMPORT_LIMIT_BYTES = 64 * 1024 * 1024

private val MOTION_OPTIONS = listOf("auto" to "自动", "high" to "高品质", "mid" to "平衡", "low" to "省电")

/** 设置页的弹窗 */
private sealed interface Prompt {
    data object Export : Prompt
    data object Clear : Prompt
    data class Message(val title: String, val text: String) : Prompt
}

@Serializable
private data class License(val name: String, val version: String, val license: String, val text: String)

@Serializable
private data class Licenses(val entries: List<License>, val androidLibraries: List<String>)

/** 备份与设置 */
@Composable
fun SettingsScreen(container: AppContainer, viewModel: ModuleViewModel, onBack: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var count by remember { mutableStateOf<Long?>(null) }
    var prompt by remember { mutableStateOf<Prompt?>(null) }
    var page by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf("") }

    suspend fun refresh() {
        count = withContext(Dispatchers.IO) { container.historyRepository.count() }
    }
    androidx.compose.runtime.LaunchedEffect(Unit) { refresh() }

    val export = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        busy = "正在导出…"
        scope.launch {
            val written = withContext(Dispatchers.IO) { writeBackup(context, container, uri) }
            busy = ""
            prompt = written?.let { Prompt.Message("已导出备份", "共 $it 条记录。请保存在私人位置。") }
                ?: Prompt.Message("备份操作失败", "无法写入文件，请检查文件权限与剩余空间。现有记录未改变。")
        }
    }
    val import = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        busy = "正在导入…"
        scope.launch {
            val result = withContext(Dispatchers.IO) { readBackup(context, container, uri) }
            busy = ""
            refresh()
            prompt = importMessage(result)
        }
    }

    Column(Modifier.fillMaxSize()) {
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
                "备份与设置",
                style = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.Bold, fontSize = 20.sp, color = ShellTokens.cream),
                modifier = Modifier.padding(start = 6.dp).testTag("top-bar-title").semantics { heading() },
            )
        }
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 20.dp)) {
            Heading("本机档案 · ${count ?: "…"} 条")
            Slab {
                Line(R.drawable.ic_save, "导出备份", "export") { prompt = Prompt.Export }
                RowDivider()
                Line(R.drawable.ic_load, "导入备份", "import") { import.launch(arrayOf("application/json", "application/octet-stream", "text/plain")) }
                RowDivider()
                Line(R.drawable.ic_delete, "清除上次本人资料", "clear") { prompt = Prompt.Clear }
            }
            HintText(busy.ifEmpty { "清除本人资料不会删除历史。备份文件请单独妥善保存。" }, Modifier.padding(top = 9.dp))

            Heading("动效")
            Segmented(MOTION_OPTIONS, viewModel.motion, viewModel::updateMotion, Modifier.fillMaxWidth().testTag("motion"))
            HintText("高品质会增加耗电和发热。跟随系统减弱动画设置。", Modifier.padding(top = 9.dp))

            Heading("关于问春风")
            Row(Modifier.padding(bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(painterResource(R.drawable.ic_brand), null, tint = ShellTokens.gold, modifier = Modifier.size(26.dp))
                Spacer(Modifier.width(9.dp))
                Text("遇事不决，可问春风", style = TextStyle(fontFamily = SerifFamily, fontSize = 15.sp, color = ShellTokens.gold))
            }
            Slab {
                Line(R.drawable.ic_shield, "隐私说明", "privacy") { page = "privacy" }
                RowDivider()
                Line(R.drawable.ic_book, "开源许可", "license") { page = "license" }
                RowDivider()
                Line(R.drawable.ic_info, "版本", "version", value = versionName(context), onClick = null)
            }
            Spacer(Modifier.heightIn(min = 32.dp))
        }
    }

    when (val open = prompt) {
        null -> Unit
        Prompt.Export -> MingliDialog(
            title = "导出本机档案？",
            message = "文件含称呼、出生时间、地点及合盘双方资料，未加密。请保存到私人位置，勿随意转发。",
            confirm = "选择位置",
            onConfirm = {
                prompt = null
                export.launch("问春风档案-${DateTimeFormatter.ofPattern("yyyyMMdd").format(LocalDate.now())}.json")
            },
            onDismiss = { prompt = null },
            dismiss = "取消",
        )
        Prompt.Clear -> MingliDialog(
            title = "清除上次本人资料？",
            message = "下次填写将从空白开始。本人草稿同时清除，历史记录不变。",
            confirm = "清除",
            onConfirm = {
                prompt = null
                scope.launch {
                    viewModel.clearProfile()
                    prompt = Prompt.Message("已清除", "本人资料已清除。")
                }
            },
            onDismiss = { prompt = null },
            dismiss = "取消",
            risk = true,
        )
        is Prompt.Message -> MingliDialog(open.title, open.text, "知道了", { prompt = null }, { prompt = null })
    }

    if (page.isNotEmpty()) InfoSheet(page) { page = "" }
}

private fun importMessage(result: ImportResult?): Prompt.Message = when (result) {
    is ImportResult.Added ->
        if (result.added == 0) {
            Prompt.Message("没有新增记录", "文件里的记录已在本机，已全部跳过。")
        } else {
            Prompt.Message("导入成功", "本次新增 ${result.added} 条，已跳过 ${result.skipped} 条重复记录。")
        }
    ImportResult.Corrupt -> Prompt.Message("无法识别备份", "文件已损坏或不是问春风的备份。没有改动现有档案。")
    ImportResult.TooNew -> Prompt.Message("备份版本过新", "请更新问春风后重新导入，本机档案未改变。")
    null -> Prompt.Message("备份操作失败", "无法读取文件，请检查文件权限。现有记录未改变。")
}

/** 写出全部档案，返回条数；失败返回 null */
private fun writeBackup(context: Context, container: AppContainer, uri: Uri): Int? = runCatching {
    val records = container.historyRepository.all()
    val text = BackupCodec.encode(records, System.currentTimeMillis())
    val stream = context.contentResolver.openOutputStream(uri, "wt") ?: error("打不开文件")
    stream.use { it.write(text.toByteArray(Charsets.UTF_8)) }
    records.size
}.getOrNull()

/** 读入并合并；读不了返回 null */
private fun readBackup(context: Context, container: AppContainer, uri: Uri): ImportResult? = runCatching {
    val stream = context.contentResolver.openInputStream(uri) ?: error("打不开文件")
    val bytes = stream.use { input ->
        val buffer = java.io.ByteArrayOutputStream()
        val chunk = ByteArray(64 * 1024)
        while (true) {
            val read = input.read(chunk)
            if (read < 0) break
            buffer.write(chunk, 0, read)
            if (buffer.size() > IMPORT_LIMIT_BYTES) return@runCatching ImportResult.Corrupt
        }
        buffer.toByteArray()
    }
    BackupCodec.import(container.historyRepository, container.database, bytes.toString(Charsets.UTF_8))
}.getOrNull()

private fun versionName(context: Context): String =
    context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty()

@Composable
private fun Heading(text: String) {
    Text(
        text,
        style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = ShellTokens.gold),
        modifier = Modifier.padding(top = 22.dp, bottom = 10.dp).semantics { heading() },
    )
}

@Composable
private fun Line(@DrawableRes icon: Int, label: String, tag: String, value: String? = null, onClick: (() -> Unit)?) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 56.dp)
            .then(if (onClick != null) Modifier.clickable(role = Role.Button, onClick = onClick) else Modifier)
            .testTag("line-$tag"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(painterResource(icon), null, tint = ShellTokens.honey, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(11.dp))
        Text(label, style = TextStyle(fontSize = 15.sp, color = ShellTokens.cream), modifier = Modifier.weight(1f))
        value?.let { Text(it, style = TextStyle(fontSize = 13.sp, color = ShellTokens.faint)) }
        if (onClick != null) Icon(painterResource(R.drawable.ic_go), null, tint = ShellTokens.faint, modifier = Modifier.size(17.dp))
    }
}

/** 隐私说明与开源许可 */
@Composable
private fun InfoSheet(page: String, onDismiss: () -> Unit) {
    val context = LocalContext.current
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = ShellTokens.sheet,
        shape = RoundedCornerShape(topStart = 26.dp, topEnd = 26.dp),
    ) {
        LightSystemBarIcons()
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).navigationBarsPadding()) {
            Text(
                if (page == "privacy") "隐私说明" else "开源许可",
                style = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.Bold, fontSize = 18.sp, color = ShellTokens.cream),
                modifier = Modifier.padding(bottom = 12.dp).semantics { heading() },
            )
            val body = TextStyle(fontSize = 13.sp, lineHeight = 22.sp, color = ShellTokens.sub)
            if (page == "privacy") {
                Text("应用无需登录，在本机离线排盘，不联网。上次本人资料可单独清除，盘面从历史中逐条删除。", style = body)
                Text("合盘前请先获得对方同意。备份文件含双方生辰且未加密，删除本机记录不会删除已导出的副本。", style = body, modifier = Modifier.padding(top = 10.dp))
                Spacer(Modifier.heightIn(min = 24.dp))
            } else {
                val licenses = remember {
                    Json.decodeFromString(
                        Licenses.serializer(),
                        context.assets.open("licenses.json").bufferedReader().use { it.readText() },
                    )
                }
                var expanded by remember { mutableStateOf("") }
                LazyColumn(Modifier.heightIn(max = 520.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    items(licenses.entries, key = { it.name }) { entry ->
                        Column(
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = 48.dp)
                                .clickable(role = Role.Button) { expanded = if (expanded == entry.name) "" else entry.name }
                                .padding(vertical = 6.dp),
                        ) {
                            Text("${entry.name} ${entry.version}", style = TextStyle(fontSize = 14.sp, color = ShellTokens.cream))
                            HintText(entry.license)
                            if (expanded == entry.name) Text(entry.text, style = body.copy(fontSize = 11.sp, lineHeight = 17.sp))
                        }
                        RowDivider()
                    }
                    items(licenses.androidLibraries) { Text("$it · Apache-2.0", style = body, modifier = Modifier.padding(vertical = 6.dp)) }
                }
            }
        }
    }
}
