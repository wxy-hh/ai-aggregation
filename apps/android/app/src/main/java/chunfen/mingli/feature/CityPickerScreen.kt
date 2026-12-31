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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import chunfen.mingli.AppContainer
import chunfen.mingli.data.Birthplace
import chunfen.mingli.design.MingliTokens
import chunfen.mingli.design.MingliTopBar
import chunfen.mingli.design.MingliType
import chunfen.mingli.design.TextAction
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * 出生城市选择：搜索 + 候选。
 *
 * 输入中文名、全名或拼音都能出候选（与 Web 端同一套四级匹配）。
 * 星座用 `all`（含海外），其余模块用 `china`。
 */
@Composable
fun CityPickerScreen(
    container: AppContainer,
    scope: String,
    onPick: (Birthplace) -> Unit,
    onBack: () -> Unit,
) {
    var query by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<Birthplace>>(emptyList()) }

    LaunchedEffect(query, scope) {
        results = withContext(Dispatchers.IO) {
            if (query.isBlank()) {
                container.birthplaceRepository.popular()
            } else {
                container.birthplaceRepository.search(query, scope)
            }
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        MingliTopBar(
            title = "选择出生城市",
            actions = { TextAction(text = "返回", onClick = onBack) },
        )
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            label = { Text("城市名或拼音") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp).testTag("city-search"),
        )
        Text(
            text = if (results.isEmpty()) "没有匹配的城市" else "${results.size} 个候选",
            style = MingliType.note,
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
        )
        LazyColumn(modifier = Modifier.fillMaxWidth()) {
            // 城市库里有同名不同经纬的条目（甘肃张掖肃南皇城镇），key 必须带经纬才唯一
            items(results, key = { "${it.lat},${it.lon}" }) { place ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { onPick(place) }
                        .testTag("city-${place.fullName}")
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(place.fullName, style = MingliType.body, color = MingliTokens.t1)
                    if (place.overseas) {
                        Text("海外", style = MingliType.note, color = MingliTokens.t3)
                    }
                }
            }
        }
    }
}
