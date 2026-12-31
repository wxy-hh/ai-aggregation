package chunfen.mingli.feature

import android.app.Application
import android.provider.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import chunfen.mingli.AppGraph
import chunfen.mingli.TARGET_PARTNER
import chunfen.mingli.data.Birthplace
import chunfen.mingli.data.DestinyArchive
import chunfen.mingli.data.FormCodec
import chunfen.mingli.data.FormOptions
import chunfen.mingli.data.KEY_LAST_PROFILE
import chunfen.mingli.data.LunarCalendar
import chunfen.mingli.data.inputFormOf
import chunfen.mingli.engine.AstroOptions
import chunfen.mingli.engine.BirthProfileForm
import chunfen.mingli.engine.CompatOptions
import chunfen.mingli.engine.CODE_TIMEOUT
import chunfen.mingli.engine.ChartOutcome
import chunfen.mingli.engine.Discipline
import chunfen.mingli.engine.EngineInputBuilders
import chunfen.mingli.engine.QimenForm
import chunfen.mingli.engine.chartWithin
import java.util.UUID
import kotlin.math.abs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** 一份可填写的资料：本人、对方与起局信息 */
data class Draft(
    val self: BirthProfileForm,
    val partner: BirthProfileForm,
    val qimen: QimenForm,
    val astro: AstroOptions = AstroOptions(),
    val compat: CompatOptions = CompatOptions(),
)

/** 当前这张盘：档案与算出它的资料 */
data class Reading(val record: DestinyArchive, val draft: Draft)

/** 需要使用者决定下一步的情况 */
sealed interface Notice {
    data class Failed(val message: String) : Notice

    data class TimedOut(val message: String) : Notice

    /** 算出来了但没存进历史；`lastProfile` 是要一起写的本人资料 */
    data class Unsaved(val archive: DestinyArchive, val draft: Draft, val lastProfile: String?) : Notice
}

/** 一个模块页自己的状态 */
data class ModuleState(
    val reading: Reading? = null,
    /** 「改资料」的副本；非空时页面在填写这份副本 */
    val edit: Draft? = null,
    val errors: Map<String, String> = emptyMap(),
    /** 每次提交没通过就加一，界面据此滚到第一个错处 */
    val rejected: Int = 0,
    val notice: Notice? = null,
)

/** 正在进行的计算 */
data class Computing(val discipline: Discipline, val skipped: Boolean)

/** 起盘过程最短展示时长，跳过动画则不等 */
private const val REVEAL_MS = 720L
private const val HIGH_REVEAL_MS = 950L

/** 动效档位在应用设置里的键 */
const val KEY_MOTION = "motion"

/**
 * 五个模块页共用的状态（Activity 级）。
 *
 * 本人草稿只有一份，各模块共享；结果和修改副本按模块分开。
 * 放在 Activity 级是为了切换底栏、进城市页时草稿和结果都在。
 */
class ModuleViewModel(application: Application) : AndroidViewModel(application) {

    private val container = AppGraph.get(application)

    private var self by mutableStateOf(BirthProfileForm())
    private var partner by mutableStateOf(BirthProfileForm(gender = BirthProfileForm.GENDER_FEMALE))
    private var qimen by mutableStateOf(QimenForm().atNow())
    private var astro by mutableStateOf(AstroOptions())
    private var compat by mutableStateOf(CompatOptions())
    private var states by mutableStateOf<Map<Discipline, ModuleState>>(emptyMap())

    /** 动效档位：auto / high / mid / low。要声明在 init 之前：初始化协程会立刻写它 */
    var motion by mutableStateOf("auto")
        private set
    /** 离开准确档时，那份时间属于谁 */
    private var timeOwner: TimeOwner? = null

    var computing by mutableStateOf<Computing?>(null)
        private set

    /** 本机缺排盘组件的模块 */
    var unsupported by mutableStateOf<Set<Discipline>>(emptySet())
        private set

    /** 各模块已经从顶部展示过的结果 ID */
    val shownRecord = mutableMapOf<Discipline, String>()

    private var job: Job? = null
    private var reveal: CompletableDeferred<Unit>? = null
    private var saving = false

    /** 农历月表：日期选择器换算用 */
    val calendar: LunarCalendar by lazy {
        LunarCalendar.parse(
            getApplication<Application>().assets.open(LunarCalendar.ASSET_NAME).bufferedReader().use { it.readText() },
        )
    }

    /** 打包期生成的表单选项 */
    val options: FormOptions by lazy {
        FormOptions.parse(
            getApplication<Application>().assets.open(FormOptions.ASSET_NAME).bufferedReader().use { it.readText() },
        )
    }

