package chunfen.mingli

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import chunfen.mingli.data.FormCodec
import chunfen.mingli.data.KEY_LAST_PROFILE
import chunfen.mingli.engine.BirthProfileForm
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/** 各模块结果页：出盘、点开详情、历史只读回看（US-8 起） */
@RunWith(AndroidJUnit4::class)
class ResultFlowTest {

    private lateinit var container: AppContainer

    private val sample = object : ExternalResource() {
        override fun before() {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            AppGraph.set(null)
            container = AppGraph.get(context)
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

    private fun waitTag(tag: String) {
        composeRule.waitUntil(timeoutMillis = 60_000) {
            composeRule.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun chart(tab: String, board: String) {
        composeRule.onNodeWithTag("tab-$tab").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag(board)
    }

    private fun reopenFromHistory(board: String, title: String) {
        composeRule.onNodeWithText("历史").performClick()
        composeRule.waitForIdle()
        composeRule.waitUntil(timeoutMillis = 15_000) {
            composeRule.onAllNodesWithTag("history-record").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onAllNodesWithTag("history-record")[0].performClick()
        waitTag(board)
        composeRule.onNodeWithTag("top-bar-title", useUnmergedTree = true).assertTextEquals(title)
        composeRule.onNodeWithText("改资料").assertDoesNotExist()
    }

    @Test
    fun 紫微点宫看详情和词条_历史只读回看() {
        chart("紫微", "ziwei-board")
        val before = container.historyRepository.count()

        composeRule.onNodeWithTag("palace-命宫").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("三方四正").assertExists()
        composeRule.onNodeWithContentDescription("关闭").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("点任一宫看全部星曜 · 中宫连线 = 命宫的三方").assertExists()

        composeRule.onNodeWithTag("ziwei-core").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("中宫 · ", substring = true).assertExists()
        composeRule.onNodeWithContentDescription("关闭").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithText("命中格局").performScrollTo()
        reopenFromHistory("ziwei-board", "紫微记录 · 只读")
        assertEquals(before, container.historyRepository.count())
    }

    @Test
    fun 合盘先对照再评分_切视角不新增历史() {
        composeRule.submitCompatibility()
        waitTag("compat-pair")
        val before = container.historyRepository.count()

        composeRule.onNodeWithTag("compat-hero-title").performScrollTo()
        composeRule.onNodeWithTag("score-ring").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("命盘底分 68：", substring = true).assertExists()
        composeRule.onNodeWithContentDescription("关闭").performClick()
        composeRule.waitForIdle()

        for (key in listOf("marriage", "friendship", "partnership", "romance")) {
            composeRule.onNodeWithTag("relation-$key").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("score-ring").assertExists()
        }
        assertEquals(before, container.historyRepository.count())
        reopenFromHistory("compat-pair", "合盘记录 · 只读")
    }

    @Test
    fun 奇门九宫都能点开_历史只读回看() {
        composeRule.onNodeWithTag("tab-奇门").performClick()
        composeRule.waitForIdle()
        composeRule.pickQimenCity()
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("qimen-board")
        for (luoshu in listOf(4, 9, 2, 3, 5, 7, 8, 1, 6)) {
            composeRule.onNodeWithTag("cell-$luoshu").performScrollTo().performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithText("宫位信息").assertExists()
            composeRule.onNodeWithContentDescription("关闭").performClick()
            composeRule.waitForIdle()
        }
        composeRule.onNodeWithText("历史").performClick()
        composeRule.waitForIdle()
        composeRule.waitUntil(timeoutMillis = 15_000) {
            composeRule.onAllNodesWithTag("history-record").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onAllNodesWithTag("history-record")[0].performClick()
        waitTag("qimen-board")
        composeRule.onNodeWithTag("top-bar-title", useUnmergedTree = true).assertTextEquals("奇门记录 · 只读")
        composeRule.onNodeWithText("改时间").assertDoesNotExist()
    }

    @Test
    fun 星座准确档有星盘_不知道档不画盘() {
        composeRule.onNodeWithTag("tab-星座").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("astro-headline")
        composeRule.onNodeWithTag("astro-wheel").assertExists()
        composeRule.onNodeWithTag("planet-sun").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("相关相位").assertExists()
        composeRule.onNodeWithContentDescription("关闭").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithText("改资料").performClick()
        composeRule.onNodeWithText("不知道").performScrollTo().performClick()
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("astro-headline")
        composeRule.onNodeWithTag("astro-wheel").assertDoesNotExist()
        composeRule.onNodeWithText("时刻不确定，省略宫位与不稳定落点。").assertExists()
        composeRule.onNodeWithTag("big-ascendant").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("时刻不够精确，不能确定这项落点。请核对出生时刻后再排盘。").assertExists()
        composeRule.onNodeWithContentDescription("关闭").performClick()
        composeRule.waitForIdle()
        reopenFromHistory("astro-headline", "星座记录 · 只读")
    }

    @Test
    fun 合盘改资料后取消_回到原视角与阅读位置_新盘从顶部开始() {
        composeRule.submitCompatibility()
        waitTag("compat-pair")
        composeRule.onNodeWithTag("relation-partnership").performClick()
        composeRule.onNodeWithTag("result-scroll").performTouchInput { swipeUp() }
        composeRule.onNodeWithTag("result-scroll").performTouchInput { swipeUp() }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("compat-pair").assertDoesNotExist()

        composeRule.onNodeWithText("改资料").performClick()
        composeRule.onNodeWithText("取消修改").performClick()
        composeRule.waitForIdle()
        // 仍停在读到的地方，关系视角也还是刚才选的
        composeRule.onNodeWithTag("compat-pair").assertDoesNotExist()
        composeRule.onNodeWithTag("relation-partnership").assertIsSelected()

        composeRule.onNodeWithText("改资料").performClick()
        composeRule.onNodeWithTag("consent").performClick()
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("compat-pair")
        composeRule.onNodeWithTag("compat-pair").assertIsDisplayed()
    }

    @Test
    fun 改资料后取消_展开过的解读仍展开() {
        composeRule.onNodeWithTag("chart-button").performClick()
        waitTag("bazi-pillars")
        composeRule.onNodeWithText("旺衰与格局").performScrollTo().performClick()
        composeRule.onNodeWithText("日主得令、得地、得势").assertExists()
        composeRule.onNodeWithText("改资料").performClick()
        composeRule.onNodeWithText("取消修改").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("日主得令、得地、得势").assertExists()
    }
}
