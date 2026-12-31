package chunfen.mingli.engine

import android.content.Context
import androidx.javascriptengine.JavaScriptSandbox

/**
 * 沙箱实例：进程内单例。
 *
 * 稳定版 javascriptengine 只提供 `createConnectedInstanceAsync`，同一应用只能有一个
 * legacy 沙箱实例（第二个会抛 `IllegalStateException`）。所以引擎与探针页共用一个沙箱，
 * isolate 由 [JsBundleRunner] 按 bundle 分开持有。
 */
object SandboxHolder {

    private var sandbox: JavaScriptSandbox? = null

    /** 取沙箱（没有就建一个） */
    fun acquire(context: Context): JavaScriptSandbox = synchronized(this) {
        sandbox ?: SandboxProbe.createSandbox(context).also { sandbox = it }
    }

    /** 关掉沙箱（进程退出或测试收尾时用） */
    fun release() {
        synchronized(this) {
            runCatching { sandbox?.close() }
            sandbox = null
        }
    }
}
