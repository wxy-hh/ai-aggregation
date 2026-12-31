package chunfen.mingli.feature

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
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
import androidx.compose.ui.graphics.SolidColor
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
import chunfen.mingli.data.Birthplace
import chunfen.mingli.data.BirthplaceSearch
import chunfen.mingli.design.HintText
import chunfen.mingli.design.SerifFamily
import chunfen.mingli.design.ShellPaints
import chunfen.mingli.design.ShellTokens
import chunfen.mingli.engine.Discipline
import java.util.Locale
import kotlin.math.abs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** 搜索结果最多展示的条数 */
private const val SHOWN_LIMIT = 100

/**
 * 出生城市选择：常用地点 + 搜索。
 *
 * 匹配规则与 Web 端一致（中文名、全名、拼音别名）。星座含海外；八字、紫微可以「不填」。
 */
@Composable
fun CityPickerScreen(
    container: AppContainer,
    discipline: Discipline,
    onPick: (Birthplace?) -> Unit,
    onBack: () -> Unit,
) {
    val scope = if (discipline == Discipline.ASTROLOGY) BirthplaceSearch.SCOPE_ALL else BirthplaceSearch.SCOPE_CHINA
    val clearable = discipline == Discipline.BAZI || discipline == Discipline.ZIWEI
    var query by rememberSaveable { mutableStateOf("") }
    var results by remember { mutableStateOf<List<Birthplace>?>(null) }

    LaunchedEffect(query, scope) {
        results = withContext(Dispatchers.IO) {
            val places = container.birthplaceRepository.all()
            if (query.isBlank()) {
                BirthplaceSearch.common(places, scope)
            } else {
                BirthplaceSearch.search(places, query, scope, limit = Int.MAX_VALUE)
            }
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
                if (discipline == Discipline.QIMEN) "起局地点" else "出生地",
                style = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.Bold, fontSize = 20.sp, color = ShellTokens.cream),
                modifier = Modifier.weight(1f).padding(start = 6.dp).testTag("top-bar-title").semantics { heading() },
            )
            if (clearable) {
                Box(
                    Modifier.heightIn(min = 48.dp).clickable(role = Role.Button) { onPick(null) }.padding(horizontal = 12.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("不填", style = TextStyle(fontSize = 14.sp, color = ShellTokens.gold))
                }
            }
        }
        Row(
            Modifier
                .fillMaxWidth()
                .padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 12.dp)
                .clip(RoundedCornerShape(12.dp))
                .background(ShellTokens.panel)
                .padding(start = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(painterResource(R.drawable.ic_search), null, tint = ShellTokens.faint, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(10.dp))
            BasicTextField(
                value = query,
                onValueChange = { query = it },
                singleLine = true,
                textStyle = TextStyle(fontSize = 16.sp, color = ShellTokens.cream),
                cursorBrush = SolidColor(ShellTokens.gold),
                decorationBox = { field ->
                    Box(Modifier.fillMaxWidth().heightIn(min = 52.dp), contentAlignment = Alignment.CenterStart) {
                        if (query.isEmpty()) Text("搜索城市、区县或拼音", style = TextStyle(fontSize = 16.sp, color = ShellTokens.faint))
                        field()
                    }
                },
                modifier = Modifier.weight(1f).testTag("city-search").semantics { contentDescription = "搜索地点" },
            )
            if (query.isNotEmpty()) {
                Box(
                    Modifier.size(48.dp).clickable(role = Role.Button) { query = "" }.semantics { contentDescription = "清空" },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(R.drawable.ic_close), null, tint = ShellTokens.faint, modifier = Modifier.size(18.dp))
                }
            }
        }

        val list = results ?: return@Column
        LazyColumn(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
            item {
                HintText(
                    if (scope == BirthplaceSearch.SCOPE_ALL) "支持境内外城市，按当地时间换算。" else "支持中国大陆及港澳台地区，请选到区县。",
                )
            }
            if (list.isEmpty()) {
                item {
                    Column(Modifier.fillMaxWidth().padding(top = 48.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Icon(painterResource(R.drawable.ic_search), null, tint = ShellTokens.honey, modifier = Modifier.size(38.dp))
                        Text(
                            "没找到这个地点",
                            style = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.Bold, fontSize = 18.sp, color = ShellTokens.cream),
                            modifier = Modifier.padding(top = 14.dp),
                        )
                        HintText("请试试城市全称、区县名或拼音。", Modifier.padding(top = 6.dp))
                    }
                }
            } else {
                item {
                    Text(
                        if (query.isBlank()) "常用地点" else "匹配到 ${list.size} 个地点",
                        style = TextStyle(fontSize = 13.sp, color = ShellTokens.faint),
                        modifier = Modifier.padding(top = 16.dp, bottom = 8.dp),
                    )
                }
                val shown = list.take(SHOWN_LIMIT)
                // 城市库里有同名不同经纬的条目，key 要带经纬度
                itemsIndexed(shown, key = { _, it -> "${it.lat},${it.lon}" }) { index, place ->
                    PlaceRow(place, first = index == 0, last = index == shown.lastIndex) { onPick(place) }
                }
                if (list.size > SHOWN_LIMIT) {
                    item { HintText("请补充区县名以缩小范围。", Modifier.padding(top = 9.dp)) }
                }
                item { Spacer(Modifier.height(32.dp)) }
            }
        }
    }
}

/** 列表里的一行：首尾圆角拼成一整块表面 */
@Composable
private fun PlaceRow(place: Birthplace, first: Boolean, last: Boolean, onClick: () -> Unit) {
    val top = if (first) 17.dp else 0.dp
    val bottom = if (last) 17.dp else 0.dp
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(topStart = top, topEnd = top, bottomStart = bottom, bottomEnd = bottom))
            .background(ShellPaints.surfaceEnd),
    ) {
        if (!first) Box(Modifier.fillMaxWidth().height(1.dp).background(ShellTokens.line))
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .clickable(role = Role.Button, onClick = onClick)
                .testTag("city-${place.fullName}")
                .padding(horizontal = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(place.fullName, style = TextStyle(fontSize = 15.sp, color = ShellTokens.cream), modifier = Modifier.weight(1f))
            Text(
                (if (place.lon < 0) "西经" else "东经") + String.format(Locale.ROOT, "%.2f°", abs(place.lon)),
                style = TextStyle(fontSize = 13.sp, color = ShellTokens.faint),
                modifier = Modifier.padding(start = 10.dp),
            )
        }
    }
}
