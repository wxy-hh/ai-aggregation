package chunfen.mingli.data

import chunfen.mingli.db.Database

/** 「上次本人资料」在应用设置里的键 */
const val KEY_LAST_PROFILE = "last_profile"

/** 排盘成功后的落盘 */
fun interface ArchiveStore {
    /**
     * 档案与「上次本人资料」一起写入，要么都成要么都不成。
     * 同一个 ID 重复写入只保留一条，写入失败后可以原样重试。
     */
    fun save(archive: DestinyArchive, lastProfile: String?)
}

class SqlArchiveStore(private val database: Database) : ArchiveStore {
    override fun save(archive: DestinyArchive, lastProfile: String?) {
        require(archive.id.isNotEmpty()) { "档案要先分配 ID" }
        database.transaction {
            database.destinyRecordQueries.insertIgnore(
                id = archive.id,
                discipline = archive.discipline,
                recordType = archive.recordType,
                schemaVersion = archive.schemaVersion.toLong(),
                engineVersion = archive.engineVersion,
                referenceEpochMs = archive.referenceEpochMs,
                elapsedMs = archive.elapsedMs,
                inputJson = archive.inputJson,
                payload = archive.payload,
                summary = archive.summary,
                createdAt = archive.createdAt,
            )
            if (lastProfile != null) database.appSettingQueries.put(KEY_LAST_PROFILE, lastProfile)
        }
    }
}
