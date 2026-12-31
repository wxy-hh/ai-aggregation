package chunfen.mingli.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** 合盘的一种关系与它的四个关注项 */
@Serializable
data class RelationOption(val key: String, val label: String, val focusTags: List<String>)

/** 星座大约档的一个时段 */
@Serializable
data class SlotOption(val value: String, val label: String)

/** 打包期由引擎包生成的表单选项（assets/form-options.json） */
@Serializable
data class FormOptions(val relations: List<RelationOption>, val slots: List<SlotOption>) {
    companion object {
        const val ASSET_NAME = "form-options.json"

        fun parse(json: String): FormOptions = Json.decodeFromString(serializer(), json)
    }
}
