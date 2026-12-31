package chunfen.mingli.feature

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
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
import chunfen.mingli.design.SecondaryButton
import chunfen.mingli.design.SerifFamily
import chunfen.mingli.design.ShellTokens
import chunfen.mingli.design.artOf
import chunfen.mingli.engine.Discipline

/**
 * 起盘过程：盖住整个应用，可跳过动画或取消计算。
 *
 * 跳过、省电档或系统减弱动画时直接给静态画面。应用切到后台时帧时钟暂停，动画随之停住。
 */
@Composable
fun WaitingScreen(computing: Computing, onSkip: () -> Unit, onCancel: () -> Unit) {
    val art = artOf(computing.discipline)
    val progress = remember { Animatable(0f) }
    LaunchedEffect(computing.skipped) {
        if (computing.skipped) {
            progress.snapTo(1f)
        } else {
            // 线性推进时间，缓动在各元素里按自己的时长套用
            progress.animateTo(1f, tween(REVEAL_DURATION_MS, easing = LinearEasing))
        }
    }
    Box(
        Modifier
            .fillMaxSize()
            .background(ShellTokens.bg)
            // 挡住下面页面的点击
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {}
            .testTag("waiting"),
    ) {
        Image(
            painter = painterResource(art.hero),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            alignment = Alignment.CenterEnd,
            modifier = Modifier.fillMaxSize(),
        )
        Box(
            Modifier
                .fillMaxSize()
                .background(Brush.verticalGradient(0f to Color(0x59090F1D), 0.55f to ShellTokens.bg)),
        )
        Column(
            Modifier.fillMaxSize().padding(horizontal = 32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            val shape = RoundedCornerShape(23.dp)
            Box(
                Modifier
                    .size(96.dp)
                    .revealSeal(computing.discipline) { progress.value }
                    .clip(shape)
                    .background(ShellTokens.panel)
                    .border(1.dp, ShellTokens.honey, shape),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painterResource(art.tabIcon),
                    null,
                    tint = ShellTokens.gold,
                    modifier = Modifier.size(48.dp).revealIcon(computing.discipline) { progress.value },
                )
            }
            Text(
                if (computing.skipped) "正在计算" else art.title,
                style = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.Bold, fontSize = 30.sp, letterSpacing = 3.sp, color = ShellTokens.cream),
                modifier = Modifier.padding(top = 24.dp).semantics { heading() },
            )
            Text(
                if (computing.skipped) "仍在本机排盘，请稍候。" else "正在本机排盘…",
                style = TextStyle(fontSize = 14.sp, color = ShellTokens.sub),
                modifier = Modifier.padding(top = 14.dp, bottom = 24.dp),
            )
            if (!computing.skipped) SecondaryButton("跳过动画", onSkip, Modifier.width(200.dp))
            Box(
                Modifier.padding(top = 6.dp).heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onCancel)
                    .padding(horizontal = 16.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text("取消计算", style = TextStyle(fontSize = 14.sp, color = ShellTokens.gold))
            }
        }
    }
}

/** 本机缺排盘组件：说明原因，历史照常可看 */
@Composable
fun UnsupportedScreen(discipline: Discipline, allModules: Boolean, onOpenHistory: () -> Unit) {
    Column(
        Modifier.fillMaxSize().padding(horizontal = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(painterResource(R.drawable.ic_info), null, tint = ShellTokens.honey, modifier = Modifier.size(38.dp))
        Text(
            if (allModules) "本机暂不支持排盘" else "本机暂不支持星盘",
            style = TextStyle(fontFamily = SerifFamily, fontWeight = FontWeight.Bold, fontSize = 20.sp, color = ShellTokens.cream),
            modifier = Modifier.padding(top = 16.dp).testTag("top-bar-title").semantics { heading() },
        )
        Text(
            (if (allModules) "当前系统缺少本地排盘所需的组件，请更新 Android System WebView 后再试。" else "星历组件无法运行，其他四项仍可正常使用。") +
                "已保存的记录仍可查看。",
            style = TextStyle(fontSize = 14.sp, lineHeight = 24.sp, color = ShellTokens.sub),
            modifier = Modifier.padding(top = 10.dp, bottom = 22.dp),
        )
        SecondaryButton("查看历史", onOpenHistory, Modifier.width(200.dp))
    }
}
