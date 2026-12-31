package chunfen.mingli

import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** 出生城市能搜索并选择（US-2） */
@RunWith(AndroidJUnit4::class)
class CityPickerTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<MainActivity>()

    @Test
    fun 能搜索并选择出生城市() {
        composeRule.onNodeWithTag("pick-city-self").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("city-search").performTextInput("北京东城区")
        // 等候选数变成 1，确认搜索已经生效（热门列表里本来就有这座城市，不能靠它判成功）
        composeRule.waitUntil(timeoutMillis = 15_000) {
            composeRule.onAllNodesWithText("匹配到 1 个地点").fetchSemanticsNodes().isNotEmpty()
        }

        composeRule.onNodeWithTag("city-北京市北京城区东城区").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithText("北京市北京城区东城区", useUnmergedTree = true).assertExists()
    }

    @Test
    fun 八字可以不填出生地() {
        composeRule.onNodeWithTag("pick-city-self").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("不填").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("不选出生地时，按标准时间排盘。").assertExists()
    }

    @Test
    fun 切换模块后本人草稿带过去() {
        composeRule.onNodeWithTag("field-self-name").performTextClearance()
        composeRule.onNodeWithTag("field-self-name").performTextInput("陈默")
        closeKeyboard()
        composeRule.onNodeWithTag("tab-紫微").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("field-self-name").assertTextContains("陈默")
    }

    @Test
    fun 搜不到的城市给空提示() {
        composeRule.onNodeWithTag("pick-city-self").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("city-search").performTextInput("不存在的地方xyz")
        composeRule.waitUntil(timeoutMillis = 15_000) {
            composeRule.onAllNodesWithText("没找到这个地点").fetchSemanticsNodes().isNotEmpty()
        }
    }

    /** 键盘弹出时主按钮和底栏会收起 */
    private fun closeKeyboard() {
        Espresso.closeSoftKeyboard()
        composeRule.waitUntil(timeoutMillis = 5_000) {
            composeRule.onAllNodesWithTag("chart-button").fetchSemanticsNodes().isNotEmpty()
        }
    }

}
