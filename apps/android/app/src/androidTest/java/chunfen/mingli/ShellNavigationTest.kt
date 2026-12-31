package chunfen.mingli

import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** 五个模块入口能来回切换（US-1） */
@RunWith(AndroidJUnit4::class)
class ShellNavigationTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<MainActivity>()

    @Test
    fun 五个模块入口都能切过去() {
        val tabs = listOf(
            "八字" to "八字命盘",
            "紫微" to "紫微斗数",
            "奇门" to "奇门遁甲",
            "星座" to "星座寰宇",
            "合盘" to "八字合盘",
        )
        for ((tab, title) in tabs) {
            composeRule.onNodeWithTag("tab-$tab").performClick()
            composeRule.waitForIdle()
            composeRule.onNodeWithTag("top-bar-title").assertTextEquals(title)
        }
    }

    @Test
    fun 切回八字仍然在八字页() {
        composeRule.onNodeWithTag("tab-紫微").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("tab-八字").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("top-bar-title").assertTextEquals("八字命盘")
    }

    @Test
    fun 模块页显示应用名并能进历史() {
        composeRule.onNodeWithTag("brand-name").assertTextEquals("问春风")
        composeRule.onNodeWithText("历史").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("top-bar-title").assertTextEquals("命理档案")
    }
}
