package chunfen.mingli

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import chunfen.mingli.design.MingliTheme

/** 应用入口：单 Activity + Compose */
class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val container = AppGraph.get(this)
        setContent {
            MingliTheme {
                MingliApp(container)
            }
        }
    }
}
