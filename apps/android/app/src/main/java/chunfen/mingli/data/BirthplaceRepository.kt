package chunfen.mingli.data

import android.content.Context

/**
 * 出生城市库：APK 里的 `assets/birthplaces.json`。
 *
 * 资产由 `node tooling/scripts/android-engine/run.mjs --write-assets` 从
 * `packages/shared/src/birthplace/birthplaces.generated.json` 写入 —— 同一份城市库，
 * 两端不漂。
 */
class BirthplaceRepository(private val context: Context) {

    private val appContext = context.applicationContext

    @Volatile
    private var cached: List<Birthplace>? = null

    /** 城市库（首次读时解析，之后走缓存） */
    fun all(): List<Birthplace> {
        cached?.let { return it }
        return synchronized(this) {
            cached ?: load().also { cached = it }
        }
    }

    fun search(query: String, scope: String = BirthplaceSearch.SCOPE_CHINA, limit: Int = BirthplaceSearch.DEFAULT_LIMIT): List<Birthplace> =
        BirthplaceSearch.search(all(), query, scope, limit)

    fun searchForAstrology(query: String): List<Birthplace> = BirthplaceSearch.searchForAstrology(all(), query)

    fun popular(): List<Birthplace> = BirthplaceSearch.popular(all())

    private fun load(): List<Birthplace> {
        val text = context.assets.open(ASSET_NAME).use { it.readBytes().decodeToString() }
        return BirthplaceLibrary.parse(text)
    }

    companion object {
        const val ASSET_NAME = "birthplaces.json"
    }
}
