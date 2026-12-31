package chunfen.mingli

import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.espresso.Espresso

/** 通过选择器填日期和时间（和使用者的操作一致） */
fun ComposeTestRule.choose(wheel: String, listName: String, value: Int) {
    onNodeWithTag(wheel).performClick()
    waitForIdle()
    onNodeWithContentDescriptionText("选择$listName").performScrollToNode(hasTestTag("option-$value"))
    onNodeWithTag("option-$value").performClick()
    waitForIdle()
}

private fun ComposeTestRule.onNodeWithContentDescriptionText(text: String) = onNode(hasContentDescription(text))

/** 打开日期抽屉，选公历年月日并确认 */
fun ComposeTestRule.pickDate(key: String, year: Int, month: Int, day: Int) {
    onNodeWithTag("pick-date-$key").performScrollTo().performClick()
    waitForIdle()
    choose("pick-year", "年", year)
    choose("pick-month", "月", month)
    choose("pick-day", "日", day)
    onNodeWithTag("picker-ok").performClick()
    waitForIdle()
    waitUntil(timeoutMillis = 5_000) { onAllNodesWithTag("picker-ok").fetchSemanticsNodes().isEmpty() }
}

fun ComposeTestRule.pickTime(key: String, hour: Int, minute: Int) {
    onNodeWithTag("pick-time-$key").performScrollTo().performClick()
    waitForIdle()
    choose("pick-hour", "时", hour)
    choose("pick-minute", "分", minute)
    onNodeWithTag("picker-ok").performClick()
    waitForIdle()
    waitUntil(timeoutMillis = 5_000) { onAllNodesWithTag("picker-ok").fetchSemanticsNodes().isEmpty() }
}

/** 从预填好的本人资料出发，补齐对方（1995-01-16 19:40 北京东城）并提交合盘 */
fun ComposeTestRule.submitCompatibility() {
    onNodeWithTag("tab-合盘").performClick()
    waitForIdle()
    onNodeWithTag("toggle-partner").performScrollTo().performClick()
    onNodeWithTag("field-partner-name").performScrollTo().performTextInput("林晚")
    Espresso.closeSoftKeyboard()
    waitForIdle()
    pickDate("partner", 1995, 1, 16)
    pickTime("partner", 19, 40)
    onNodeWithTag("pick-city-partner").performScrollTo().performClick()
    waitUntil(timeoutMillis = 15_000) {
        onAllNodesWithTag("city-北京市北京城区东城区").fetchSemanticsNodes().isNotEmpty()
    }
    onNodeWithTag("city-北京市北京城区东城区").performClick()
    waitForIdle()
    waitUntil(timeoutMillis = 10_000) { onAllNodesWithTag("chart-button").fetchSemanticsNodes().isNotEmpty() }
    onNodeWithTag("consent").performClick()
    onNodeWithTag("chart-button").performClick()
}

/** 起局地点选北京东城 */
fun ComposeTestRule.pickQimenCity() {
    onNodeWithTag("pick-city-qimen").performScrollTo().performClick()
    waitUntil(timeoutMillis = 15_000) {
        onAllNodesWithTag("city-北京市北京城区东城区").fetchSemanticsNodes().isNotEmpty()
    }
    onNodeWithTag("city-北京市北京城区东城区").performClick()
    waitForIdle()
    waitUntil(timeoutMillis = 10_000) { onAllNodesWithTag("chart-button").fetchSemanticsNodes().isNotEmpty() }
}
