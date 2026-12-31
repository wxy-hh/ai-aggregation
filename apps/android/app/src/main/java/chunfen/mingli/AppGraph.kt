package chunfen.mingli

import android.content.Context
import chunfen.mingli.data.ArchiveStore
import chunfen.mingli.data.BirthplaceRepository
import chunfen.mingli.data.SqlArchiveStore
import chunfen.mingli.engine.CHART_TIMEOUT_MS
import chunfen.mingli.data.DatabaseFactory
import chunfen.mingli.data.HistoryRepository
import chunfen.mingli.data.SettingsRepository
import chunfen.mingli.engine.DestinyEngine
import chunfen.mingli.engine.SandboxDestinyEngine

/**
 * 应用容器：数据库、仓库与引擎的装配点。
 *
 * 仪器化测试可以用 [AppGraph.set] 换掉整个容器（比如塞一个恒失败的引擎）。
 */
class AppContainer(
    context: Context,
    val engine: DestinyEngine = SandboxDestinyEngine(context),
    /** 落盘实现；缺省写本地库 */
    archiveStore: ArchiveStore? = null,
    val chartTimeoutMs: Long = CHART_TIMEOUT_MS,
) {
    private val appContext = context.applicationContext
    val database = DatabaseFactory.create(appContext)
    val historyRepository = HistoryRepository(database)
    val archiveStore: ArchiveStore = archiveStore ?: SqlArchiveStore(database)
    val settingsRepository = SettingsRepository(database)
    val birthplaceRepository = BirthplaceRepository(appContext)
}

/** 容器的取数点：默认进程内单例，测试可覆盖 */
object AppGraph {

    @Volatile
    private var instance: AppContainer? = null

    @Volatile
    private var override: AppContainer? = null

    /** 覆盖容器（测试用）；传 null 恢复默认 */
    fun set(container: AppContainer?) {
        override = container
    }

    fun get(context: Context): AppContainer {
        override?.let { return it }
        instance?.let { return it }
        return synchronized(this) {
            instance ?: AppContainer(context.applicationContext).also { instance = it }
        }
    }
}
