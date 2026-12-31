package chunfen.mingli.feature

import chunfen.mingli.engine.QimenForm
import java.time.LocalDateTime

/** 问事类别（顺序即界面顺序） */
val QIMEN_CATEGORIES: List<Pair<String, String>> = listOf(
    "career" to "事业发展",
    "wealth" to "财务投资",
    "love" to "感情关系",
    "health" to "健康状态",
    "decision" to "重要决策",
    "study" to "学业进修",
    "other" to "其他问题",
)

val QIMEN_METHODS: List<Pair<String, String>> = listOf("chaibu" to "拆补法", "zhirun" to "置闰法", "maoshan" to "茅山法")

val QIMEN_LENGTHS: List<Pair<String, String>> = listOf("brief" to "简要", "detailed" to "详细")

/** 没手动改过时间时，起局时间跟着当前时间走 */
fun QimenForm.atNow(now: LocalDateTime = LocalDateTime.now()): QimenForm =
    if (manual) {
        this
    } else {
        copy(
            year = now.year.toString(),
            month = now.monthValue.toString(),
            day = now.dayOfMonth.toString(),
            hour = now.hour.toString(),
            minute = now.minute.toString(),
        )
    }
