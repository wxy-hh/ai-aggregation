package chunfen.mingli.data

import app.cash.sqldelight.driver.jdbc.sqlite.JdbcSqliteDriver
import chunfen.mingli.db.Database
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class BackupCodecTest {

    private lateinit var database: Database
    private lateinit var history: HistoryRepository

    @Before
    fun setUp() {
        val driver = JdbcSqliteDriver(JdbcSqliteDriver.IN_MEMORY)
        Database.Schema.create(driver)
        database = Database(driver)
        history = HistoryRepository(database)
    }

    private fun archive(id: String, createdAt: Long = 1, schema: Int = 2, summary: String = "摘要") = DestinyArchive(
        id, "bazi", "chart", schema, "0.1.0+x", 10, 20, """{"name":"陈默"}""", """{"a":"引号\"与换行\n"}""", summary, createdAt,
    )

    private fun import(text: String) = BackupCodec.import(history, database, text)

    @Test
    fun `导出再导入到空库后记录逐字段一致`() {
        history.insert(archive("a", 1))
        history.insert(archive("b", 2))
        val text = BackupCodec.encode(history.all(), exportedAt = 99)
        val saved = history.all()
        database.destinyRecordQueries.deleteAll()

        assertEquals(ImportResult.Added(2, skipped = 0), import(text))
        assertEquals(saved, history.all())
    }

    @Test
    fun `重复导入不增加记录，也不覆盖已有数据`() {
        history.insert(archive("a", summary = "本机版本"))
        val text = BackupCodec.encode(listOf(archive("a", summary = "文件版本"), archive("b")), exportedAt = 0)
        assertEquals(ImportResult.Added(1, skipped = 1), import(text))
        assertEquals("本机版本", history.byId("a")?.summary)
        assertEquals(ImportResult.Added(0, skipped = 2), import(text))
        assertEquals(2L, history.count())
    }

    @Test
    fun `损坏的文件不改动现有记录`() {
        history.insert(archive("keep"))
        for (broken in listOf("", "不是 JSON", "{}", """{"format":"别的应用","formatVersion":1,"records":[]}""",
            """{"format":"wenchunfeng-backup","formatVersion":1,"records":[{"id":"x"}]}""")) {
            assertEquals(ImportResult.Corrupt, import(broken))
        }
        assertEquals(1L, history.count())
    }

    @Test
    fun `版本过新时整体拒绝`() {
        val newerFormat = BackupCodec.encode(listOf(archive("a")), 0).replace("\"formatVersion\":1", "\"formatVersion\":2")
        assertEquals(ImportResult.TooNew, import(newerFormat))
        val newerRecord = BackupCodec.encode(listOf(archive("a"), archive("b", schema = 3)), 0)
        assertEquals(ImportResult.TooNew, import(newerRecord))
        assertEquals(0L, history.count())
    }

    @Test
    fun `空备份和旧版记录可以导入`() {
        assertEquals(ImportResult.Added(0, 0), import(BackupCodec.encode(emptyList(), 0)))
        assertEquals(ImportResult.Added(1, 0), import(BackupCodec.encode(listOf(archive("old", schema = 1)), 0)))
        assertTrue(history.byId("old") != null)
    }
}
