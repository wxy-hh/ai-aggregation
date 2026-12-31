package chunfen.mingli.data

import chunfen.mingli.db.Database
import chunfen.mingli.db.DestinyRecord
import java.util.UUID

/**
 * 命理档案（术语表「命理档案」）：一次排盘的结果快照 + 输入快照。
 *
 * 稳定 ID 用 UUID v4；`schemaVersion` 是引擎结果的结构版本，`engineVersion` 是
 * 算出这份结果的引擎版本，`referenceEpochMs` 是排盘那一刻的参照时刻。
 */
data class DestinyArchive(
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

/** 命理档案读写 */
class HistoryRepository(private val database: Database) {

    /** 写入一条档案；ID 缺省时生成 */
    fun insert(archive: DestinyArchive): DestinyArchive {
        val record = archive.copy(id = archive.id.ifEmpty { UUID.randomUUID().toString() })
        database.destinyRecordQueries.insert(
            id = record.id,
            discipline = record.discipline,
            recordType = record.recordType,
            schemaVersion = record.schemaVersion.toLong(),
            engineVersion = record.engineVersion,
            referenceEpochMs = record.referenceEpochMs,
            elapsedMs = record.elapsedMs,
            inputJson = record.inputJson,
            payload = record.payload,
            summary = record.summary,
            createdAt = record.createdAt,
        )
        return record
    }

    /** 全部档案，按时间倒序 */
    fun all(): List<DestinyArchive> = database.destinyRecordQueries.selectAll().executeAsList().map { it.toArchive() }

    fun byId(id: String): DestinyArchive? = database.destinyRecordQueries.selectById(id).executeAsOneOrNull()?.toArchive()

    fun count(): Long = database.destinyRecordQueries.selectCount().executeAsOne()

    fun delete(id: String) {
        database.destinyRecordQueries.deleteById(id)
    }

    private fun DestinyRecord.toArchive() = DestinyArchive(
        id = id,
        discipline = discipline,
        recordType = recordType,
        schemaVersion = schemaVersion.toInt(),
        engineVersion = engineVersion,
        referenceEpochMs = referenceEpochMs,
        elapsedMs = elapsedMs,
        inputJson = inputJson,
        payload = payload,
        summary = summary,
        createdAt = createdAt,
    )
}
