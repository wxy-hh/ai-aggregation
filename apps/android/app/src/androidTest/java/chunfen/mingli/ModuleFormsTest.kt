package chunfen.mingli

import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import chunfen.mingli.data.FormCodec
import chunfen.mingli.data.KEY_LAST_PROFILE
import chunfen.mingli.engine.BirthProfileForm
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/** 奇门、星座、合盘资料页走真实引擎出盘（US-9、US-10、US-11） */
@RunWith(AndroidJUnit4::class)
class ModuleFormsTest {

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

    private fun openTab(tab: String) {
        composeRule.onNodeWithTag("tab-$tab").performClick()
        composeRule.waitForIdle()
    }

    private fun click(text: String) {
        composeRule.onNodeWithText(text).performScrollTo().performClick()
        composeRule.waitForIdle()
    }

    private fun pickBeijing(key: String) {
        composeRule.onNodeWithTag("pick-city-$key").performScrollTo().performClick()
        composeRule.waitUntil(timeoutMillis = 15_000) {
            composeRule.onAllNodesWithTag("city-北京市北京城区东城区").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("city-北京市北京城区东城区").performClick()
        composeRule.waitForIdle()
        composeRule.waitUntil(timeoutMillis = 10_000) {
            composeRule.onAllNodesWithTag("chart-button").fetchSemanticsNodes().isNotEmpty()
        }
    }

    /** 提交后等本模块的盘面出现，返回新记录的输入 */
    private fun submitAndAwaitRecord(board: String): String {
        val before = container.historyRepository.count()
        composeRule.onNodeWithTag("chart-button").performClick()
        composeRule.waitUntil(timeoutMillis = 60_000) {
            composeRule.onAllNodesWithTag(board).fetchSemanticsNodes().isNotEmpty() ||
                composeRule.onAllNodes(hasText("排盘没有成功")).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag(board).assertExists()
        assertTrue(container.historyRepository.count() == before + 1)
        return container.historyRepository.all().first().inputJson
    }

    @Test
    fun 奇门默认当前时间_所选项进记录() {
        openTab("奇门")
        composeRule.onNodeWithText("恢复当前时间").assertDoesNotExist()
        composeRule.pickTime("qimen", 8, 5)
        composeRule.onNodeWithText("恢复当前时间").assertExists()
        click("财务投资")
        click("置闰法")
        click("简要")
        pickBeijing("qimen")
        val input = submitAndAwaitRecord("qimen-board")
        assertTrue(input, "\"category\":\"wealth\"" in input && "\"juMethod\":\"zhirun\"" in input)
        assertTrue(input, "\"outputLength\":\"brief\"" in input && "08:05" in input)
    }

    @Test
    fun 星座三档都能出盘() {
        openTab("星座")
        assertTrue(submitAndAwaitRecord("astro-headline").contains("\"timePrecision\":\"accurate\""))

        composeRule.onNodeWithText("改资料").performClick()
        click("大约")
        composeRule.onNodeWithTag("chart-button").performClick()
        composeRule.onNodeWithText("请选择一个时段").assertExists()
        composeRule.onNodeWithTag("pick-slot").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("09:00–12:00").performClick()
        composeRule.waitForIdle()
        assertTrue(submitAndAwaitRecord("astro-headline").contains("\"approximateSlot\":\"09:00-12:00\""))

        composeRule.onNodeWithText("改资料").performClick()
        click("不知道")
        assertTrue(submitAndAwaitRecord("astro-headline").contains("\"timePrecision\":\"unknown\""))
    }

    @Test
    fun 合盘未勾选同意不能生成_改对方资料后撤销() {
        openTab("合盘")
        composeRule.onNodeWithTag("chart-button").assertIsNotEnabled()

        composeRule.onNodeWithTag("toggle-partner").performScrollTo().performClick()
        composeRule.pickDate("partner", 1995, 1, 16)
        composeRule.pickTime("partner", 19, 40)
        pickBeijing("partner")
        composeRule.onNodeWithTag("consent").performClick()
        composeRule.pickTime("partner", 19, 45)
        composeRule.onNodeWithTag("chart-button").assertIsNotEnabled()

        click("合作")
        click("如何决策")
        composeRule.onNodeWithTag("consent").performClick()
        val input = submitAndAwaitRecord("compat-pair")
        assertTrue(input, "\"relationType\":\"partnership\"" in input && "如何决策" in input)
    }

    @Test
    fun 从八字记录带入本人() {
        composeRule.onNodeWithTag("chart-button").performClick()
        composeRule.waitUntil(timeoutMillis = 60_000) {
            composeRule.onAllNodesWithTag("bazi-pillars").fetchSemanticsNodes().isNotEmpty()
        }
        val record = container.historyRepository.all().first()
        openTab("合盘")
        composeRule.onNodeWithTag("choose-record").performClick()
        composeRule.waitUntil(timeoutMillis = 10_000) {
            composeRule.onAllNodesWithTag("record-${record.id}").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("record-${record.id}").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("toggle-partner").performScrollTo().performClick()

        composeRule.pickDate("partner", 1995, 1, 16)
        composeRule.pickTime("partner", 19, 40)
        pickBeijing("partner")
        composeRule.onNodeWithTag("consent").performClick()
        val input = submitAndAwaitRecord("compat-pair")
        assertTrue(input, "\"sourceBaziHistoryId\":\"${record.id}\"" in input)
    }
}
