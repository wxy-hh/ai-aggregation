package chunfen.mingli.data

import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import chunfen.mingli.db.Database
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test

class ArchiveStoreTest {

    private lateinit var database: Database
    private lateinit var store: ArchiveStore

    @Before
    fun setUp() {
        val driver = JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY)
        Database.Schema.create(driver)
        database = Database(driver)
        store = SqlArchiveStore(database)
    }

    private val archive = DestinyArchive(
        id = "one", discipline = "bazi", recordType = "chart", schemaVersion = 1, engineVersion = "e",
        referenceEpochMs = 1, elapsedMs = 2, inputJson = "{}", payload = "{}", summary = "摘要", createdAt = 3,
    )

    private fun lastProfile() = database.appSettingQueries.get(KEY_LAST_PROFILE).executeAsOneOrNull()

    @Test
    fun `档案和上次本人资料一起写入`() {
        store.save(archive, "{\"name\":\"陈默\"}")
        assertEquals("one", HistoryRepository(database).byId("one")?.id)
        assertEquals("{\"name\":\"陈默\"}", lastProfile())
    }

    @Test
    fun `同一个 ID 重试不会多出记录`() {
        store.save(archive, null)
        store.save(archive, null)
        assertEquals(1L, HistoryRepository(database).count())
    }

    @Test
    fun `起局记录不写上次本人资料`() {
        store.save(archive, null)
        assertNull(lastProfile())
    }

    @Test
    fun `没有 ID 的档案不写入`() {
        assertThrows(IllegalArgumentException::class.java) { store.save(archive.copy(id = ""), null) }
        assertEquals(0L, HistoryRepository(database).count())
    }
}
