package chunfen.mingli

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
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
            composeRule.onAllNodesWithText("1 个候选").fetchSemanticsNodes().isNotEmpty()
        }

        composeRule.onNodeWithTag("city-北京市北京城区东城区").performClick()
        composeRule.waitForIdle()

        // 这行文字所在的节点带着别的字段的 EditableText，匹配器按 EditableText 判，
        // 所以直接读节点的 Text 属性
        val node = composeRule.onNodeWithTag("city-label-pick-city-self").fetchSemanticsNode()
        val label = node.config.getOrNull(SemanticsProperties.Text)?.joinToString("") { it.text }.orEmpty()
        assertTrue("城市行应显示选中的城市，实际是：$label", label.contains("北京市北京城区东城区"))
    }

    @Test
    fun 搜不到的城市给空提示() {
        composeRule.onNodeWithTag("pick-city-self").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("city-search").performTextInput("不存在的地方xyz")
        composeRule.waitUntil(timeoutMillis = 15_000) {
            composeRule.onAllNodesWithText("没有匹配的城市").fetchSemanticsNodes().isNotEmpty()
        }
    }
}
