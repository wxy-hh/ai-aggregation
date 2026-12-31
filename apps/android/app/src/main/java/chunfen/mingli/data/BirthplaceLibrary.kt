package chunfen.mingli.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

/** 城市库的文件形状（与 `packages/shared/src/birthplace/birthplaces.generated.json` 一致） */
@Serializable
data class CityLibraryShape(val places: List<CityRecordShape> = emptyList())

@Serializable
data class CityRecordShape(
    val name: String,
    val fullName: String,
    val lat: Double,
    val lon: Double,
    val timezone: String,
    val overseas: Boolean = false,
    val aliases: List<String> = emptyList(),
)

/** 城市库解析：安卓端与 JVM 单测共用一份 */
object BirthplaceLibrary {

    private val json = Json { ignoreUnknownKeys = true }

    fun parse(text: String): List<Birthplace> =
        json.decodeFromString<CityLibraryShape>(text).places.map { record ->
            Birthplace(
                name = record.name,
                fullName = record.fullName,
                lat = record.lat,
                lon = record.lon,
                timezone = record.timezone,
                overseas = record.overseas,
                aliases = record.aliases,
            )
        }
}
