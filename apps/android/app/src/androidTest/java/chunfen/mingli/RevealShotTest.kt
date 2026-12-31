package chunfen.mingli

import android.graphics.Bitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import chunfen.mingli.design.MingliTheme
import chunfen.mingli.engine.Discipline
import chunfen.mingli.feature.Computing
import chunfen.mingli.feature.WaitingScreen
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** 起盘动效停在固定时刻截图，供人工看五个模块各自的动作（US-16） */
@RunWith(AndroidJUnit4::class)
class RevealShotTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun 五个模块的起盘动效中间帧与终态() {
        var discipline by mutableStateOf(Discipline.BAZI)
        var round by mutableStateOf(0)
        composeRule.mainClock.autoAdvance = false
        composeRule.setContent {
            MingliTheme {
                key(round) { WaitingScreen(Computing(discipline, skipped = false), onSkip = {}, onCancel = {}) }
            }
        }
        val dir = File(InstrumentationRegistry.getInstrumentation().targetContext.getExternalFilesDir(null), "shots")
            .apply { mkdirs() }
        fun shot(name: String) {
            File(dir, "$name.png").outputStream().use {
                composeRule.onNodeWithTag("waiting").captureToImage().asAndroidBitmap().compress(Bitmap.CompressFormat.PNG, 100, it)
            }
        }
        Discipline.entries.forEach { next ->
            discipline = next
            round += 1
            composeRule.mainClock.advanceTimeByFrame()
            composeRule.mainClock.advanceTimeByFrame()
            composeRule.mainClock.advanceTimeBy(150)
            shot("reveal-${next.id}-mid")
            composeRule.mainClock.advanceTimeBy(900)
            shot("reveal-${next.id}-end")
        }
    }
}
