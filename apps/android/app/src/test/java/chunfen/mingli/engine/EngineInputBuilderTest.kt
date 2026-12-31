package chunfen.mingli.engine

import chunfen.mingli.data.Birthplace
import java.io.File
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 输入拼装：产出必须与黄金样例的输入一致。
 *
 * 夹具由 `node tooling/scripts/android-engine/export-fixtures.mjs` 从黄金样例导出。
 */
class EngineInputBuilderTest {

    private val json = Json { ignoreUnknownKeys = true }

    private fun fixtureText(): String =
        checkNotNull(javaClass.classLoader?.getResourceAsStream("engine-input-fixtures.json")) {
            "找不到夹具 engine-input-fixtures.json"
        }.use { it.readBytes().decodeToString() }

    private val fixtures: JsonObject = json.parseToJsonElement(fixtureText()).jsonObject

    private fun cases(module: String): List<JsonObject> =
        fixtures.getValue(module).jsonArray.map { it.jsonObject }

    private fun cityOf(location: JsonObject): Birthplace? {
        val lat = location["lat"]?.jsonPrimitive?.content?.toDoubleOrNull() ?: return null
        val lon = location["lon"]?.jsonPrimitive?.content?.toDoubleOrNull() ?: return null
        return Birthplace(
            name = location.getValue("name").jsonPrimitive.content,
            fullName = location.getValue("name").jsonPrimitive.content,
            lat = lat,
            lon = lon,
            timezone = location["timezone"]?.jsonPrimitive?.content ?: "",
            overseas = false,
            aliases = emptyList(),
        )
    }

    /** 黄金输入 → 表单取值 */
    private fun formOf(input: JsonObject): BirthProfileForm {
        val date = input.getValue("birthDate").jsonObject
        val time = input.getValue("birthTime").jsonObject
        val location = input.getValue("location").jsonObject
        return BirthProfileForm(
            name = input.getValue("name").jsonPrimitive.content,
            gender = input.getValue("gender").jsonPrimitive.content,
            calendarType = input.getValue("calendarType").jsonPrimitive.content,
            leapMonth = date["isLeapMonth"]?.jsonPrimitive?.content?.toBooleanStrictOrNull() ?: false,
            year = date.getValue("year").jsonPrimitive.content,
            month = date.getValue("month").jsonPrimitive.content,
            day = date.getValue("day").jsonPrimitive.content,
            hour = time.getValue("hour").jsonPrimitive.content,
            minute = time.getValue("minute").jsonPrimitive.content,
            city = cityOf(location),
        )
    }

    @Test
    fun 八字输入与黄金样例一致() {
        var compared = 0
        for (case in cases("bazi")) {
            val input = case.getValue("input").jsonObject
            // 「按标准时间」开关 08 的表单还没有，这类样例不参与逐字段比对（下面单独断言）
            if (input.getValue("birthTime").jsonObject.containsKey("isStandardTime")) continue
            val actual = json.parseToJsonElement(EngineInputBuilders.birthProfile(formOf(input)).toString())
            assertEquals("八字样例 ${case.getValue("id").jsonPrimitive.content} 的输入不一致", input, actual)
            compared += 1
        }
        assertTrue("至少要比对几条", compared >= 3)
    }

    @Test
    fun 紫微输入与黄金样例一致() {
        var compared = 0
        for (case in cases("ziwei")) {
            val input = case.getValue("input").jsonObject
            if (input.getValue("birthTime").jsonObject.containsKey("isStandardTime")) continue
            val actual = json.parseToJsonElement(EngineInputBuilders.birthProfile(formOf(input)).toString())
            assertEquals("紫微样例 ${case.getValue("id").jsonPrimitive.content} 的输入不一致", input, actual)
            compared += 1
        }
        assertTrue("至少要比对几条", compared >= 3)
    }

    @Test
    fun 合盘输入与黄金样例一致() {
        var compared = 0
        for (case in cases("compatibility")) {
            val self = case.getValue("self").jsonObject
            val partner = case.getValue("partner").jsonObject
            if (self.getValue("birthTime").jsonObject.containsKey("isStandardTime")) continue
            val actual = json.parseToJsonElement(
                EngineInputBuilders.compatibility(formOf(self), formOf(partner)).toString(),
            ).jsonObject
            assertEquals("合盘样例 ${case.getValue("id").jsonPrimitive.content} 的我方输入不一致", self, actual.getValue("self"))
            assertEquals("合盘样例 ${case.getValue("id").jsonPrimitive.content} 的对方输入不一致", partner, actual.getValue("partner"))
            compared += 1
        }
        assertTrue("至少要比对几条", compared >= 1)
    }

