package chunfen.mingli

import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/** 日期与时间选择器（US-3）；从空白资料开始 */
@RunWith(AndroidJUnit4::class)
class PickerTest {

    /** 清掉「上次本人资料」，界面起来时表单是空的 */
    private val emptyProfile = object : ExternalResource() {
        override fun before() {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            AppGraph.set(null)
            AppGraph.get(context).database.appSettingQueries.delete("last_profile")
        }
    }

    private val composeRule = createAndroidComposeRule<MainActivity>()

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(emptyProfile).around(composeRule)

    @Test
    fun 缺日期和时间时在行内提示() {
        composeRule.onNodeWithTag("chart-button").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("请选择出生日期").assertExists()
        composeRule.onNodeWithText("请选择出生时间").assertExists()
    }

    @Test
    fun 切到农历按当前选择换算并能选闰月() {
        composeRule.onNodeWithTag("pick-date-self").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.choose("pick-year", "年", 2023)
        composeRule.choose("pick-month", "月", 3)
        composeRule.choose("pick-day", "日", 25)
        composeRule.onNodeWithText("农历").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("公历 2023年3月25日　小月 29 天").assertExists()
        composeRule.onNodeWithTag("picker-ok").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("农历 2023年闰二月初四", useUnmergedTree = true).assertExists()
    }

    @Test
    fun 关闭抽屉不改原值() {
        composeRule.onNodeWithTag("pick-date-self").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("关闭").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("公历或农历", useUnmergedTree = true).assertExists()
    }

    @Test
    fun 按时辰选整点() {
        composeRule.onNodeWithTag("pick-time-self").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("period-0").performScrollTo().performClick()
        composeRule.onNodeWithTag("picker-ok").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("00:00 · 子时", useUnmergedTree = true).assertExists()
    }
}