    init {
        viewModelScope.launch {
            motion = withContext(Dispatchers.IO) { container.settingsRepository.get(KEY_MOTION) } ?: "auto"
        }
        restoreLastProfile()
    }

    fun stateOf(discipline: Discipline): ModuleState = states[discipline] ?: ModuleState()

    /** 页面上正在填写的资料：修改副本，或共享草稿在本模块看到的样子 */
    fun draftOf(discipline: Discipline): Draft = stateOf(discipline).edit
        ?: Draft(FormRules.viewFor(discipline, self, calendarFor(discipline)), partner, qimen, astro, compat)

    /** 只有星座页需要把农历换算成公历 */
    private fun calendarFor(discipline: Discipline): LunarCalendar? =
        if (discipline == Discipline.ASTROLOGY && self.calendarType == BirthProfileForm.CALENDAR_LUNAR) calendar else null

    private fun update(discipline: Discipline, change: (ModuleState) -> ModuleState) {
        states = states + (discipline to change(stateOf(discipline)))
    }

    private fun restoreLastProfile() {
        viewModelScope.launch {
            val restored = withContext(Dispatchers.IO) {
                val saved = container.settingsRepository.get(KEY_LAST_PROFILE)
                    ?.let { FormCodec.decode(it) } ?: return@withContext null
                saved.form.copy(city = saved.cityIn(container.birthplaceRepository.all()))
            } ?: return@launch
            // 用户已经开始填了就不覆盖
            if (self == BirthProfileForm()) self = restored
        }
    }

    /** 改当前这份资料，清掉改过那几行的错误，并处理随之失效的内容 */
    private fun change(discipline: Discipline, transform: (Draft) -> Draft) {
        val before = draftOf(discipline)
        var after = transform(before)
        val selfRows = changedRows("self", before.self, after.self)
        val partnerRows = changedRows("partner", before.partner, after.partner)
        // 对方任一字段变了，同意作废
        if (before.partner != after.partner) after = after.copy(compat = after.compat.copy(consent = false))
        // 本人资料手动改过，就不再算「从记录带入」
        if (before.self != after.self && before.compat.fromRecordId == after.compat.fromRecordId) {
            after = after.copy(compat = after.compat.copy(fromRecordId = null))
        }
        // 换了关系，关注项清掉
        if (before.compat.relation != after.compat.relation) after = after.copy(compat = after.compat.copy(tags = emptyList()))
        // 日期、时间或城市变了，重复时刻要重新选
        if (selfRows.isNotEmpty()) after = after.copy(astro = after.astro.copy(disambiguation = ""))
        if (before.astro.precision == AstroOptions.PRECISION_ACCURATE && after.astro.precision != before.astro.precision) {
            timeOwner = TimeOwner.of(after.self, calendar)
        }

        if (stateOf(discipline).edit != null) {
            update(discipline) { it.copy(edit = after) }
        } else {
            self = FormRules.mergeSelf(discipline, self, after.self, calendarFor(discipline))
            partner = after.partner
            qimen = after.qimen
            astro = after.astro
            compat = after.compat
        }

        val changed = selfRows + partnerRows + changedRows(before.qimen, after.qimen) + buildSet {
            if (before.astro.precision != after.astro.precision) addAll(listOf("self.time", "self.slot", "self.dst"))
            if (before.astro.slot != after.astro.slot) add("self.slot")
            if (before.astro.disambiguation != after.astro.disambiguation) add("self.dst")
            if (selfRows.isNotEmpty()) addAll(listOf("self.dst", "self.time"))
        }
        if (changed.isNotEmpty()) update(discipline) { it.copy(errors = it.errors - changed) }
    }

    fun updateAstro(discipline: Discipline, options: AstroOptions) = change(discipline) { it.copy(astro = options) }

    fun updateCompat(discipline: Discipline, options: CompatOptions) = change(discipline) { it.copy(compat = options) }

    /** 可带入本人资料的八字记录 */
    suspend fun baziRecords(): List<Pair<DestinyArchive, BirthProfileForm>> = withContext(Dispatchers.IO) {
        container.historyRepository.all()
            .filter { it.discipline == Discipline.BAZI.id }
            .mapNotNull { record -> inputFormOf(record.inputJson)?.let { record to it } }
    }

    /** 从八字记录带入本人；对方与关系选择不动 */
    fun useRecord(discipline: Discipline, record: DestinyArchive, form: BirthProfileForm) = change(discipline) {
        val city = form.city?.let { saved ->
            container.birthplaceRepository.all().firstOrNull { place -> place.lat == saved.lat && place.lon == saved.lon }
        }
        it.copy(self = form.copy(city = city), compat = it.compat.copy(fromRecordId = record.id))
    }

