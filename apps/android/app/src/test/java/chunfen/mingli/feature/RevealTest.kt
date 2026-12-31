package chunfen.mingli.feature

import chunfen.mingli.engine.Discipline
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RevealTest {

    @Test
    fun `五个模块的印章入场角度各不相同`() {
        assertEquals(listOf(0f, 45f, -45f, 110f, 20f), Discipline.entries.map { sealTurn(it) })
    }

    @Test
    fun `动画走完时各元素都回到静止状态`() {
        Discipline.entries.forEach { discipline ->
            val end = revealFrame(discipline, 1f)
            assertEquals(1f, end.seal, 1e-4f)
            assertEquals(1f, end.icon, 1e-4f)
        }
    }

    @Test
    fun `图标动作比印章先收尾，起点都是零`() {
        Discipline.entries.forEach { discipline ->
            val start = revealFrame(discipline, 0f)
            assertEquals(0f, start.seal, 1e-4f)
            assertEquals(0f, start.icon, 1e-4f)
            val middle = revealFrame(discipline, 0.5f)
            assertTrue(middle.icon >= middle.seal)
        }
    }
}
