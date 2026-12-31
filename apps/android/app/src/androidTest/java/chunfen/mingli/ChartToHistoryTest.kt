package chunfen.mingli

import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** 排盘后有结果摘要，并写进历史（US-3、US-4） */
@RunWith(AndroidJUnit4::class)
class ChartToHistoryTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<MainActivity>()

    private fun fillBirthForm() {
        // 上次填的资料会被预填进来，所以先清空再输入
        composeRule.onNodeWithTag("field-self-year").performTextClearance()
        composeRule.onNodeWithTag("field-self-year").performTextInput("1995")
        composeRule.onNodeWithTag("field-self-month").performTextClearance()
        composeRule.onNodeWithTag("field-self-month").performTextInput("5")
        composeRule.onNodeWithTag("field-self-day").performTextClearance()
        composeRule.onNodeWithTag("field-self-day").performTextInput("15")
        composeRule.onNodeWithTag("field-self-hour").performTextClearance()
        composeRule.onNodeWithTag("field-self-hour").performTextInput("23")
        composeRule.onNodeWithTag("field-self-minute").performTextClearance()
        composeRule.onNodeWithTag("field-self-minute").performTextInput("30")
    }

    private fun pickCity(fullName: String, query: String) {
        composeRule.onNodeWithTag("pick-city-self").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("city-search").performTextInput(query)
        composeRule.waitUntil(timeoutMillis = 15_000) {
            composeRule.onAllNodesWithTag("city-$fullName").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("city-$fullName").performClick()
        composeRule.waitForIdle()
    }

    @Test
    fun 排盘后有摘要并写进历史() {
        fillBirthForm()
        pickCity("北京市北京城区东城区", "北京东城")

        composeRule.onNodeWithTag("chart-button").performClick()
        composeRule.waitUntil(timeoutMillis = 60_000) {
            composeRule.onAllNodes(hasText("已出盘", substring = true)).fetchSemanticsNodes().isNotEmpty() ||
                composeRule.onAllNodes(hasText("排盘失败", substring = true)).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onAllNodes(hasText("已出盘", substring = true)).fetchSemanticsNodes().let {
            check(it.isNotEmpty()) { "排盘没有出结果（页面上应该有「排盘失败」与原因）" }
        }
        composeRule.onAllNodes(hasText("引擎 0.1.0+", substring = true)).fetchSemanticsNodes().let {
            check(it.isNotEmpty()) { "摘要里要有引擎版本" }
        }

        // 历史里能看到这条记录
        composeRule.onNodeWithText("历史").performClick()
        composeRule.waitForIdle()
        composeRule.waitUntil(timeoutMillis = 15_000) {
            composeRule.onAllNodes(hasText("北京市北京城区东城区", substring = true)).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onAllNodes(hasText("北京市北京城区东城区", substring = true)).fetchSemanticsNodes().let {
            check(it.isNotEmpty()) { "历史列表里要有这条记录" }
        }
    }
}
