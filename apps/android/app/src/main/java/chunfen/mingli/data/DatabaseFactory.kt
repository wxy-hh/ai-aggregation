package chunfen.mingli.data

import android.content.Context
import app.cash.sqldelight.driver.android.AndroidSqliteDriver
import chunfen.mingli.db.Database

/** 本地库入口：SQLDelight 生成的 `chunfen.mingli.db.Database` */
object DatabaseFactory {

    const val DB_NAME = "mingli.db"

    fun create(context: Context): Database =
        Database(AndroidSqliteDriver(Database.Schema, context.applicationContext, DB_NAME))
}