    @Test
    fun 奇门输入用默认值且与默认样例一致() {
        var compared = 0
        for (case in cases("qimen")) {
            val input = case.getValue("input").jsonObject
            // 「按标准时间」开关 08 的表单还没有，这类样例不参与逐字段比对
            if (input.containsKey("isStandardTime")) continue
            val isDefault =
                input["juMethod"]?.jsonPrimitive?.content == EngineInputBuilders.JU_METHOD_DEFAULT &&
                    input["category"]?.jsonPrimitive?.content == EngineInputBuilders.CATEGORY_DEFAULT &&
                    input["outputLength"]?.jsonPrimitive?.content == EngineInputBuilders.OUTPUT_LENGTH_DEFAULT
            if (!isDefault) continue
            val form = QimenForm(
                year = input.getValue("datetime").jsonPrimitive.content.substring(0, 4),
                month = input.getValue("datetime").jsonPrimitive.content.substring(5, 7),
                day = input.getValue("datetime").jsonPrimitive.content.substring(8, 10),
                hour = input.getValue("datetime").jsonPrimitive.content.substring(11, 13),
                minute = input.getValue("datetime").jsonPrimitive.content.substring(14, 16),
                city = Birthplace(
                    name = "北京",
                    fullName = "北京市北京城区东城区",
                    lat = 0.0,
                    lon = input.getValue("longitude").jsonPrimitive.content.toDouble(),
                    timezone = input.getValue("timezone").jsonPrimitive.content,
                    overseas = false,
                    aliases = emptyList(),
                ),
            )
            val actual = json.parseToJsonElement(EngineInputBuilders.qimen(form).toString())
            assertEquals("奇门样例 ${case.getValue("id").jsonPrimitive.content} 的输入不一致", input, actual)
            compared += 1
        }
        assertTrue("至少要比对一条默认参数的样例", compared >= 1)
    }

    @Test
    fun 星座输入是表单级且字段对得上() {
        var compared = 0
        for (case in cases("astrology")) {
            val profile = case.getValue("input").jsonObject
            if (profile.getValue("timePrecision").jsonPrimitive.content != "accurate") continue
            val form = BirthProfileForm(
                name = profile["name"]?.jsonPrimitive?.content.orEmpty(),
                year = profile.getValue("birthDate").jsonObject.getValue("year").jsonPrimitive.content,
                month = profile.getValue("birthDate").jsonObject.getValue("month").jsonPrimitive.content,
                day = profile.getValue("birthDate").jsonObject.getValue("day").jsonPrimitive.content,
                hour = profile.getValue("birthTime").jsonObject.getValue("hour").jsonPrimitive.content,
                minute = profile.getValue("birthTime").jsonObject.getValue("minute").jsonPrimitive.content,
                city = Birthplace(
                    name = profile.getValue("city").jsonPrimitive.content,
                    fullName = profile.getValue("city").jsonPrimitive.content,
                    lat = profile.getValue("latitude").jsonPrimitive.content.toDouble(),
                    lon = profile.getValue("longitude").jsonPrimitive.content.toDouble(),
                    timezone = profile.getValue("timezone").jsonPrimitive.content,
                    overseas = false,
                    aliases = emptyList(),
                ),
            )
            val actual = json.parseToJsonElement(EngineInputBuilders.astrology(form).toString()).jsonObject
            assertEquals(
                "星座样例 ${case.getValue("id").jsonPrimitive.content} 的城市不一致",
                profile.getValue("city").jsonPrimitive.content,
                actual.getValue("city").jsonPrimitive.content,
            )
            assertEquals(
                "星座样例 ${case.getValue("id").jsonPrimitive.content} 的经纬度不一致",
                profile.getValue("latitude").jsonPrimitive.content,
                actual.getValue("latitude").jsonPrimitive.content,
            )
            assertEquals("accurate", actual.getValue("timePrecision").jsonPrimitive.content)
            compared += 1
        }
        assertTrue("至少要比对一条准确档样例", compared >= 1)
    }

    @Test
    fun 没有城市时传占位且经纬度为空() {
        val form = BirthProfileForm(
            name = "样例",
            gender = "male",
            calendarType = "solar",
            year = "1995",
            month = "5",
            day = "15",
            hour = "23",
            minute = "30",
            city = null,
        )
        val actual = json.parseToJsonElement(EngineInputBuilders.birthProfile(form).toString()).jsonObject
        val location = actual.getValue("location").jsonObject
        assertEquals("未选择城市", location.getValue("name").jsonPrimitive.content)
        assertTrue("经纬度要为空", location.getValue("lat").jsonPrimitive.content == "null")
        assertFalse("没选城市就不带时区", location.containsKey("timezone"))
    }

    @Test
    fun 八字表单不产出会标准时间开关() {
        val form = BirthProfileForm(year = "1995", month = "5", day = "15", hour = "23", minute = "30")
        val actual = json.parseToJsonElement(EngineInputBuilders.birthProfile(form).toString()).jsonObject
        assertFalse(
            "08 的表单没有「按标准时间」开关",
            actual.getValue("birthTime").jsonObject.containsKey("isStandardTime"),
        )
        assertNull(actual.getValue("birthDate").jsonObject["isLeapMonth"])
    }
}
