package chunfen.mingli.engine

import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TimedChartTest {

    private val ok = ChartOutcome.Ok(ChartEnvelope("bazi", "0.1.0+x", 1, 1, "{}"))

    /** 由测试决定什么时候返回结果；记录被取消的次数 */
    private class GatedEngine : DestinyEngine {
        val gate = CompletableDeferred<ChartOutcome>()
        val cancelled = AtomicInteger()

        override suspend fun chart(discipline: Discipline, inputJson: String, referenceEpochMs: Long): ChartOutcome =
            try {
                gate.await()
            } catch (error: kotlinx.coroutines.CancellationException) {
                cancelled.incrementAndGet()
                throw error
            }
    }

    @Test
    fun `按时返回原样交出结果`() = runBlocking {
        val engine = GatedEngine().apply { gate.complete(ok) }
        assertEquals(ok, engine.chartWithin(1_000, Discipline.BAZI, "{}", 0))
    }

    @Test
    fun `超时给出超时错误并取消引擎里的计算`() = runBlocking {
        val engine = GatedEngine()
        val outcome = engine.chartWithin(30, Discipline.BAZI, "{}", 0)
        assertTrue(outcome is ChartOutcome.Failed && outcome.error.code == CODE_TIMEOUT)
        assertEquals(1, engine.cancelled.get())
    }

    @Test
    fun `取消后迟到的结果没人接收`() = runBlocking {
        val engine = GatedEngine()
        var received: ChartOutcome? = null
        val job = launch { received = engine.chartWithin(10_000, Discipline.BAZI, "{}", 0) }
        kotlinx.coroutines.yield()
        job.cancelAndJoin()
        engine.gate.complete(ok)
        assertEquals(null, received)
        assertEquals(1, engine.cancelled.get())
    }
}
