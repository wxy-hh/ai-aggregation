package chunfen.mingli

import android.graphics.Bitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import chunfen.mingli.data.FormCodec
import chunfen.mingli.data.KEY_LAST_PROFILE
import chunfen.mingli.engine.BirthProfileForm
import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * 在当前屏幕尺寸与字号下走遍各屏（US-17）：可点区域不小于 44dp、读屏读得出名字，并逐屏截图。
 *
 * 尺寸与字号由 `adaptive-verify.mjs` 用 adb 切换；`adaptiveName` 参数用来区分截图。
 */
@RunWith(AndroidJUnit4::class)
class AdaptiveTest {

    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val name = InstrumentationRegistry.getArguments().getString("adaptiveName") ?: "current"
    private val problems = mutableListOf<String>()

    private val sample = object : ExternalResource() {
        override fun before() {
            val context = instrumentation.targetContext
            AppGraph.set(null)
            val container = AppGraph.get(context)
            val city = container.birthplaceRepository.all().first { it.fullName == "北京市北京城区东城区" }
            container.database.destinyRecordQueries.deleteAll()
            container.settingsRepository.put(
                KEY_LAST_PROFILE,
                FormCodec.encode(
                    BirthProfileForm(name = "陈默", year = "1993", month = "10", day = "13", hour = "9", minute = "20", city = city),
                ),
            )
        }
    }

    private val composeRule = createAndroidComposeRule<MainActivity>()

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(sample).around(composeRule)

    private fun clickableNodes(): List<SemanticsNode> = composeRule
        .onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsActions.OnClick), useUnmergedTree = false)
        .fetchSemanticsNodes()

    private fun labelOf(node: SemanticsNode): String {
        val own = node.config.getOrNull(SemanticsProperties.ContentDescription)?.joinToString()
            ?: node.config.getOrNull(SemanticsProperties.Text)?.joinToString { it.text }
            ?: node.config.getOrNull(SemanticsProperties.EditableText)?.text
        return own?.takeIf { it.isNotBlank() } ?: node.children.map(::labelOf).filter { it.isNotBlank() }.joinToString()
    }

    private fun check(screen: String) {
        composeRule.waitForIdle()
        val density = instrumentation.targetContext.resources.displayMetrics.density
        clickableNodes().forEach { node ->
            val width = node.size.width / density
            val height = node.size.height / density
            val label = labelOf(node)
            val tag = node.config.getOrNull(SemanticsProperties.TestTag).orEmpty()
            // 滚出视口的节点不算
            if (node.boundsInRoot.isEmpty) return@forEach
            if (width < 43.5f || height < 43.5f) problems += "$screen 热区 ${width.toInt()}×${height.toInt()} 「$label」$tag"
            if (label.isBlank()) problems += "$screen 读屏读不出 ${width.toInt()}×${height.toInt()} $tag"
        }
        Thread.sleep(400)
        val dir = File(instrumentation.targetContext.getExternalFilesDir(null), "adaptive").apply { mkdirs() }
        File(dir, "$name-$screen.png").outputStream().use {
            instrumentation.uiAutomation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 90, it)
        }
    }

    private fun waitTag(tag: String) = composeRule.waitUntil(timeoutMillis = 60_000) {
        composeRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
    }

    private fun tab(label: String) {
        composeRule.onNodeWithTag("tab-$label").performClick()
        composeRule.waitForIdle()
    }

    private fun chartAndCheck(label: String, board: String, screen: String) {
        tab(label)
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag(board)
        check(screen)
        composeRule.onNodeWithTag("result-scroll").performTouchInput { swipeUp() }
        check("$screen-scrolled")
    }

    @Test
    fun 各屏热区与读屏() {
        listOf("八字", "紫微", "奇门", "星座", "合盘").forEachIndexed { index, label ->
            tab(label)
            check("form-$index")
        }
        tab("八字")
        composeRule.onNodeWithTag("pick-city-self").performScrollTo().performClick()
        waitTag("city-search")
        check("city")
        composeRule.onNodeWithContentDescription("返回").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("pick-time-self").performScrollTo().performClick()
        check("sheet-time")
        composeRule.onNodeWithContentDescription("关闭").performClick()

        chartAndCheck("八字", "bazi-pillars", "bazi")
        chartAndCheck("紫微", "ziwei-board", "ziwei")
        chartAndCheck("星座", "astro-headline", "astrology")

        tab("奇门")
        composeRule.pickQimenCity()
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("qimen-board")
        check("qimen")
        composeRule.submitCompatibility()
        waitTag("compat-pair")
        check("compat")
        composeRule.onNodeWithTag("result-scroll").performTouchInput { swipeUp() }
        check("compat-scrolled")

        composeRule.onNodeWithText("历史").performClick()
        waitTag("history-record")
        check("history")
        composeRule.onNodeWithTag("open-settings").performClick()
        waitTag("line-export")
        check("settings")

        assertTrue("\n" + problems.distinct().joinToString("\n"), problems.isEmpty())
    }
}
