package chunfen.mingli.feature

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import chunfen.mingli.AppGraph
import chunfen.mingli.TARGET_PARTNER
import chunfen.mingli.data.DestinyArchive
import chunfen.mingli.data.FormCodec
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.ChartOutcome
import chunfen.mingli.engine.Discipline
import chunfen.mingli.engine.EngineError
import chunfen.mingli.engine.EngineInputBuilders
import chunfen.mingli.engine.QimenForm
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 模块页的状态：表单、结果与排盘动作。
 *
 * 用 ViewModel 承载 —— 导航到城市选择页时模块页的组合会被释放，
 * 普通的 remember 状态会丢（回来时表单是空的）。
 */
class ModuleViewModel(application: Application) : AndroidViewModel(application) {

    private val container = AppGraph.get(application)

    var selfForm by mutableStateOf(BirthProfileForm())
        private set
    var partnerForm by mutableStateOf(BirthProfileForm())
        private set
    var qimenForm by mutableStateOf(QimenForm())
        private set
    var outcome by mutableStateOf<ChartOutcome?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    var editing by mutableStateOf(true)
        private set
    var referenceMs by mutableStateOf(0L)
        private set

    /** 预填进来的「我」方资料（用户第一次改它时整段替换） */
    private var prefilled: BirthProfileForm? = null

    /** 已经整段替换过的字段 */
    private val replacedFields = mutableSetOf<String>()

    /** 上次填的资料预填 */
    fun restoreLastProfile() {
        viewModelScope.launch {
            val saved = withContext(Dispatchers.IO) { container.settingsRepository.get(KEY_LAST_PROFILE) }
            if (saved.isNullOrBlank()) return@launch
            val restored = FormCodec.decode(saved) ?: return@launch
            val city = withContext(Dispatchers.IO) {
                restored.cityFullName?.let { full ->
                    container.birthplaceRepository.all().firstOrNull { it.fullName == full }
                }
            }
            selfForm = restored.form.copy(city = city)
            prefilled = selfForm
        }
    }

    /**
     * 城市选择结果回填（谁发起的填谁）。
     *
     * 同步回填：城市库在选择页已经解析过并缓存着，这里直接查缓存，
     * 界面在���一帧就更新（异步回填会让「刚选完城市」这一下看着没反应）。
     */
    fun applyCity(target: String, cityKey: String) {
        val (lat, lon) = cityKey.split(',').map { it.toDoubleOrNull() ?: return }
        val city = container.birthplaceRepository.all()
            .firstOrNull { it.lat == lat && it.lon == lon } ?: return
        if (target == TARGET_PARTNER) {
            partnerForm = partnerForm.copy(city = city)
        } else {
            selfForm = selfForm.copy(city = city)
            qimenForm = qimenForm.copy(city = city)
        }
    }

    fun updateSelfForm(form: BirthProfileForm) {
        val base = prefilled
        if (base == null) {
            selfForm = form
            return
        }
        selfForm = form.copy(
            year = typedInsteadOfAppended("year", form.year, base.year),
            month = typedInsteadOfAppended("month", form.month, base.month),
            day = typedInsteadOfAppended("day", form.day, base.day),
            hour = typedInsteadOfAppended("hour", form.hour, base.hour),
            minute = typedInsteadOfAppended("minute", form.minute, base.minute),
        )
    }

    fun updatePartnerForm(form: BirthProfileForm) {
        partnerForm = form
    }

    fun updateQimenForm(form: QimenForm) {
        qimenForm = form
    }

    fun toggleEditing() {
        editing = !editing
    }

    private fun inputJson(discipline: Discipline): String = when (discipline) {
        Discipline.BAZI, Discipline.ZIWEI -> EngineInputBuilders.birthProfile(selfForm).toString()
        Discipline.QIMEN -> EngineInputBuilders.qimen(qimenForm).toString()
        Discipline.ASTROLOGY -> EngineInputBuilders.astrology(selfForm).toString()
        Discipline.COMPATIBILITY -> EngineInputBuilders.compatibility(selfForm, partnerForm).toString()
    }

    private fun missingCity(discipline: Discipline): Boolean = when (discipline) {
        Discipline.QIMEN -> qimenForm.city == null
        Discipline.ASTROLOGY -> selfForm.city == null
        else -> false
    }

