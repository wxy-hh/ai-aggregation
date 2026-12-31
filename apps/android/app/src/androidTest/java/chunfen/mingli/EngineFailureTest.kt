package chunfen.mingli

import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import chunfen.mingli.engine.ChartOutcome
import chunfen.mingli.engine.DestinyEngine
import chunfen.mingli.engine.Discipline
import chunfen.mingli.engine.EngineError
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/** 引擎失败时给中文原因，而不是空白（US-6） */
@RunWith(AndroidJUnit4::class)
class EngineFailureTest {

    /** 恒失败的引擎：外层规则先跑，保证在界面起来之前就换掉容器 */
    private val failingEngine = object : ExternalResource() {
        override fun before() {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            AppGraph.set(AppContainer(context, AlwaysFailingEngine()))
        }

        override fun after() {
            AppGraph.set(null)
        }
    }

    private val composeRule = createAndroidComposeRule<MainActivity>()

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(failingEngine).around(composeRule)

    @Test
    fun 引擎失败时给出中文说明() {
        composeRule.onNodeWithTag("field-self-year").performTextInput("1995")
        composeRule.onNodeWithTag("field-self-month").performTextInput("5")
        composeRule.onNodeWithTag("field-self-day").performTextInput("15")
        composeRule.onNodeWithTag("field-self-hour").performTextInput("23")
        composeRule.onNodeWithTag("field-self-minute").performTextInput("30")

        composeRule.onNodeWithTag("chart-button").performClick()
        composeRule.waitUntil(timeoutMillis = 20_000) {
            composeRule.onAllNodesWithText("排盘失败").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.waitUntil(timeoutMillis = 20_000) {
            composeRule.onAllNodesWithText("引擎暂时不可用，请稍后再试").fetchSemanticsNodes().isNotEmpty()
        }
    }

    private class AlwaysFailingEngine : DestinyEngine {
        override suspend fun chart(
            discipline: Discipline,
            inputJson: String,
            referenceEpochMs: Long,
        ): ChartOutcome = ChartOutcome.Failed(
            EngineError("ENGINE_UNAVAILABLE", "引擎暂时不可用，请稍后再试"),
        )
    }
}