    private fun changedRows(key: String, before: BirthProfileForm, after: BirthProfileForm): Set<String> = buildSet {
        if (before.year != after.year || before.month != after.month || before.day != after.day ||
            before.calendarType != after.calendarType || before.leapMonth != after.leapMonth
        ) {
            add("$key.date")
        }
        if (before.hour != after.hour || before.minute != after.minute) add("$key.time")
        if (before.city != after.city) add("$key.city")
    }

    private fun changedRows(before: QimenForm, after: QimenForm): Set<String> = buildSet {
        if (before.year != after.year || before.month != after.month || before.day != after.day) add("qimen.date")
        if (before.hour != after.hour || before.minute != after.minute) add("qimen.time")
        if (before.city != after.city) add("qimen.city")
    }

    fun updateSelf(discipline: Discipline, form: BirthProfileForm) = change(discipline) { it.copy(self = form) }

    fun updatePartner(discipline: Discipline, form: BirthProfileForm) = change(discipline) { it.copy(partner = form) }

    /** 城市页的选择结果；`city` 为 null 表示「不填」 */
    fun applyCity(discipline: Discipline, target: String, city: Birthplace?) {
        when {
            discipline == Discipline.QIMEN -> change(discipline) { it.copy(qimen = it.qimen.copy(city = city)) }
            target == TARGET_PARTNER -> change(discipline) { it.copy(partner = it.partner.copy(city = city)) }
            else -> {
                change(discipline) { it.copy(self = it.self.copy(city = city)) }
                // 「不填」要能清掉本页看不到的海外城市
                if (city == null && stateOf(discipline).edit == null) self = self.copy(city = null)
            }
        }
    }

    fun updateQimen(discipline: Discipline, form: QimenForm) = change(discipline) { it.copy(qimen = form) }

    /** 进入起局页或提交前刷新当前时间（手动改过则不动） */
    fun refreshQimenNow(discipline: Discipline) = change(discipline) { it.copy(qimen = it.qimen.atNow()) }

    /** 放弃手动时间，恢复跟随当前时间 */
    fun resetQimenNow(discipline: Discipline) = change(discipline) { it.copy(qimen = it.qimen.copy(manual = false).atNow()) }

    /** 选择器确认后写回日期 */
    fun applyDate(discipline: Discipline, target: String, pick: DatePick) {
        val year = pick.year.toString()
        val month = abs(pick.month).toString()
        val day = pick.day.toString()
        fun BirthProfileForm.dated() = copy(
            calendarType = if (pick.lunar) BirthProfileForm.CALENDAR_LUNAR else BirthProfileForm.CALENDAR_SOLAR,
            leapMonth = pick.month < 0,
            year = year,
            month = month,
            day = day,
        )
        change(discipline) {
            when {
                discipline == Discipline.QIMEN ->
                    it.copy(qimen = it.qimen.copy(year = year, month = month, day = day, manual = true))
                target == TARGET_PARTNER -> it.copy(partner = it.partner.dated())
                else -> it.copy(self = it.self.dated())
            }
        }
    }

    /** 选择器确认后写回时间 */
    fun applyTime(discipline: Discipline, target: String, hour: Int, minute: Int) {
        val h = hour.toString()
        val m = minute.toString()
        change(discipline) {
            when {
                discipline == Discipline.QIMEN -> it.copy(qimen = it.qimen.copy(hour = h, minute = m, manual = true))
                target == TARGET_PARTNER -> it.copy(partner = it.partner.copy(hour = h, minute = m))
                else -> it.copy(self = it.self.copy(hour = h, minute = m))
            }
        }
    }

    /* ───────────── 设置 ───────────── */

    fun updateMotion(value: String) {
        motion = value
        viewModelScope.launch(Dispatchers.IO) { container.settingsRepository.put(KEY_MOTION, value) }
    }

    /** 清除上次本人资料和相关草稿、结果；历史与起局信息保留 */
    suspend fun clearProfile() {
        withContext(Dispatchers.IO) { container.settingsRepository.remove(KEY_LAST_PROFILE) }
        self = BirthProfileForm()
        partner = BirthProfileForm(gender = BirthProfileForm.GENDER_FEMALE)
        astro = AstroOptions()
        compat = CompatOptions()
        timeOwner = null
        rerunOrigin = null
        states = states.filterKeys { it == Discipline.QIMEN }
        shownRecord.clear()
    }

    /* ───────────── 历史与重新排 ───────────── */

