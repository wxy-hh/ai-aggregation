package chunfen.mingli.data

import chunfen.mingli.db.Database
import chunfen.mingli.result.PAYLOAD_SCHEMA_VERSION
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** 导入的结果 */
sealed interface ImportResult {
    data class Added(val added: Int, val skipped: Int) : ImportResult

    /** 不是本应用的备份或内容损坏 */
    data object Corrupt : ImportResult

    /** 来自更新版本的应用 */
    data object TooNew : ImportResult
}

/**
 * 备份文件：只含命理档案（不含上次本人资料和设置），不加密。
 *
 * 导入先整体校验再写入；已有 ID 跳过，不覆盖。
 */
object BackupCodec {

    private const val FORMAT = "wenchunfeng-backup"
    private const val FORMAT_VERSION = 1

    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    @Serializable
    private data class Backup(
        val format: String,
        val formatVersion: Int,
        val exportedAt: Long = 0,
        val records: List<Record>,
    )

    /** 只读版本号：新版本可能改了记录结构 */
    @Serializable
    private data class Header(val format: String, val formatVersion: Int)

    @Serializable
    private data class Record(
        val id: String,
        val discipline: String,
        val recordType: String,
        val schemaVersion: Int,
        val engineVersion: String,
        val referenceEpochMs: Long,
        val elapsedMs: Long,
        val inputJson: String,
        val payload: String,
        val summary: String,
        val createdAt: Long,
    )

    fun encode(records: List<DestinyArchive>, exportedAt: Long): String = json.encodeToString(
        Backup.serializer(),
        Backup(
            FORMAT,
            FORMAT_VERSION,
            exportedAt,
            records.map {
                Record(
                    it.id, it.discipline, it.recordType, it.schemaVersion, it.engineVersion, it.referenceEpochMs,
                    it.elapsedMs, it.inputJson, it.payload, it.summary, it.createdAt,
                )
            },
        ),
    )

    /** 校验整份文件后在一个事务里写入 */
    fun import(history: HistoryRepository, database: Database, text: String): ImportResult {
        val header = runCatching { json.decodeFromString(Header.serializer(), text) }.getOrNull()
        if (header == null || header.format != FORMAT) return ImportResult.Corrupt
        if (header.formatVersion > FORMAT_VERSION) return ImportResult.TooNew
        val backup = runCatching { json.decodeFromString(Backup.serializer(), text) }.getOrNull() ?: return ImportResult.Corrupt
        if (backup.records.any { it.id.isEmpty() }) return ImportResult.Corrupt
        if (backup.records.any { it.schemaVersion > PAYLOAD_SCHEMA_VERSION }) return ImportResult.TooNew

        var added = 0
        database.transaction {
            val before = history.count()
            backup.records.forEach {
                database.destinyRecordQueries.insertIgnore(
                    id = it.id,
                    discipline = it.discipline,
                    recordType = it.recordType,
                    schemaVersion = it.schemaVersion.toLong(),
                    engineVersion = it.engineVersion,
                    referenceEpochMs = it.referenceEpochMs,
                    elapsedMs = it.elapsedMs,
                    inputJson = it.inputJson,
                    payload = it.payload,
                    summary = it.summary,
                    createdAt = it.createdAt,
                )
            }
            added = (history.count() - before).toInt()
        }
        return ImportResult.Added(added, skipped = backup.records.size - added)
    }
}
