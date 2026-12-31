package chunfen.mingli

import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.espresso.Espresso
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
        composeRule.pickDate("self", 1995, 5, 15)
        composeRule.pickTime("self", 23, 30)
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

        // 离开城市页后键盘收起需要一点时间，这期间主按钮不显示
        composeRule.waitUntil(timeoutMillis = 10_000) {
            composeRule.onAllNodesWithTag("chart-button").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("chart-button").performClick()
        composeRule.waitUntil(timeoutMillis = 60_000) {
            composeRule.onAllNodesWithTag("bazi-pillars").fetchSemanticsNodes().isNotEmpty() ||
                composeRule.onAllNodes(hasText("排盘没有成功", substring = true)).fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("bazi-pillars").assertExists()

        // 点柱看依据
        composeRule.onNodeWithTag("pillar-日柱").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("纳音与长生").assertExists()
        composeRule.onNodeWithContentDescription("关闭").performClick()
        composeRule.waitForIdle()

        // 历史里点开是只读记录：同一张盘，没有改资料和底栏
        composeRule.onNodeWithText("历史").performClick()
        composeRule.waitForIdle()
        composeRule.waitUntil(timeoutMillis = 15_000) {
            composeRule.onAllNodesWithTag("history-record").fetchSemanticsNodes().isNotEmpty()
        }
        // 列表行显示城市短名；最新一条排在最前
        composeRule.onAllNodesWithTag("history-record")[0].assertTextContains("1995-05-15 23:30 北京", substring = true).performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("top-bar-title", useUnmergedTree = true).assertTextEquals("八字记录 · 只读")
        composeRule.onNodeWithTag("bazi-pillars").assertExists()
        composeRule.onNodeWithText("改资料").assertDoesNotExist()
        composeRule.onNodeWithTag("tab-八字").assertDoesNotExist()
    }
}
