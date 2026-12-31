package chunfen.mingli.showcase

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import chunfen.mingli.design.MingliBottomBar
import chunfen.mingli.design.ArtifactFrame
import chunfen.mingli.design.BottomFade
import chunfen.mingli.design.Capsule
import chunfen.mingli.design.DiamondHeading
import chunfen.mingli.design.GradeBadge
import chunfen.mingli.design.MingliTheme
import chunfen.mingli.design.MingliTokens
import chunfen.mingli.design.MingliTopBar
import chunfen.mingli.design.MingliType
import chunfen.mingli.design.TextAction
import chunfen.mingli.engine.Discipline

/**
 * 组件陈列页（只在调试包里有）：把样稿里用到的通用件按令牌表渲染一遍。
 *
 * 工单 08 的「主题与样稿一致」靠它验收 —— 360dp 下与样稿截图并排看。
 */
class ShowcaseActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MingliTheme {
                ShowcaseScreen(onBack = { finish() })
            }
        }
    }
}

@Composable
fun ShowcaseScreen(onBack: () -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState()),
    ) {
        MingliTopBar(
            title = "组件陈列",
            actions = { TextAction(text = "返回", onClick = onBack) },
        )

        Column(modifier = Modifier.padding(horizontal = 12.dp)) {
            DiamondHeading(text = "文字层级")
            Column(Modifier.padding(top = 10.dp)) {
                Text("页面标题", style = MingliType.pageTitle)
                Text("定调金句", style = MingliType.goldLine, modifier = Modifier.padding(top = 6.dp))
                Text("卡片标题", style = MingliType.cardTitle, modifier = Modifier.padding(top = 10.dp))
                Text("正文十二点五，行高一点七。中文排版靠它撑住层级。", style = MingliType.body, modifier = Modifier.padding(top = 6.dp))
                Text("副注与分组键", style = MingliType.note, modifier = Modifier.padding(top = 6.dp))
            }

            DiamondHeading(text = "器物框", modifier = Modifier.padding(top = 16.dp))
            ArtifactFrame(Modifier.fillMaxWidth().padding(top = 10.dp)) {
                Column {
                    Text("卡片里的正文", style = MingliType.body, color = MingliTokens.t1)
                    Text("器物框只给器物用，解读内容不用卡片。", style = MingliType.note, modifier = Modifier.padding(top = 6.dp))
                }
            }

            DiamondHeading(text = "胶囊与徽章", modifier = Modifier.padding(top = 16.dp))
            Row(
                Modifier.fillMaxWidth().padding(top = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Capsule("公历")
                Capsule("农历", color = MingliTokens.goldText)
                Capsule("上海", color = MingliTokens.t3)
            }
            Row(
                Modifier.fillMaxWidth().padding(top = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                GradeBadge("强", MingliTokens.lu)
                GradeBadge("良", MingliTokens.lvGood)
                GradeBadge("平", MingliTokens.ke)
                GradeBadge("需留意", MingliTokens.quan)
                GradeBadge("弱", MingliTokens.ji)
            }

            DiamondHeading(text = "十四主星", modifier = Modifier.padding(top = 16.dp))
            MingliTokens.starColors.entries.chunked(3).forEach { row ->
                Row(
                    Modifier.fillMaxWidth().padding(top = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    row.forEach { (name, color) ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(
                                Modifier
                                    .size(10.dp)
                                    .background(color, androidx.compose.foundation.shape.CircleShape),
                            )
                            Text(
                                text = name,
                                style = MingliType.label.copy(color = color),
                                modifier = Modifier.padding(start = 4.dp),
                            )
                        }
                    }
                }
            }

            DiamondHeading(text = "庙旺落陷", modifier = Modifier.padding(top = 16.dp))
            Row(
                Modifier.fillMaxWidth().padding(top = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                MingliTokens.briColors.forEach { (name, color) ->
                    GradeBadge(name, color)
                }
            }

            DiamondHeading(text = "五行", modifier = Modifier.padding(top = 16.dp))
            Row(
                Modifier.fillMaxWidth().padding(top = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                listOf(
                    "金" to MingliTokens.elMetal,
                    "木" to MingliTokens.elWood,
                    "水" to MingliTokens.elWater,
                    "火" to MingliTokens.elFire,
                    "土" to MingliTokens.elEarth,
                ).forEach { (name, color) ->
                    Text(name, style = MingliType.value.copy(color = color))
                }
            }

            DiamondHeading(text = "底部导航与渐隐", modifier = Modifier.padding(top = 16.dp))
            MingliBottomBar(current = Discipline.BAZI, onSelect = {}, modifier = Modifier.padding(top = 10.dp))
            BottomFade()
        }
    }
}
