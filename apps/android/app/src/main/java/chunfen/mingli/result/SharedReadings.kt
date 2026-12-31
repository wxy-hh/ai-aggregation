package chunfen.mingli.result

import androidx.compose.runtime.Composable
import chunfen.mingli.design.Fold
import chunfen.mingli.design.Group
import chunfen.mingli.design.MingliTokens
import chunfen.mingli.design.Paragraph
import chunfen.mingli.design.ResultSection

/** 一段长文：正文加长处、机会、留心、建议 */
@Composable
fun WordsBlock(words: Words) {
    Paragraph(words.summary)
    Group("长处", words.advantages)
    Group("机会", words.opportunities)
    Group("留心", words.risks.ifEmpty { words.cautions })
    Group("建议", words.suggestions.ifEmpty { words.actions })
}

/** 逐年提示 */
@Composable
fun Years(timeline: List<YearReading>, key: String) {
    ResultSection("流年") {
        if (timeline.isEmpty()) Paragraph("暂无流年提示。", color = MingliTokens.t3)
        timeline.forEach { year ->
            Fold("${year.year}　${year.title}", "$key-year-${year.year}") {
                Paragraph(year.summary)
                year.detail?.let { WordsBlock(it) }
            }
        }
    }
}
