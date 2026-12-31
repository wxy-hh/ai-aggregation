package chunfen.mingli

import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import chunfen.mingli.data.DestinyArchive
import chunfen.mingli.data.FormCodec
import chunfen.mingli.data.KEY_LAST_PROFILE
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.EngineInputBuilders
import chunfen.mingli.feature.KEY_MOTION
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/** 历史分组筛选、删除、重新排，备份与设置（US-13、US-15） */
@RunWith(AndroidJUnit4::class)
class HistorySettingsTest {

    private lateinit var container: AppContainer

    private val sample = object : ExternalResource() {
        override fun before() {
            val context = InstrumentationRegistry.getInstrumentation().targetContext
            AppGraph.set(null)
            container = AppGraph.get(context)
            container.database.destinyRecordQueries.deleteAll()
            container.settingsRepository.remove(KEY_MOTION)
            val me = BirthProfileForm(name = "陈默", year = "1993", month = "10", day = "13", hour = "09", minute = "20")
            container.settingsRepository.put(KEY_LAST_PROFILE, FormCodec.encode(me))
            listOf("bazi" to "甲", "ziwei" to "乙").forEachIndexed { index, (discipline, name) ->
                container.historyRepository.insert(
                    DestinyArchive(
                        id = "record-$index", discipline = discipline, recordType = "chart", schemaVersion = 2,
                        engineVersion = "test", referenceEpochMs = 0, elapsedMs = 1,
                        inputJson = EngineInputBuilders.birthProfile(me.copy(name = name)).toString(),
                        payload = "{}", summary = name, createdAt = 1_700_000_000_000L + index,
                    ),
                )
            }
        }
    }

    private val composeRule = createAndroidComposeRule<MainActivity>()

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(sample).around(composeRule)

    private fun waitText(text: String) = composeRule.waitUntil(timeoutMillis = 15_000) {
        composeRule.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()
    }

    private fun records() = composeRule.onAllNodesWithTag("history-record").fetchSemanticsNodes().size

    private fun openHistory() {
        composeRule.onNodeWithText("历史").performClick()
        composeRule.waitUntil(timeoutMillis = 15_000) { records() > 0 }
    }

    @Test
    fun 筛选与二次确认删除() {
        openHistory()
        assertEquals(2, records())
        composeRule.onNodeWithText("紫微").performClick()
        composeRule.waitForIdle()
        assertEquals(1, records())
        composeRule.onNodeWithText("全部").performClick()
        composeRule.waitForIdle()

        composeRule.onAllNodesWithTag("delete-record")[0].performClick()
        composeRule.onNodeWithText("取消").performClick()
        composeRule.waitForIdle()
        assertEquals(2, records())

        composeRule.onAllNodesWithTag("delete-record")[0].performClick()
        composeRule.onNodeWithText("删除").performClick()
        composeRule.waitUntil(timeoutMillis = 10_000) { records() == 1 }
        assertEquals(listOf("record-0"), container.historyRepository.all().map { it.id })
    }

    @Test
    fun 重新排覆盖草稿前确认_取消回到原记录() {
        openHistory()
        composeRule.onAllNodesWithTag("history-record")[1].performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("重新排").performClick()
        // 预填过本人资料，属于已有草稿
        composeRule.onNodeWithText("覆盖此模块的草稿？").assertExists()
        composeRule.onNodeWithText("带入").performClick()
        composeRule.waitUntil(timeoutMillis = 15_000) {
            composeRule.onAllNodesWithTag("field-self-name").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("field-self-name").assertTextContains("甲")
        composeRule.onNodeWithText("取消修改").performClick()
        waitText("八字记录 · 只读")
        assertEquals(2, container.historyRepository.count().toInt())
    }

    @Test
    fun 清除本人资料不删历史_动效档位记住_没有检查更新() {
        openHistory()
        composeRule.onNodeWithTag("open-settings").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("top-bar-title").assertTextEquals("备份与设置")
        composeRule.onNodeWithText("检查更新", substring = true).assertDoesNotExist()

        composeRule.onNodeWithText("省电").performScrollTo().performClick()
        composeRule.waitUntil(timeoutMillis = 5_000) { container.settingsRepository.get(KEY_MOTION) == "low" }

        composeRule.onNodeWithTag("line-clear").performScrollTo().performClick()
        composeRule.onNodeWithText("清除").performClick()
        waitText("本人资料已清除。")
        assertNull(container.settingsRepository.get(KEY_LAST_PROFILE))
        assertEquals(2, container.historyRepository.count().toInt())

        composeRule.onNodeWithText("知道了").performClick()
        composeRule.onNodeWithTag("line-license").performScrollTo().performClick()
        waitText("iztro")
    }
}
