package chunfen.mingli.engine

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull

/**
 * 版本信封解析：把沙箱返回的 JSON 文本读成 [ChartOutcome]。
 *
 * 成功：`{"ok":true,"discipline":"bazi","engineVersion":"…","schemaVersion":1,"elapsedMs":12,"payload":{…}}`
 * 失败：`{"ok":false,"error":{"code":"INVALID_INPUT","message":"…"}}`
 */
object ChartEnvelopeParser {

    private val json = Json { ignoreUnknownKeys = true }

    fun parse(discipline: Discipline, raw: String): ChartOutcome {
        val envelope = runCatching { json.decodeFromString<RawEnvelope>(raw) }.getOrNull()
            ?: return ChartOutcome.Failed(EngineError(ERROR_INVALID, "引擎返回的结果无法解析"))
        val error = envelope.error
        if (error != null) {
            return ChartOutcome.Failed(
                EngineError(error.code ?: ERROR_ENGINE, error.message ?: "排盘失败"),
            )
        }
        if (!envelope.ok) {
            return ChartOutcome.Failed(EngineError(ERROR_INVALID, "引擎没有返回结果"))
        }
        val disciplineId = envelope.discipline ?: discipline.id
        val engineVersion = envelope.engineVersion
        val schemaVersion = envelope.schemaVersion
        val payload: JsonElement = envelope.payload ?: JsonNull
        if (engineVersion == null || schemaVersion == null) {
            return ChartOutcome.Failed(EngineError(ERROR_INVALID, "引擎返回的结果缺少版本字段"))
        }
        return ChartOutcome.Ok(
            ChartEnvelope(
                discipline = disciplineId,
                engineVersion = engineVersion,
                schemaVersion = schemaVersion,
                elapsedMs = envelope.elapsedMs ?: 0L,
                payload = payload.toString(),
            ),
        )
    }

    const val ERROR_INVALID = "ENVELOPE_INVALID"
    const val ERROR_ENGINE = "ENGINE_ERROR"

    @Serializable
    private data class RawEnvelope(
        val ok: Boolean = false,
        val discipline: String? = null,
        val engineVersion: String? = null,
        val schemaVersion: Int? = null,
        val elapsedMs: Long? = null,
        val payload: JsonElement? = null,
        val error: RawError? = null,
    )

    @Serializable
    private data class RawError(val code: String? = null, val message: String? = null)
}
