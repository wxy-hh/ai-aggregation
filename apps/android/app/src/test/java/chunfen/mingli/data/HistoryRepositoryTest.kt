package chunfen.mingli.data

import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import chunfen.mingli.db.Database
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** 命理档案读写（JVM 内存库，不需要设备） */
class HistoryRepositoryTest {

    private lateinit var driver: JdbcSqliteDriver
    private lateinit var repository: HistoryRepository

    @Before
    fun setUp() {
        driver = JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY)
        Database.Schema.create(driver)
        repository = HistoryRepository(Database(driver))
    }

    private fun archive(
        id: String = "",
        discipline: String = "bazi",
        schemaVersion: Int = 1,
        engineVersion: String = "0.1.0+abc123",
        referenceEpochMs: Long = 1_700_000_000_000L,
        createdAt: Long = 1_700_000_000_000L,
        summary: String = "样例 · 男 · 公历 1995-05-15 23:30 · 北京市北京城区东城区",
    ) = DestinyArchive(
        id = id,
        discipline = discipline,
        recordType = "chart",
        schemaVersion = schemaVersion,
        engineVersion = engineVersion,
        referenceEpochMs = referenceEpochMs,
        elapsedMs = 42L,
        inputJson = """{"name":"样例"}""",
        payload = """{"baziBasis":{"dayMaster":"庚"}}""",
        summary = summary,
        createdAt = createdAt,
    )

    @Test
    fun 写入后能读回且版本字段原样() {
        val saved = repository.insert(archive())
        assertTrue("ID 要自动生成", saved.id.isNotEmpty())

        val loaded = repository.byId(saved.id)
        assertEquals("bazi", loaded?.discipline)
        assertEquals("chart", loaded?.recordType)
        assertEquals(1, loaded?.schemaVersion)
        assertEquals("0.1.0+abc123", loaded?.engineVersion)
        assertEquals(1_700_000_000_000L, loaded?.referenceEpochMs)
        assertEquals(42L, loaded?.elapsedMs)
        assertEquals("""{"baziBasis":{"dayMaster":"庚"}}""", loaded?.payload)
        assertEquals("样例 · 男 · 公历 1995-05-15 23:30 · 北京市北京城区东城区", loaded?.summary)
    }

    @Test
    fun 两条记录的ID互不相同() {
        val first = repository.insert(archive())
        val second = repository.insert(archive())
        assertNotEquals(first.id, second.id)
        assertEquals(2L, repository.count())
    }

    @Test
    fun 按时间倒序() {
        repository.insert(archive(createdAt = 1_000L, summary = "早的"))
        repository.insert(archive(createdAt = 2_000L, summary = "晚的"))
        assertEquals(listOf("晚的", "早的"), repository.all().map { it.summary })
    }

    @Test
    fun 找不到的ID返回空() {
        assertNull(repository.byId("不存在的ID"))
    }

    @Test
    fun `删除只删选中的一条`() {
        val first = repository.insert(archive(createdAt = 1))
        val second = repository.insert(archive(createdAt = 2))
        repository.delete(first.id)
        assertEquals(listOf(second.id), repository.all().map { it.id })
    }
}