    /**
     * 表单校验：数字格式、日期是否真实存在、是否晚于今天、时分是否合法。
     *
     * 空值与非法值都要在这里挡住 —— 否则引擎会收到 0-0-0 这种日期，
     * 报一句「illegal solar day」而不是中文提示。
     * 农历日期的合法性由引擎判定（引擎会给出中文原因），这里只挡格式与范围。
     */
    private fun validationError(discipline: Discipline): String? {
        val yearText: String
        val monthText: String
        val dayText: String
        val hourText: String
        val minuteText: String
        val calendarType: String
        if (discipline == Discipline.QIMEN) {
            yearText = qimenForm.year
            monthText = qimenForm.month
            dayText = qimenForm.day
            hourText = qimenForm.hour
            minuteText = qimenForm.minute
            calendarType = BirthProfileForm.CALENDAR_SOLAR
        } else {
            yearText = selfForm.year
            monthText = selfForm.month
            dayText = selfForm.day
            hourText = selfForm.hour
            minuteText = selfForm.minute
            calendarType = selfForm.calendarType
        }

        if (yearText.length != 4 || !yearText.all { it.isDigit() }) return "请填写完整的出生年份（四位数字）"
        if (!monthText.isDigits(1..2)) return "月份要是一位或两位数字"
        if (!dayText.isDigits(1..2)) return "日期要是一位或两位数字"
        if (!hourText.isDigits(1..2)) return "小时要是一位或两位数字"
        if (!minuteText.isDigits(1..2)) return "分钟要是一位或两位数字"

        val year = yearText.toInt()
        val month = monthText.toInt()
        val day = dayText.toInt()
        val hour = hourText.toInt()
        val minute = minuteText.toInt()
        if (month !in 1..12) return "月份要在 1 到 12 之间"
        if (day !in 1..daysInMonth(year, month)) return "这个月没有 $day 号"
        if (hour !in 0..23) return "小时要在 0 到 23 之间"
        if (minute !in 0..59) return "分钟要在 0 到 59 之间"
        if (calendarType == BirthProfileForm.CALENDAR_SOLAR) {
            if (LocalDate.of(year, month, day).isAfter(LocalDate.now())) return "出生日期不能晚于今天"
        }
        return null
    }

    /** 该月天数（公历） */
    private fun daysInMonth(year: Int, month: Int): Int = when (month) {
        1, 3, 5, 7, 8, 10, 12 -> 31
        4, 6, 9, 11 -> 30
        else -> if (year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)) 29 else 28
    }

    /** 全是数字且长度在范围内 */
    private fun String.isDigits(range: IntRange): Boolean =
        isNotEmpty() && length in range && all { it.isDigit() }

    /** 城市的唯一标识（同名不同经纬的条目要靠它区分） */
    companion object {
        fun cityKeyOf(city: chunfen.mingli.data.Birthplace): String = "${city.lat},${city.lon}"
    }

    /**
     * 预填的值被用户继续输入时会拼在一起（1995 + 1995 = 19951995），
     * 第一次改某个字段就整段换成用户输入的那一段，之后的编辑照常追加。
     */
    private fun typedInsteadOfAppended(field: String, newValue: String, prefilledValue: String): String {
        if (field in replacedFields) return newValue
        if (prefilledValue.isEmpty()) return newValue
        if (newValue.length <= prefilledValue.length || !newValue.startsWith(prefilledValue)) return newValue
        replacedFields += field
        return newValue.removePrefix(prefilledValue)
    }

    /** 排盘：结果与历史记录都在这里落 */
    fun chart(discipline: Discipline) {
        if (busy) return
        val invalid = validationError(discipline)
        if (invalid != null) {
            outcome = ChartOutcome.Failed(EngineError("INVALID_INPUT", invalid))
            return
        }
        if (missingCity(discipline)) {
            outcome = ChartOutcome.Failed(EngineError("INVALID_INPUT", "请先选择出生城市再排盘"))
            return
        }
        busy = true
        viewModelScope.launch {
            try {
                val reference = System.currentTimeMillis()
                referenceMs = reference
                val input = inputJson(discipline)
                val result = container.engine.chart(discipline, input, reference)
                busy = false
                if (result is ChartOutcome.Ok) {
                    val envelope = result.envelope
                    // 先把记录写进历史再更新界面：这样「已出盘」出现时，历史里已经有这条了
                    withContext(Dispatchers.IO) {
                        container.historyRepository.insert(
                            DestinyArchive(
                                id = "",
                                discipline = discipline.id,
                                recordType = "chart",
                                schemaVersion = envelope.schemaVersion,
                                engineVersion = envelope.engineVersion,
                                referenceEpochMs = reference,
                                elapsedMs = envelope.elapsedMs,
                                inputJson = input,
                                payload = envelope.payload,
                                summary = summaryOf(discipline, selfForm, partnerForm, qimenForm),
                                createdAt = System.currentTimeMillis(),
                            ),
                        )
                        container.settingsRepository.put(KEY_LAST_PROFILE, FormCodec.encode(selfForm))
                    }
                    outcome = result
                    editing = false
                } else {
                    outcome = result
                }
            } catch (error: Exception) {
                // 任何异常都要落到界面上，不能让按钮一直停在「排盘中…」
                busy = false
                outcome = ChartOutcome.Failed(
                    EngineError("CHART_FAILED", "排盘失败：${error.message ?: error.javaClass.simpleName}"),
                )
            }
        }
    }
}