    /** 从只读记录发起「重新排」时记下它：放弃修改要回到那条记录 */
    private var rerunOrigin: Pair<Discipline, String>? = null
    private var pendingRecord: String? = null

    suspend fun records(): List<DestinyArchive> = withContext(Dispatchers.IO) { container.historyRepository.all() }

    suspend fun delete(id: String) = withContext(Dispatchers.IO) { container.historyRepository.delete(id) }

    fun takePendingRecord(): String? = pendingRecord.also { pendingRecord = null }

    /** 该模块是否有带入会覆盖掉的内容 */
    fun hasDraft(discipline: Discipline): Boolean {
        if (stateOf(discipline).edit != null) return true
        return when (discipline) {
            Discipline.QIMEN -> qimen.manual || qimen.city != null
            Discipline.COMPATIBILITY -> self != BirthProfileForm() || partner != BirthProfileForm(gender = BirthProfileForm.GENDER_FEMALE)
            else -> self != BirthProfileForm()
        }
    }

    /** 把记录的资料带回填写页；历史记录本身不动 */
    fun startRerun(record: DestinyArchive, onReady: (Discipline) -> Unit) {
        val discipline = Discipline.byId(record.discipline) ?: return
        viewModelScope.launch {
            val places = withContext(Dispatchers.IO) { container.birthplaceRepository.all() }
            val draft = draftFromRecord(discipline, record.inputJson, record.summary, places, self) ?: return@launch
            rerunOrigin = discipline to record.id
            update(discipline) { it.copy(edit = draft, errors = emptyMap(), notice = null) }
            onReady(discipline)
        }
    }

    /** 放弃「重新排」回到原记录时返回 true */
    fun cancelRerun(discipline: Discipline): Boolean {
        val origin = rerunOrigin?.takeIf { it.first == discipline } ?: return false
        rerunOrigin = null
        pendingRecord = origin.second
        cancelEdit(discipline)
        return true
    }

    /* ───────────── 改资料 ───────────── */

    /** 「改资料」：从当前结果的输入拷一份副本 */
    fun startEdit(discipline: Discipline) = update(discipline) {
        // 重新编辑要重新勾选同意
        val copy = it.reading?.draft?.let { draft -> draft.copy(compat = draft.compat.copy(consent = false)) }
        it.copy(edit = copy, errors = emptyMap())
    }

    /** 放弃副本，回到原结果 */
    fun cancelEdit(discipline: Discipline) = update(discipline) { it.copy(edit = null, errors = emptyMap()) }

    /** 从结果返回填写页，用最新的本人资料 */
    fun leaveResult(discipline: Discipline) {
        if (discipline == Discipline.COMPATIBILITY) compat = compat.copy(consent = false)
        update(discipline) { it.copy(reading = null, edit = null) }
    }

    private fun inputJson(discipline: Discipline, draft: Draft): String = when (discipline) {
        Discipline.BAZI, Discipline.ZIWEI -> EngineInputBuilders.birthProfile(draft.self).toString()
        Discipline.QIMEN -> EngineInputBuilders.qimen(draft.qimen).toString()
        Discipline.ASTROLOGY -> EngineInputBuilders.astrology(draft.self, draft.astro).toString()
        Discipline.COMPATIBILITY -> EngineInputBuilders.compatibility(draft.self, draft.partner, draft.compat).toString()
    }

    private fun systemAnimationsOff(): Boolean = Settings.Global.getFloat(
        getApplication<Application>().contentResolver,
        Settings.Global.ANIMATOR_DURATION_SCALE,
        1f,
    ) == 0f

