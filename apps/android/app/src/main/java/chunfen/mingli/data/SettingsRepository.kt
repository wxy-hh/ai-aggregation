package chunfen.mingli.data

import chunfen.mingli.db.Database

/** 应用设置（键值对）：上次填的生辰资料等 */
class SettingsRepository(private val database: Database) {

    fun get(key: String): String? = database.appSettingQueries.get(key).executeAsOneOrNull()

    fun put(key: String, value: String) {
        database.appSettingQueries.put(key, value)
    }
    fun remove(key: String) {
        database.appSettingQueries.delete(key)
    }
}
