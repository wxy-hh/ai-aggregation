package chunfen.mingli.feature

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.graphicsLayer
import chunfen.mingli.engine.Discipline
import kotlin.math.hypot

/*
 * 起盘揭示动效：每个模块一个主要动效。
 *
 * 印章整体从小到大并转正；图标各做各的动作——
 * 四柱水平展开、紫微描线、九宫从中心径向显现、星环转入、双环收拢。
 */

/** 整段时长（毫秒），与印章动画一致 */
const val REVEAL_DURATION_MS = 700

val RevealEasing = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)

/** 图标动作时长，略短于印章 */
private val ICON_DURATION_MS = mapOf(
    Discipline.BAZI to 560,
    Discipline.ZIWEI to 650,
    Discipline.QIMEN to 650,
    Discipline.ASTROLOGY to 670,
    Discipline.COMPATIBILITY to 640,
)

/** 印章入场时的起始角度 */
fun sealTurn(discipline: Discipline): Float = when (discipline) {
    Discipline.BAZI -> 0f
    Discipline.ZIWEI -> 45f
    Discipline.QIMEN -> -45f
    Discipline.ASTROLOGY -> 110f
    Discipline.COMPATIBILITY -> 20f
}

/** 某一时刻印章与图标各自的进度（0–1，已套缓动） */
data class RevealFrame(val seal: Float, val icon: Float)

/** [time] 是整段时长上的线性进度 */
fun revealFrame(discipline: Discipline, time: Float): RevealFrame {
    val iconTime = (time * REVEAL_DURATION_MS / ICON_DURATION_MS.getValue(discipline)).coerceIn(0f, 1f)
    return RevealFrame(RevealEasing.transform(time.coerceIn(0f, 1f)), RevealEasing.transform(iconTime))
}

/** 印章：缩放、淡入并从起始角度转正 */
fun Modifier.revealSeal(discipline: Discipline, time: () -> Float): Modifier = graphicsLayer {
    val progress = revealFrame(discipline, time()).seal
    alpha = 0.28f + 0.72f * progress
    scaleX = 0.62f + 0.38f * progress
    scaleY = 0.62f + 0.38f * progress
    rotationZ = sealTurn(discipline) * (1 - progress)
}

/** 图标：按模块做各自的动作 */
fun Modifier.revealIcon(discipline: Discipline, time: () -> Float): Modifier = when (discipline) {
    // 四柱自左向右展开
    Discipline.BAZI -> drawWithContent {
        val progress = revealFrame(discipline, time()).icon
        clipRect(right = size.width * progress) { this@drawWithContent.drawContent() }
    }
    // 宫格线沿对角方向逐步描出
    Discipline.ZIWEI -> drawWithContent {
        val progress = revealFrame(discipline, time()).icon
        val reach = (size.width + size.height) * progress
        val path = Path().apply {
            moveTo(0f, 0f)
            lineTo(reach, 0f)
            lineTo(0f, reach)
            close()
        }
        clipPath(path) { this@drawWithContent.drawContent() }
    }
    // 九宫从中心径向显现
    Discipline.QIMEN -> drawWithContent {
        val progress = revealFrame(discipline, time()).icon
        val radius = hypot(size.width, size.height) / 2 * progress
        val path = Path().apply { addOval(Rect(Offset(size.width / 2, size.height / 2), radius)) }
        clipPath(path) { this@drawWithContent.drawContent() }
    }
    // 星环转入
    Discipline.ASTROLOGY -> graphicsLayer { rotationZ = -65f * (1 - revealFrame(discipline, time()).icon) }
    // 双环收拢
    Discipline.COMPATIBILITY -> graphicsLayer {
        val progress = revealFrame(discipline, time()).icon
        scaleX = 1.55f - 0.55f * progress
        scaleY = 0.85f + 0.15f * progress
    }.clipToBounds()
}
