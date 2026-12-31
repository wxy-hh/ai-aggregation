package chunfen.mingli

import android.graphics.Color
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import chunfen.mingli.design.MingliTheme

/** 应用入口：单 Activity + Compose */
class MainActivity : ComponentActivity() {

    private companion object {
        /** 本进程里已经建过界面（旋转等配置变化要照常恢复） */
        var processAlive = false
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        // 进程被回收后重开按冷启动处理：回到八字填写页，不恢复旧的页面栈
        super.onCreate(savedInstanceState.takeIf { processAlive })
        processAlive = true
        // 应用只有深色主题：系统栏固定用浅色图标
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        val container = AppGraph.get(this)
        setContent {
            MingliTheme {
                MingliApp(container)
            }
        }
    }
}
