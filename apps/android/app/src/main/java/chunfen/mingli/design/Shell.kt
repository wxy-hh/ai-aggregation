package chunfen.mingli.design

import androidx.compose.foundation.layout.fillMaxHeight
import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import chunfen.mingli.R
import chunfen.mingli.engine.Discipline

/** 应用名（标志旁、题句处用） */
const val APP_NAME = "问春风"

/** 每个模块的题图、大标题、副题与底栏图标 */
data class ModuleArt(
    @DrawableRes val hero: Int,
    val title: String,
    val note: String,
    @DrawableRes val tabIcon: Int,
)

fun artOf(discipline: Discipline): ModuleArt = when (discipline) {
    Discipline.BAZI -> ModuleArt(R.drawable.hero_bazi, "八字命盘", "按出生年月日时排出四柱", R.drawable.ic_tab_bazi)
    Discipline.ZIWEI -> ModuleArt(R.drawable.hero_ziwei, "紫微斗数", "从十二宫看命盘格局", R.drawable.ic_tab_ziwei)
    Discipline.QIMEN -> ModuleArt(R.drawable.hero_qimen, "奇门遁甲", "按时间和地点排出九宫局", R.drawable.ic_tab_qimen)
    Discipline.ASTROLOGY ->
        ModuleArt(R.drawable.hero_astrology, "星座寰宇", "从出生地仰望当时的星空", R.drawable.ic_tab_astrology)
    Discipline.COMPATIBILITY ->
        ModuleArt(R.drawable.hero_compat, "八字合盘", "从两人的四柱看相处之道", R.drawable.ic_tab_compat)
}

/**
 * 模块页头部：山水题图 + 左上标志 + 右上操作 + 大标题。
 *
 * 题图高度随屏高变化：八字、紫微 156–284dp；资料更长的奇门、星座、合盘只占屏高的 22%（155–218dp）。
 */
@Composable
fun ModuleHeader(
    discipline: Discipline,
    modifier: Modifier = Modifier,
    onCancelEdit: (() -> Unit)? = null,
    /** 两栏布局时题图占满整列 */
    fill: Boolean = false,
    actions: @Composable () -> Unit,
) {
    val art = artOf(discipline)
    val screenHeight = LocalConfiguration.current.screenHeightDp
    val heroHeight = when (discipline) {
        Discipline.BAZI, Discipline.ZIWEI -> (screenHeight - 587).coerceIn(156, 284)
        else -> (screenHeight * 22 / 100).coerceIn(155, 218)
    }.dp
    Box(modifier.fillMaxWidth().then(if (fill) Modifier.fillMaxHeight() else Modifier.height(heroHeight))) {
        Image(
            painter = painterResource(art.hero),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            alignment = Alignment.CenterEnd,
            modifier = Modifier.matchParentSize(),
        )
        // 左侧压暗让文字清楚，底部融进页面底色
        Box(
            Modifier
                .matchParentSize()
                .background(Brush.horizontalGradient(0f to Color(0x70091020), 0.58f to Color.Transparent)),
        )
        Box(
            Modifier
                .matchParentSize()
                .background(Brush.verticalGradient(0.85f to Color.Transparent, 1f to ShellTokens.bg)),
        )
        Row(
            Modifier.fillMaxWidth().statusBarsPadding().padding(start = 22.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (onCancelEdit != null) {
                // 修改副本时，取消占据标志的位置
                HeaderAction(text = "取消修改", icon = R.drawable.ic_back, onClick = onCancelEdit)
            } else {
                Icon(
                    painterResource(R.drawable.ic_brand),
                    contentDescription = null,
                    tint = ShellTokens.gold,
                    modifier = Modifier.size(27.dp),
                )
                Spacer(Modifier.width(7.dp))
                Text(
                    APP_NAME,
                    style = TextStyle(
                        fontFamily = SerifFamily,
                        fontWeight = FontWeight.Bold,
                        fontSize = 16.sp,
                        letterSpacing = 4.sp,
                        color = ShellTokens.gold,
                    ),
                    modifier = Modifier.testTag("brand-name"),
                )
            }
            Spacer(Modifier.weight(1f))
            actions()
        }
        Column(Modifier.align(Alignment.CenterStart).padding(start = 22.dp, top = 24.dp)) {
            Text(
                art.title,
                style = TextStyle(
                    fontFamily = SerifFamily,
                    fontWeight = FontWeight.Bold,
                    fontSize = 32.sp,
                    letterSpacing = 0.105.sp * 32,
                    color = Color(0xFFFFF1D7),
                ),
                modifier = Modifier.testTag("top-bar-title").semantics { heading() },
            )
            Text(
                art.note,
                style = TextStyle(fontSize = 13.sp, letterSpacing = 0.5.sp, color = ShellTokens.sub),
                modifier = Modifier.padding(top = 8.dp),
            )
        }
    }
}

/** 题图上的文字操作：图标 + 两字，热区 48dp */
@Composable
fun HeaderAction(
    text: String,
    @DrawableRes icon: Int,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Row(
        modifier = modifier
            .heightIn(min = 48.dp)
            .widthIn(min = 48.dp)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        Icon(painterResource(icon), contentDescription = null, tint = ShellTokens.cream, modifier = Modifier.size(19.dp))
        Spacer(Modifier.width(4.dp))
        Text(text, style = TextStyle(fontSize = 13.sp, fontWeight = FontWeight.Medium, color = ShellTokens.cream))
    }
}

/** 底部五格导航：图标 + 两字，选中项金色并在顶边画 30×2 金线 */
@Composable
fun MingliBottomBar(
    current: Discipline,
    onSelect: (Discipline) -> Unit,
    modifier: Modifier = Modifier,
) {
    val short = isShortScreen()
    Column(modifier.fillMaxWidth().background(ShellTokens.panel)) {
        Box(Modifier.fillMaxWidth().height(1.dp).background(ShellTokens.line))
        Row(Modifier.fillMaxWidth().navigationBarsPadding()) {
            Discipline.entries.forEach { discipline ->
                val selected = discipline == current
                val tint = if (selected) ShellTokens.gold else ShellTokens.faint
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = if (short) 58.dp else 66.dp)
                        .selectable(selected = selected, role = Role.Tab, onClick = { onSelect(discipline) })
                        .testTag("tab-${discipline.shortLabel}"),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Box(
                        Modifier
                            .size(width = 30.dp, height = 2.dp)
                            .background(if (selected) ShellTokens.gold else Color.Transparent),
                    )
                    Spacer(Modifier.height(if (short) 6.dp else 9.dp))
                    Icon(
                        painterResource(artOf(discipline).tabIcon),
                        contentDescription = null,
                        tint = tint,
                        modifier = Modifier.size(25.dp),
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(discipline.shortLabel, style = TextStyle(fontSize = 12.sp, color = tint))
                }
            }
        }
    }
}
