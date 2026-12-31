package chunfen.mingli

import android.graphics.Bitmap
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
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * 按定稿状态逐屏截图，供人工对照。
 *
 * 图存在应用外部目录的 `shots/`，由验收脚本拉回来。样例与定稿一致：
 * 陈默，1993-10-13 09:20，乌鲁木齐天山区。
 */
@RunWith(AndroidJUnit4::class)
class ScreenshotTest {

    private val instrumentation = InstrumentationRegistry.getInstrumentation()

    private val sample = object : ExternalResource() {
        override fun before() {
            val context = instrumentation.targetContext
            AppGraph.set(null)
            val container = AppGraph.get(context)
            val city = container.birthplaceRepository.all().first { it.fullName.endsWith("乌鲁木齐市天山区") }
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

    private fun shot(name: String) {
        composeRule.waitForIdle()
        Thread.sleep(600)
        val dir = File(instrumentation.targetContext.getExternalFilesDir(null), "shots").apply { mkdirs() }
        File(dir, "$name.png").outputStream().use {
            instrumentation.uiAutomation.takeScreenshot().compress(Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    private fun waitTag(tag: String) {
        composeRule.waitUntil(timeoutMillis = 60_000) {
            composeRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun close() {
        composeRule.onNodeWithContentDescription("关闭").performClick()
        composeRule.waitForIdle()
    }

    private fun scrollResult() {
        composeRule.onNodeWithTag("result-scroll").performTouchInput { swipeUp(startY = bottom * 0.9f, endY = top + bottom * 0.1f) }
    }

    @Test
    fun 八字流程逐屏() {
        composeRule.waitUntil(timeoutMillis = 10_000) {
            composeRule.onAllNodesWithTag("city-label-pick-city-self", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
        shot("bazi-01-form")

        composeRule.onNodeWithTag("pick-city-self").performScrollTo().performClick()
        waitTag("city-search")
        shot("bazi-02-city")
        composeRule.onNodeWithContentDescription("返回").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("pick-date-self").performScrollTo().performClick()
        shot("bazi-03-date")
        composeRule.onNodeWithText("农历").performClick()
        shot("bazi-04-lunar")
        close()
        composeRule.onNodeWithTag("pick-time-self").performScrollTo().performClick()
        shot("bazi-05-time")
        close()

        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("bazi-pillars")
        shot("bazi-06-result")
        scrollResult()
        shot("bazi-07-result")
        scrollResult()
        shot("bazi-08-result")
        scrollResult()
        shot("bazi-09-result")

        composeRule.onNodeWithTag("pillar-日柱").performScrollTo().performClick()
        shot("bazi-10-pillar")
        close()

        composeRule.onNodeWithText("历史").performClick()
        composeRule.waitForIdle()
        shot("bazi-11-history")
        composeRule.onAllNodesWithTag("history-record")[0].performClick()
        waitTag("bazi-pillars")
        shot("bazi-12-readonly")
    }

    @Test
    fun 其他资料页逐屏() {
        composeRule.onNodeWithTag("tab-紫微").performClick()
        shot("ziwei-01-form")
        composeRule.onNodeWithTag("tab-奇门").performClick()
        shot("qimen-01-form")
        composeRule.onNodeWithTag("tab-星座").performClick()
        shot("astrology-01-form")
        composeRule.onNodeWithText("大约").performScrollTo().performClick()
        shot("astrology-02-approximate")
        composeRule.onNodeWithTag("pick-slot").performScrollTo().performClick()
        shot("astrology-03-slot")
        composeRule.onNodeWithText("09:00–12:00").performClick()
        composeRule.onNodeWithTag("tab-合盘").performClick()
        shot("compat-01-form")
        composeRule.onNodeWithTag("consent").performClick()
        composeRule.onNodeWithTag("chart-button").performClick()
        shot("compat-02-errors")
    }

    @Test
    fun 紫微结果逐屏() {
        composeRule.onNodeWithTag("tab-紫微").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("ziwei-board")
        shot("ziwei-02-result")
        scrollResult()
        shot("ziwei-03-result")
        scrollResult()
        shot("ziwei-04-result")
        composeRule.onNodeWithTag("palace-命宫").performScrollTo().performClick()
        shot("ziwei-05-palace")
    }

    /** 身因同宫、星曜最密的盘（定稿的 dense 样例） */
    @Test
    fun 紫微密集命盘() {
        composeRule.onNodeWithTag("tab-紫微").performClick()
        composeRule.waitForIdle()
        composeRule.pickDate("self", 1993, 10, 21)
        composeRule.pickTime("self", 1, 20)
        composeRule.onNodeWithTag("pick-city-self").performScrollTo().performClick()
        waitTag("city-search")
        composeRule.onNodeWithTag("city-北京市北京城区东城区").performClick()
        composeRule.waitForIdle()
        waitTag("chart-button")
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("ziwei-board")
        shot("ziwei-06-dense")
    }

    @Test
    fun 合盘结果逐屏() {
        composeRule.submitCompatibility()
        waitTag("compat-pair")
        shot("compat-03-result")
        scrollResult()
        shot("compat-04-result")
        scrollResult()
        shot("compat-05-result")
        composeRule.onNodeWithTag("relation-partnership").performClick()
        shot("compat-06-partnership")
    }

    @Test
    fun 奇门结果逐屏() {
        composeRule.onNodeWithTag("tab-奇门").performClick()
        composeRule.waitForIdle()
        composeRule.pickQimenCity()
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("qimen-board")
        shot("qimen-02-result")
        scrollResult()
        shot("qimen-03-result")
        composeRule.onNodeWithTag("cell-9").performScrollTo().performClick()
        shot("qimen-04-palace")
    }

    @Test
    fun 星座结果逐屏() {
        composeRule.onNodeWithTag("tab-星座").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("astro-headline")
        shot("astrology-04-result")
        scrollResult()
        shot("astrology-05-result")
        composeRule.onNodeWithTag("planet-sun").performScrollTo().performClick()
        shot("astrology-06-planet")
        close()
        composeRule.onNodeWithText("改资料").performClick()
        composeRule.onNodeWithText("不知道").performScrollTo().performClick()
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("astro-headline")
        shot("astrology-07-unknown")
    }

    @Test
    fun 档案与设置逐屏() {
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("bazi-pillars")
        composeRule.onNodeWithTag("tab-紫微").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("ziwei-board")
        composeRule.onNodeWithText("历史").performClick()
        waitTag("history-record")
        shot("archive-01-list")
        composeRule.onAllNodesWithTag("delete-record")[0].performClick()
        shot("archive-02-delete")
        composeRule.onNodeWithText("取消").performClick()
        composeRule.onNodeWithTag("open-settings").performClick()
        waitTag("line-export")
        shot("archive-03-settings")
        composeRule.onNodeWithTag("line-license").performScrollTo().performClick()
        shot("archive-04-license")
    }
}
