package chunfen.mingli

import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import chunfen.mingli.data.ArchiveStore
import chunfen.mingli.data.FormCodec
import chunfen.mingli.data.KEY_LAST_PROFILE
import chunfen.mingli.data.SqlArchiveStore
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.ChartEnvelope
import chunfen.mingli.engine.ChartOutcome
import chunfen.mingli.engine.DestinyEngine
import chunfen.mingli.engine.Discipline
import kotlinx.coroutines.awaitCancellation
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/** 等待、取消、超时、保存失败与改资料（US-6、US-12） */
@RunWith(AndroidJUnit4::class)
class ComputeFlowTest {

    /** 默认立即出结果；`hang` 时永远不返回 */
    private class FakeEngine : DestinyEngine {
        @Volatile var hang = false

        override suspend fun chart(discipline: Discipline, inputJson: String, referenceEpochMs: Long): ChartOutcome {
            if (hang) awaitCancellation()
            return ChartOutcome.Ok(ChartEnvelope(discipline.id, "test-engine", 1, 3, "{}"))
        }
    }

    private val engine = FakeEngine()

    @Volatile private var failNextSave = false

    private lateinit var container: AppContainer

    /** 界面起来之前换掉容器，并预置一份完整的本人资料 */
    private val fakes = object : ExternalResource() {
        override fun before() {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            AppGraph.set(null)
            val real = SqlArchiveStore(AppGraph.get(context).database)
            val store = ArchiveStore { archive, lastProfile ->
                if (failNextSave) {
                    failNextSave = false
                    error("模拟磁盘已满")
                }
                real.save(archive, lastProfile)
            }
            container = AppContainer(context, engine, store, chartTimeoutMs = 4_000)
            container.settingsRepository.put(
                KEY_LAST_PROFILE,
                FormCodec.encode(BirthProfileForm(name = "陈默", year = "1993", month = "10", day = "13", hour = "9", minute = "20")),
            )
            AppGraph.set(container)
        }

        override fun after() {
            AppGraph.set(null)
        }
    }

    private val composeRule = createAndroidComposeRule<MainActivity>()

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(fakes).around(composeRule)

    private fun waitForText(text: String) {
        composeRule.waitUntil(timeoutMillis = 15_000) {
            composeRule.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun submit() {
        waitForText("1993年10月13日")
        composeRule.onNodeWithTag("chart-button").performClick()
    }

    @Test
    fun 取消计算后回到填写页且不留记录() {
        engine.hang = true
        val before = container.historyRepository.count()
        submit()
        composeRule.onNodeWithText("取消计算").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart-button").assertExists()
        assertEquals(before, container.historyRepository.count())

        // 取消之后下一次计算照常进行
        engine.hang = false
        composeRule.onNodeWithTag("chart-button").performClick()
        waitForText("旧版记录")
    }

    @Test
    fun 超时给出说明和重试() {
        engine.hang = true
        submit()
        waitForText("计算超时")
        composeRule.onNodeWithText("返回修改").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart-button").assertExists()
    }

    @Test
    fun 保存失败可用同一份结果重试() {
        failNextSave = true
        val before = container.historyRepository.count()
        submit()
        waitForText("结果尚未保存")
        assertEquals(before, container.historyRepository.count())
        composeRule.onNodeWithText("重试保存").performClick()
        composeRule.waitUntil(timeoutMillis = 15_000) { container.historyRepository.count() == before + 1 }
        composeRule.onAllNodes(hasText("结果尚未保存")).fetchSemanticsNodes().let { assertEquals(0, it.size) }
    }

    @Test
    fun 改资料取消回原结果_重新提交才新增记录() {
        val before = container.historyRepository.count()
        submit()
        waitForText("旧版记录")
        composeRule.onNodeWithText("改资料").performClick()
        composeRule.onNodeWithTag("field-self-name").performTextClearance()
        composeRule.onNodeWithTag("field-self-name").performTextInput("周屿")
        Espresso.closeSoftKeyboard()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("取消修改").performClick()
        composeRule.waitForIdle()
        waitForText("陈默")
        assertEquals(before + 1, container.historyRepository.count())

        composeRule.onNodeWithText("改资料").performClick()
        composeRule.onNodeWithTag("field-self-name").performTextClearance()
        composeRule.onNodeWithTag("field-self-name").performTextInput("周屿")
        Espresso.closeSoftKeyboard()
        composeRule.waitUntil(timeoutMillis = 5_000) {
            composeRule.onAllNodesWithTag("chart-button").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("chart-button").performClick()
        composeRule.waitUntil(timeoutMillis = 15_000) { container.historyRepository.count() == before + 2 }
        waitForText("旧版记录")
        // 结果摘要换成了新提交的资料
        waitForText("周屿 · 男")
    }

    @Test
    fun 省电档直接显示静态画面() {
        composeRule.onNodeWithText("历史").performClick()
        composeRule.onNodeWithTag("open-settings").performClick()
        composeRule.onNodeWithText("省电").performScrollTo().performClick()
        composeRule.onNodeWithContentDescription("返回").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("返回").performClick()
        composeRule.waitForIdle()
        engine.hang = true
        submit()
        // 静态画面：没有「跳过动画」，只剩取消
        waitForText("仍在本机排盘，请稍候。")
        composeRule.onNodeWithText("跳过动画").assertDoesNotExist()
        composeRule.onNodeWithText("取消计算").performClick()
        container.settingsRepository.remove(chunfen.mingli.feature.KEY_MOTION)
    }
}