    fun chart(discipline: Discipline) {
        if (computing != null) return
        if (discipline == Discipline.QIMEN) refreshQimenNow(discipline)
        val draft = draftOf(discipline)
        if (discipline == Discipline.COMPATIBILITY && !draft.compat.consent) return
        val errors = FormRules.validate(discipline, draft.self, draft.partner, draft.qimen, astro = draft.astro)
        if (errors.isNotEmpty()) {
            update(discipline) { it.copy(errors = errors, rejected = it.rejected + 1) }
            return
        }
        // 提交时锁定本次输入
        val input = inputJson(discipline, draft)
        val summary = summaryOf(discipline, draft)
        val reference = System.currentTimeMillis()
        val shown = CompletableDeferred<Unit>()
        reveal = shown
        computing = Computing(discipline, skipped = false)
        // 省电档或系统减弱动画：直接给静态反馈
        if (motion == "low" || systemAnimationsOff()) skipReveal()
        update(discipline) { it.copy(errors = emptyMap(), notice = null) }

        job = viewModelScope.launch {
            val timer = launch {
                delay(if (motion == "high") HIGH_REVEAL_MS else REVEAL_MS)
                shown.complete(Unit)
            }
            try {
                val outcome = container.engine.chartWithin(container.chartTimeoutMs, discipline, input, reference)
                if (outcome is ChartOutcome.Ok) {
                    shown.await()
                    val envelope = outcome.envelope
                    val archive = DestinyArchive(
                        id = UUID.randomUUID().toString(),
                        discipline = discipline.id,
                        recordType = "chart",
                        schemaVersion = envelope.schemaVersion,
                        engineVersion = envelope.engineVersion,
                        referenceEpochMs = reference,
                        elapsedMs = envelope.elapsedMs,
                        inputJson = input,
                        payload = envelope.payload,
                        summary = summary,
                        createdAt = System.currentTimeMillis(),
                    )
                    // 起局信息不算本人资料
                    val profile = if (discipline == Discipline.QIMEN) null else FormCodec.encode(sharedSelf(discipline, draft))
                    // 开始落盘后不再响应取消
                    saving = true
                    withContext(NonCancellable) { finish(discipline, archive, draft, profile) }
                } else {
                    fail(discipline, (outcome as ChartOutcome.Failed))
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                update(discipline) {
                    it.copy(notice = Notice.Failed("排盘失败：${error.message ?: error.javaClass.simpleName}"))
                }
            } finally {
                timer.cancel()
                saving = false
                computing = null
            }
        }
    }

    private fun fail(discipline: Discipline, outcome: ChartOutcome.Failed) {
        val error = outcome.error
        when (error.code) {
            "SANDBOX_UNSUPPORTED" -> unsupported = Discipline.entries.toSet()
            "ASTROLOGY_UNSUPPORTED" -> unsupported = unsupported + Discipline.ASTROLOGY
            CODE_TIMEOUT -> update(discipline) { it.copy(notice = Notice.TimedOut(error.message)) }
            else -> update(discipline) { it.copy(notice = Notice.Failed(error.message)) }
        }
    }

    private suspend fun write(archive: DestinyArchive, profile: String?): Boolean =
        withContext(Dispatchers.IO) { runCatching { container.archiveStore.save(archive, profile) }.isSuccess }

    /** 落盘并换上新结果；写入失败时结果照样给看，但要让人决定 */
    private suspend fun finish(discipline: Discipline, archive: DestinyArchive, draft: Draft, profile: String?) {
        val saved = write(archive, profile)
        if (saved) publish(discipline, draft)
        rerunOrigin = null
        update(discipline) {
            it.copy(
                reading = Reading(archive, draft),
                edit = null,
                notice = if (saved) null else Notice.Unsaved(archive, draft, profile),
            )
        }
    }

    /** 这次提交之后，本人资料应该是什么样 */
    private fun sharedSelf(discipline: Discipline, draft: Draft): BirthProfileForm {
        val merged = FormRules.mergeSelf(discipline, self, draft.self, calendarFor(discipline))
        val approximate = discipline == Discipline.ASTROLOGY && draft.astro.precision != AstroOptions.PRECISION_ACCURATE
        return if (approximate) FormRules.keepTime(timeOwner, merged, calendar) else merged
    }

    /** 算成并存下之后，这份资料成为最新的共享草稿 */
    private fun publish(discipline: Discipline, draft: Draft) {
        if (discipline == Discipline.QIMEN) {
            qimen = draft.qimen
            return
        }
        self = sharedSelf(discipline, draft)
        if (discipline == Discipline.ASTROLOGY) astro = draft.astro
        if (discipline == Discipline.COMPATIBILITY) {
            partner = draft.partner
            compat = draft.compat.copy(consent = false)
        }
    }

    /** 用同一个 ID 重试写入，不重算 */
    fun retrySave(discipline: Discipline) {
        val notice = stateOf(discipline).notice as? Notice.Unsaved ?: return
        update(discipline) { it.copy(notice = null) }
        viewModelScope.launch {
            if (write(notice.archive, notice.lastProfile)) {
                publish(discipline, notice.draft)
            } else {
                update(discipline) { it.copy(notice = notice) }
            }
        }
    }

    fun dismissNotice(discipline: Discipline) = update(discipline) { it.copy(notice = null) }

    /** 只跳过表现，计算照常进行 */
    fun skipReveal() {
        computing = computing?.copy(skipped = true)
        reveal?.complete(Unit)
    }

    fun cancel() {
        if (saving) return
        job?.cancel()
        computing = null
    }
}
