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
    fun 奇门三项所选原样进输入() {
        var compared = 0
        for (case in cases("qimen")) {
            val input = case.getValue("input").jsonObject
            // 「按标准时间」界面上没有，这类样例不参与逐字段比对
            if (input.containsKey("isStandardTime")) continue
            fun text(key: String) = input.getValue(key).jsonPrimitive.content
            val datetime = text("datetime")
            val form = QimenForm(
                year = datetime.substring(0, 4),
                month = datetime.substring(5, 7),
                day = datetime.substring(8, 10),
                hour = datetime.substring(11, 13),
                minute = datetime.substring(14, 16),
                city = Birthplace(
                    name = "样例",
                    fullName = "样例",
                    lat = 0.0,
                    lon = text("longitude").toDouble(),
                    timezone = text("timezone"),
                    overseas = false,
                    aliases = emptyList(),
                ),
                category = text("category"),
                juMethod = text("juMethod"),
                outputLength = text("outputLength"),
            )
            val actual = json.parseToJsonElement(EngineInputBuilders.qimen(form).toString())
            assertEquals("奇门样例 ${text0(case)} 的输入不一致", input, actual)
            compared += 1
        }
        assertTrue("至少要比对四条不同选项的样例", compared >= 4)
    }

    private fun text0(case: kotlinx.serialization.json.JsonObject) = case.getValue("id").jsonPrimitive.content

    @Test
    fun 奇门缺省值是事业拆补法详细() {
        val form = QimenForm()
        assertEquals("career", form.category)
        assertEquals("chaibu", form.juMethod)
        assertEquals("detailed", form.outputLength)
    }

    @Test
    fun 星座输入带整份表单() {
        val city = Birthplace("上海", "上海市上海城区黄浦区", 31.23, 121.47, "Asia/Shanghai", false, emptyList())
        val form = BirthProfileForm(name = " 周屿 ", year = "1995", month = "10", day = "8", hour = "14", minute = "30", city = city)
        fun build(options: AstroOptions) = EngineInputBuilders.astrology(form, options).toString()
        assertEquals(
            json.parseToJsonElement(
                """{"name":"周屿","birthDate":{"year":1995,"month":10,"day":8},"timePrecision":"accurate",
                "birthTime":{"hour":"14","minute":"30"},"approximateSlot":"",
                "location":{"name":"上海市上海城区黄浦区","lat":31.23,"lon":121.47,"timezone":"Asia/Shanghai"},
                "localTimeDisambiguation":null,"topic":"self"}""",
            ),
            json.parseToJsonElement(build(AstroOptions())),
        )
        val approximate = json.parseToJsonElement(
            build(AstroOptions(precision = "approximate", slot = "09:00-12:00", disambiguation = "second", topic = "love")),
        ).jsonObject
        assertEquals("09:00-12:00", approximate.getValue("approximateSlot").jsonPrimitive.content)
        assertEquals("", approximate.getValue("birthTime").jsonObject.getValue("hour").jsonPrimitive.content)
        assertEquals("null", approximate.getValue("localTimeDisambiguation").toString())
        assertEquals("love", approximate.getValue("topic").jsonPrimitive.content)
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
